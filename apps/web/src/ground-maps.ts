/**
 * The ground in numbers: heights as drawn, a mesh that spends its triangles where the land is rough
 * or meets the sea, and maps painted from the persisted fields (what grows, what is wet, frozen,
 * burning or freshly risen). No drawing happens here, so all of it can be worked out off the page's
 * own thread (see scene.worker.ts).
 */
import { DAYS_PER_YEAR, SEA_LEVEL, TICKS_PER_DAY, Water, biomeAt, climateOffset, hash2, lavaGlow, seasonalOffset, valueNoise, worldDate, type Scar, type World } from '@genesis/engine';

type Bytes = Uint8Array<ArrayBuffer>;
/** How far above or below sea level the stored depth reaches (in scene units). */
export const DEPTH_RANGE = 24;
/** Water this deep hides the floor completely, which is then neither drawn nor blended. */
export const OPAQUE_DEPTH = 21;
/** How far out from the shore the stored distance reaches (in cells). */
export const SHORE_RANGE = 32;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Height in scene units of every cell's ground (or water surface for lakes). */
export function sceneHeights(world: World, hscale: number): Float32Array<ArrayBuffer> {
  const s = world.stat;
  const n = world.size * world.size;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    // Only hollows deeper than this count as lake, so drawing the surface that much lower
    // brings it level with the bank instead of leaving a step.
    const d = (s.water[i] === Water.Lake ? Math.max(s.height[i], s.waterLevel[i] - 0.0118) : s.height[i]) - SEA_LEVEL;
    out[i] = d >= 0 ? d * hscale : d * hscale * 0.55;
  }
  // The crater's rim is one sharp step in the height field; wear it down a little.
  const { x: vx, y: vy, r } = s.volcano;
  const reach = Math.ceil(r * 0.22);
  for (let pass = 0; pass < 2; pass++) {
    const src = out.slice();
    for (let y = Math.max(1, vy - reach); y <= Math.min(world.size - 2, vy + reach); y++) {
      for (let x = Math.max(1, vx - reach); x <= Math.min(world.size - 2, vx + reach); x++) {
        const i = y * world.size + x;
        if (s.water[i] !== Water.Land || Math.hypot(x - vx, y - vy) > reach) continue;
        out[i] = (src[i] * 2 + src[i - 1] + src[i + 1] + src[i - world.size] + src[i + world.size]) / 6;
      }
    }
  }
  for (const c of world.scars) if (c.kind === 'crater') dig(world, out, c, hscale);
  return out;
}

/** How fresh a scar still looks: 1 when new, 0 once the years have worn it away. */
const freshness = (world: World, c: Scar, years = 10) => clamp01(1 - (world.tick - c.tick) / (TICKS_PER_DAY * DAYS_PER_YEAR * years));

/** Which scars shape the terrain; the mesh is rebuilt when this changes. */
export const scarKey = (world: World): string => world.scars.filter((c) => c.kind === 'crater').map((c) => `${c.x},${c.y},${Math.ceil(freshness(world, c, 14) * 7)}`).join(';');

/** A bowl with a raised rim, slumping back as the years pass. Drawing only: the simulation keeps its own heights. */
function dig(world: World, out: Float32Array, c: Scar, hscale: number): void {
  const { size, stat } = world;
  const keep = freshness(world, c, 14);
  if (keep <= 0) return;
  const deep = Math.min(c.r * 0.28, hscale * 0.08) * keep;
  const reach = c.r * 1.7;
  for (let y = Math.max(0, Math.ceil(c.y - reach)); y <= Math.min(size - 1, c.y + reach); y++) {
    for (let x = Math.max(0, Math.ceil(c.x - reach)); x <= Math.min(size - 1, c.x + reach); x++) {
      const i = y * size + x;
      if (stat.water[i] === Water.Ocean) continue;
      const d = (Math.hypot(x - c.x, y - c.y) / c.r) * (0.94 + 0.12 * valueNoise(c.tick, x / 6, y / 6));
      const h = d < 1 ? -1 + 1.45 * d ** 4 : 0.45 * clamp01((1.7 - d) / 0.7) ** 2.4;
      out[i] = Math.max(0.35, out[i] + h * deep);
    }
  }
}

// ------------------------------------------------------------------ mesh ---
/** How far the land departs from a straight line at the middle of every edge a triangle of the mesh may have. */
export function terrainErrors(H: Float32Array, size: number): Float32Array<ArrayBuffer> {
  let grid = 1;
  while (grid + 1 < size) grid *= 2;
  const g = grid + 1;
  const at = (x: number, y: number) => H[(y < size ? y : size - 1) * size + (x < size ? x : size - 1)];
  const errors = new Float32Array(g * g);
  // Shortest edges first, so every error includes those of its children.
  for (let span = 2; span <= grid; span *= 2) {
    const half = span / 2;
    const quarter = half / 2;
    const raise = (x: number, y: number, e: number) => {
      if (x < 0 || y < 0 || x > grid || y > grid) return;
      const i = y * g + x;
      if (errors[i] < e) errors[i] = e;
    };
    const weigh = (h: number) => (Math.abs(h) < 2.5 ? 5 : h < -8 ? 0.15 : 1);
    // Middles of the axis-aligned edges of length `span`.
    for (let y = 0; y <= grid; y += half) {
      for (let x = (y / half) % 2 === 0 ? half : 0; x <= grid; x += span) {
        const h = at(x, y);
        const flat = (y / half) % 2 === 0 ? (at(x - half, y) + at(x + half, y)) / 2 : (at(x, y - half) + at(x, y + half)) / 2;
        raise(x, y, Math.abs(h - flat) * weigh(h));
        if (quarter >= 1) {
          for (let q = 0; q < 4; q++) {
            const xx = q & 1 ? x + quarter : x - quarter;
            const yy = q & 2 ? y + quarter : y - quarter;
            if (xx >= 0 && yy >= 0 && xx <= grid && yy <= grid) raise(x, y, errors[yy * g + xx]);
          }
        }
      }
    }
    // Middles of the diagonals: the centre of each square of side `span`.
    for (let y = half; y < grid; y += span) {
      for (let x = half; x < grid; x += span) {
        const down = (((x - half) / span + (y - half) / span) & 1) === 0;
        const h = at(x, y);
        const flat = down ? (at(x - half, y - half) + at(x + half, y + half)) / 2 : (at(x + half, y - half) + at(x - half, y + half)) / 2;
        const e = Math.max(Math.abs(h - flat) * weigh(h), errors[y * g + x - half], errors[y * g + x + half], errors[(y - half) * g + x], errors[(y + half) * g + x]);
        raise(x, y, e);
      }
    }
  }
  return errors;
}

export interface TerrainMesh {
  position: Float32Array<ArrayBuffer>;
  normal: Float32Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  /** Every cell's height on the mesh itself, for whatever has to stand on it. */
  heights: Float32Array<ArrayBuffer>;
}

/**
 * A crack-free adaptive mesh of right triangles. Each triangle splits while the height at the
 * middle of its long edge differs too much from the straight line; the tolerance is chosen to
 * meet a triangle budget, so any map size costs the same to draw.
 */
export function terrainMesh(H: Float32Array<ArrayBuffer>, size: number, budget: number, errors = terrainErrors(H, size)): TerrainMesh {
  let grid = 1;
  while (grid + 1 < size) grid *= 2;
  const g = grid + 1;
  const at = (x: number, y: number) => H[(y < size ? y : size - 1) * size + (x < size ? x : size - 1)];
  let tol = 0;
  let tris = 0;
  let verts = 0;
  const index = new Uint32Array(g * g);
  const count = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
    const mx = (ax + bx) >> 1;
    const my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && errors[my * g + mx] > tol) {
      count(cx, cy, ax, ay, mx, my);
      count(bx, by, cx, cy, mx, my);
    } else {
      tris++;
      if (!index[ay * g + ax]) index[ay * g + ax] = ++verts;
      if (!index[by * g + bx]) index[by * g + bx] = ++verts;
      if (!index[cy * g + cx]) index[cy * g + cx] = ++verts;
    }
  };
  const walk = () => {
    index.fill(0);
    tris = verts = 0;
    count(0, 0, grid, grid, grid, 0);
    count(grid, grid, 0, 0, 0, grid);
  };
  let lo = 0;
  let hi = 6;
  tol = 0.03;
  walk();
  if (tris > budget) {
    lo = 0.03;
    for (let k = 0; k < 9; k++) {
      tol = Math.sqrt(Math.max(lo, 0.02) * hi);
      walk();
      if (tris > budget) lo = tol;
      else {
        hi = tol;
        if (tris > budget * 0.92) break;
      }
    }
    if (tol !== hi) {
      tol = hi;
      walk();
    }
  }

  const pos = new Float32Array(verts * 3);
  const nor = new Float32Array(verts * 3);
  for (let y = 0; y < g; y++) {
    for (let x = 0; x < g; x++) {
      const v = index[y * g + x];
      if (!v) continue;
      const k = (v - 1) * 3;
      const xx = Math.min(size - 1, x);
      const yy = Math.min(size - 1, y);
      pos[k] = xx - size / 2;
      pos[k + 1] = at(xx, yy);
      pos[k + 2] = yy - size / 2;
      const nx = at(Math.max(0, xx - 1), yy) - at(xx + 1, yy);
      const nz = at(xx, Math.max(0, yy - 1)) - at(xx, yy + 1);
      const l = 1 / Math.sqrt(nx * nx + 4 + nz * nz);
      nor[k] = nx * l;
      nor[k + 1] = 2 * l;
      nor[k + 2] = nz * l;
    }
  }
  const idx = new Uint32Array(tris * 3);
  let t = 0;
  // Every cell's height on the mesh itself, for whatever has to stand on it.
  const heights = H.slice();
  const lay = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    const ha = at(ax, ay);
    const hb = at(bx, by);
    const hc = at(cx, cy);
    const det = (ax - cx) * (by - cy) - (bx - cx) * (ay - cy);
    const x1 = Math.min(size - 1, Math.max(ax, bx, cx));
    const y1 = Math.min(size - 1, Math.max(ay, by, cy));
    for (let y = Math.min(ay, by, cy); y <= y1; y++) {
      for (let x = Math.min(ax, bx, cx); x <= x1; x++) {
        const u = ((x - cx) * (by - cy) - (bx - cx) * (y - cy)) / det;
        const w = ((ax - cx) * (y - cy) - (x - cx) * (ay - cy)) / det;
        if (u >= 0 && w >= 0 && u + w <= 1) heights[y * size + x] = u * ha + w * hb + (1 - u - w) * hc;
      }
    }
  };
  // Nothing shows through deep water, so the floor there is not drawn at all.
  const sunk = (v: number) => pos[(v - 1) * 3 + 1] < -OPAQUE_DEPTH;
  const emit = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
    const mx = (ax + bx) >> 1;
    const my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && errors[my * g + mx] > tol) {
      emit(cx, cy, ax, ay, mx, my);
      emit(bx, by, cx, cy, mx, my);
    } else {
      const a = index[ay * g + ax];
      const b = index[by * g + bx];
      const c = index[cy * g + cx];
      if (sunk(a) && sunk(b) && sunk(c)) return;
      idx[t++] = a - 1;
      idx[t++] = b - 1;
      idx[t++] = c - 1;
      const leg = Math.abs(ax - bx) + Math.abs(ay - by);
      if (leg > 1) lay(ax, ay, bx, by, cx, cy);
    }
  };
  emit(0, 0, grid, grid, grid, 0);
  emit(grid, grid, 0, 0, 0, grid);
  return { position: pos, normal: nor, index: idx.slice(0, t), heights };
}

// ------------------------------------------------------------------ maps ---
function boxBlur(src: Float32Array, size: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < size; y++) {
    const o = y * size;
    let s = 0;
    for (let x = -r; x <= r; x++) s += src[o + Math.min(size - 1, Math.max(0, x))];
    for (let x = 0; x < size; x++) {
      tmp[o + x] = s * k;
      s += src[o + Math.min(size - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
  // Whole rows at a time: walking down columns would miss the cache on every step.
  const sum = new Float32Array(size);
  for (let y = -r; y <= r; y++) {
    const o = Math.min(size - 1, Math.max(0, y)) * size;
    for (let x = 0; x < size; x++) sum[x] += tmp[o + x];
  }
  for (let y = 0; y < size; y++) {
    const o = y * size;
    const add = Math.min(size - 1, y + r + 1) * size;
    const drop = Math.max(0, y - r) * size;
    for (let x = 0; x < size; x++) {
      out[o + x] = sum[x] * k;
      sum[x] += tmp[add + x] - tmp[drop + x];
    }
  }
  return out;
}

/** Distance in cells from every cell to the nearest one marked as wanted (or, with `others`, as anything else), up to `reach`. */
function distanceTo(mark: Uint8Array, wanted: number, size: number, reach: number, others = false): Float32Array {
  const d = new Float32Array(size * size);
  for (let i = 0; i < d.length; i++) d[i] = (mark[i] === wanted) !== others ? 0 : reach;
  const S = Math.SQRT2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      let v = d[i];
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - size] + 1);
        if (x > 0) v = Math.min(v, d[i - size - 1] + S);
        if (x < size - 1) v = Math.min(v, d[i - size + 1] + S);
      }
      d[i] = v;
    }
  }
  for (let y = size - 1; y >= 0; y--) {
    for (let x = size - 1; x >= 0; x--) {
      const i = y * size + x;
      let v = d[i];
      if (v === 0) continue;
      if (x < size - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < size - 1) {
        v = Math.min(v, d[i + size] + 1);
        if (x < size - 1) v = Math.min(v, d[i + size + 1] + S);
        if (x > 0) v = Math.min(v, d[i + size - 1] + S);
      }
      d[i] = v;
    }
  }
  return d;
}

/** rg: tilt of the land, b: how open the spot is to the sky, a: unused. */
function reliefMap(H: Float32Array, size: number, cells: number): Bytes {
  // `cells` is how many cells of the world one step of this grid spans.
  const near = boxBlur(H, size, Math.max(1, Math.round(3 / cells)));
  const wide = boxBlur(H, size, Math.max(2, Math.round(11 / cells)));
  const per = 1 / (8 * cells);
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const up = Math.max(0, y - 1) * size;
    const dn = Math.min(size - 1, y + 1) * size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(size - 1, x + 1);
      const gx = (2 * (H[y * size + x0] - H[y * size + x1]) + H[up + x0] - H[up + x1] + H[dn + x0] - H[dn + x1]) * per;
      const gz = (2 * (H[up + x] - H[dn + x]) + H[up + x0] - H[dn + x0] + H[up + x1] - H[dn + x1]) * per;
      const l = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      d[i * 4] = Math.round((gx * l * 0.5 + 0.5) * 255);
      d[i * 4 + 1] = Math.round((gz * l * 0.5 + 0.5) * 255);
      const pit = Math.max(-0.35, (near[i] - H[i]) * 0.17 + (wide[i] - H[i]) * 0.05);
      d[i * 4 + 2] = Math.round(clamp01(0.74 - pit) * 255);
      d[i * 4 + 3] = 255;
    }
  }
  return d;
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

/**
 * Fresh water as a smooth shape rather than a trail of cells.
 * r: signed distance to the bank, gb: direction of flow (none on lakes), a: lake depth, or how steeply a river falls.
 */
function freshMap(world: World, H: Float32Array, hscale: number): Bytes {
  const { size } = world;
  const s = world.stat;
  const n = size * size;
  const d = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) d[i * 4 + 1] = d[i * 4 + 2] = 128;

  // Lakes: distance inward from the bank, softened so the shore curves.
  const lake = (i: number) => s.water[i] === Water.Lake;
  let any = false;
  for (let i = 0; i < n && !any; i++) any = lake(i);
  const sdf = new Float32Array(n).fill(-4);
  if (any) {
    const out = distanceTo(s.water, Water.Lake, size, 5);
    const inn = distanceTo(s.water, Water.Lake, size, 5, true);
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = lake(i) ? inn[i] - 0.5 : 0.5 - out[i];
    sdf.set(boxBlur(f, size, 1));
    for (let i = 0; i < n; i++) if (lake(i)) d[i * 4 + 3] = Math.round(clamp01(((s.waterLevel[i] - s.height[i]) * hscale) / 14) * 255);
  }

  // Rivers: join each cell to the one it drains into, smooth the path, then draw it with its real width.
  const down = new Map<number, number>();
  const px = new Map<number, number>();
  const py = new Map<number, number>();
  const feeders = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (s.water[i] !== Water.River) continue;
    const x = i % size;
    const y = (i - x) / size;
    px.set(i, x);
    py.set(i, y);
    let best = -1;
    let drop = -Infinity;
    for (let k = 0; k < 8; k++) {
      const xx = x + DX[k];
      const yy = y + DY[k];
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const j = yy * size + xx;
      // Follow the falling water; where the bed is level, follow the larger stream.
      const dd = (s.waterLevel[i] - s.waterLevel[j]) * (k < 4 ? 1 : 0.7071) + (s.water[j] === Water.River && s.river[j] >= s.river[i] ? 0.004 : s.water[j] === Water.Land ? -0.02 : 0.002);
      if (dd > drop && down.get(j) !== i) {
        drop = dd;
        best = j;
      }
    }
    if (best >= 0 && s.water[best] !== Water.Land) {
      down.set(i, best);
      const f = feeders.get(best);
      if (f) f.push(i);
      else feeders.set(best, [i]);
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    for (const [i, j] of down) {
      const f = feeders.get(i);
      if (!f || !px.has(j)) continue;
      // Average with the main feeder and the cell below; the bend rounds off.
      let u = f[0];
      for (const q of f) if (s.river[q] > s.river[u]) u = q;
      px.set(i, (px.get(i)! * 2 + px.get(u)! + px.get(j)!) / 4);
      py.set(i, (py.get(i)! * 2 + py.get(u)! + py.get(j)!) / 4);
    }
  }
  for (const [i, j] of down) {
    const ax = px.get(i)!;
    const ay = py.get(i)!;
    const bx = px.get(j) ?? j % size;
    const by = py.get(j) ?? (j - (j % size)) / size;
    const w0 = 0.42 + 1.25 * clamp01((s.river[i] - 60) / 150);
    const w1 = s.water[j] === Water.River ? 0.42 + 1.25 * clamp01((s.river[j] - 60) / 150) : w0 * 1.3;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-6;
    const len = Math.sqrt(len2);
    const fall = clamp01((H[i] - H[j]) / 3);
    const r = Math.max(w0, w1) + 4;
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - r)); y <= Math.min(size - 1, Math.ceil(Math.max(ay, by) + r)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - r)); x <= Math.min(size - 1, Math.ceil(Math.max(ax, bx) + r)); x++) {
        const t = clamp01(((x - ax) * dx + (y - ay) * dy) / len2);
        const v = w0 + (w1 - w0) * t - Math.hypot(x - ax - dx * t, y - ay - dy * t);
        const q = y * size + x;
        if (v <= sdf[q]) continue;
        sdf[q] = v;
        if (lake(q)) continue;
        d[q * 4 + 1] = Math.round((dx / len) * 127 + 128);
        d[q * 4 + 2] = Math.round((dy / len) * 127 + 128);
        d[q * 4 + 3] = Math.round(fall * 255);
      }
    }
  }
  for (let i = 0; i < n; i++) d[i * 4] = Math.round(clamp01(0.5 + sdf[i] / 8) * 255);
  return d;
}

const lin = (hex: number): Rgb => {
  const c = (v: number) => (v < 0.04045 ? v * 0.0773993808 : Math.pow(v * 0.9478672986 + 0.0521327014, 2.4));
  return [c(((hex >> 16) & 255) / 255), c(((hex >> 8) & 255) / 255), c((hex & 255) / 255)];
};
type Rgb = [number, number, number];
/** Pigments, before light. */
const P = {
  sand: lin(0xd9c69a),
  sandDark: lin(0xb99f70),
  dry: lin(0xb5a06c),
  scrub: lin(0x97925a),
  grass: lin(0x748c42),
  lush: lin(0x54783a),
  forest: lin(0x3a5229),
  taiga: lin(0x3c4e35),
  jungle: lin(0x2c5a2a),
  autumn: lin(0xa8702c),
  tundra: lin(0x8d8a6a),
  rock: lin(0x8b847a),
  snow: lin(0xeef3f8),
  wetland: lin(0x4f6b41),
  savanna: lin(0xc0ab58),
  mangrove: lin(0x3f6238),
  basalt: lin(0x37343a),
  ash: lin(0x6a625c),
  rust: lin(0x7d4a34),
  char: lin(0x1d1916),
  badlands: lin(0xb86a42),
  moor: lin(0x7c6470),
  alpine: lin(0x86a552),
  silt: lin(0x8b7a5a),
  ejecta: lin(0xd6c8ae),
  salt: lin(0xdcd8c8),
  seabed: lin(0xc9bd93),
  seaMud: lin(0x5a6660),
  weed: lin(0x3c5a26),
  coral: lin(0xd98272),
  coral2: lin(0xd9b45a),
  reef: lin(0x9a8f78),
  lakebed: lin(0x4a5a4c),
};

/** Repaint from the persisted fields: plants, moisture, snow line, fire, lava and new land. */
export function paintGround(world: World, step: number, marks = scarMarks(world)): Painted {
  const { size } = world;
  const s = world.stat;
  const date = worldDate(world.tick);
  // The snow line follows the season, the long swing of the climate and any impact winter. A blizzard's own snow is laid by the shader, because it moves.
  const seasonT = seasonalOffset(date.yearPhase) + climateOffset(world);
  const plants = standing(world, marks);
  const autumn = date.seasonIndex === 2 ? 1 : date.seasonIndex === 3 ? 0.35 : 0;
  const winter = date.seasonIndex === 3 ? 1 : 0;
  const glow = lavaGlow(world);
  const raw = rawLand(world);
  const burnt = burntGround(world);
  const m = Math.floor(size / step);
  const A: Bytes = new Uint8Array(m * m * 4);
  const M: Bytes = new Uint8Array(m * m * 4);
  const N: Bytes = new Uint8Array(m * m * 4);
  let r = 0;
  let g = 0;
  let b = 0;
  const set = (p: Rgb) => {
    r = p[0];
    g = p[1];
    b = p[2];
  };
  const mix = (p: Rgb, k: number) => {
    if (k <= 0) return;
    if (k > 1) k = 1;
    r += (p[0] - r) * k;
    g += (p[1] - g) * k;
    b += (p[2] - b) * k;
  };
  const { x: vx, y: vy, r: vr } = s.volcano;
  for (let gy = 0; gy < m; gy++) {
    for (let gx = 0; gx < m; gx++) {
      const x = gx * step;
      const y = gy * step;
      const i = y * size + x;
      const k = (gy * m + gx) * 4;
      const w = s.water[i];
      const v = plants[i] / 255;
      const t = s.baseTemp[i];
      const now = t + seasonT;
      let sand = 0;
      let rock = 0;
      let basalt = 0;
      let snow = 0;
      let grass = 0;
      let floor = 0;
      let bad = 0;
      let heat = 0;
      let gloss = 0;
      if (w === Water.Ocean) {
        const depth = Math.min(1, (SEA_LEVEL - s.height[i]) / 0.14);
        set(P.seabed);
        mix(P.seaMud, depth);
        sand = 1 - depth * 0.6;
        if (biomeAt(world, i) === 17) {
          const q = valueNoise(world.seed ^ 0xc0, x / 2.6, y / 2.6);
          const reef = clamp01((valueNoise(world.seed ^ 0xc1, x / 7, y / 7) - 0.32) * 4);
          mix(P.reef, reef * 0.7);
          if (q > 0.55) mix(q > 0.74 ? P.coral2 : P.coral, reef * 0.85);
          rock = reef;
          sand *= 1 - reef;
        }
        if (v > 0) {
          mix(P.weed, v * 1.7);
          floor = clamp01(v * 1.6);
        }
        
      } else if (w === Water.Lake) {
        set(P.lakebed);
        gloss = 1;
        snow = clamp01(-now / 5);
      } else {
        const moist = world.moisture[i] / 255;
        const bio = biomeAt(world, i);
        gloss = moist;
        // Bare ground by climate…
        set(P.sand);
        if (bio !== 3) {
          mix(P.dry, Math.min(1, 0.25 + s.rainBase[i] * 2.4 + moist * 0.6));
          mix(P.silt, clamp01((moist - 0.45) * 1.2) * 0.6);
        }
        sand = bio === 3 || bio === 4 ? 1 : clamp01(1 - s.rainBase[i] * 3 - moist);
        if (t < 2) mix(P.tundra, (2 - t) / 8);
        // …covered by whatever is actually growing there.
        if (v > 0.02) {
          const cover = clamp01(v * 4.5);
          const canopy = t < 5 ? P.taiga : t > 19 && moist > 0.55 ? P.jungle : P.forest;
          const br = r;
          const bg = g;
          const bb = b;
          set(P.scrub);
          mix(P.grass, (v - 0.1) / 0.14);
          mix(P.lush, (v - 0.28) / 0.18);
          mix(canopy, (v - 0.42) / 0.24);
          if (autumn > 0 && t > 4 && t < 20 && v > 0.3) mix(P.autumn, 0.42 * autumn);
          if (winter > 0 && t < 18) mix(P.dry, 0.3);
          r = br + (r - br) * cover;
          g = bg + (g - bg) * cover;
          b = bb + (b - bb) * cover;
          floor = clamp01((v - 0.4) / 0.2);
          grass = cover * (1 - floor * 0.7);
          sand *= 1 - cover;
        }
        if (bio === 10) mix(P.wetland, 0.5);
        else if (bio === 14) mix(P.savanna, 0.55);
        else if (bio === 15) mix(P.mangrove, 0.7);
        else if (bio === 20) mix(P.moor, 0.5);
        else if (bio === 18) mix(P.alpine, 0.45);
        else if (bio === 19) {
          mix(P.badlands, 0.85);
          bad = 1;
          sand *= 0.3;
        } else if (s.rainBase[i] < 0.24 && t > 12 && v < 0.2 && s.slope[i] > 0.12) {
          // Badlands fade into the desert around them.
          bad = 0.5;
          mix(P.badlands, 0.4);
        }
        // Rock shows through on steep ground, more where nothing holds the soil.
        const steep = s.slope[i];
        rock = clamp01((steep - 0.3) * 2.6) * (1 - v * 0.75) * (1 - bad * 0.8);
        if (s.height[i] > 0.72) rock = Math.max(rock, clamp01((s.height[i] - 0.72) * 6) * (1 - v));
        mix(P.rock, rock * 0.85);
        sand *= 1 - rock;
        // The cone: grey ash streaked with darker flows, rusty around the crater, old flows greening over.
        const vol = s.volcanic[i];
        if (vol > 100) {
          const dx = x - vx;
          const dy = y - vy;
          const dist = Math.sqrt(dx * dx + dy * dy) / vr;
          const flow = lavaStream(world.seed, dx, dy, dist);
          const bare = 1 - Math.min(1, v * 2.2);
          const cone = clamp01((vol - 125) / 60) * bare;
          // Beyond the cone the ground is dusted grey.
          mix(P.ash, clamp01((vol - 96) / 45) * bare * (0.55 + 0.35 * valueNoise(world.seed ^ 0xa5b, x / 9, y / 9)));
          basalt = cone;
          mix(P.ash, cone * 0.85);
          mix(P.basalt, cone * (0.2 + 0.8 * clamp01(flow * 1.6 - 0.2)));
          mix(P.rust, clamp01(1 - Math.abs(dist - 0.16) / 0.13) * 0.65 * bare);
          sand *= 1 - cone;
          grass *= 1 - cone * 0.7;
          rock *= 1 - cone * 0.5;
          if (glow > 0 && world.vegetation[i] === 0 && dist < 1.12) heat = Math.max(0, 0.5 + 0.5 * flow * clamp01(1.25 - dist)) * (dist < 0.12 ? 1 : 0.25 + 0.75 * clamp01(flow * 1.7 - 0.25)) ;
          if (dist < 0.11 && (glow > 0 || world.volcano.warned)) heat = 1;
        }
        // Land that has only just risen: raw rock, silt or cooling lava until plants take hold.
        if (raw && raw.kind[i]) {
          const f = (raw.amount[i] / 255) * (1 - Math.min(1, v * 3));
          if (f > 0) {
            const kind = raw.kind[i];
            if (kind === 3) {
              mix(P.basalt, f);
              basalt = Math.max(basalt, f);
              sand *= 1 - f;
            } else if (kind === 2) {
              mix(P.silt, f * 0.9);
              gloss = Math.max(gloss, 0.8 * f);
              sand = Math.max(sand, f * 0.7);
            } else {
              const q = valueNoise(world.seed ^ 0xf3, x / 4, y / 4);
              mix(q > 0.45 ? P.rock : P.sandDark, f * 0.85);
              rock = Math.max(rock, f * clamp01((q - 0.3) * 3));
              gloss = Math.max(gloss, 0.45 * f);
            }
          }
        }
        if (burnt && burnt[i]) {
          const f = burnt[i] / 255;
          mix(P.char, f * 0.9);
          basalt = Math.max(basalt, f * 0.6);
          grass *= 1 - f;
          floor *= 1 - f;
        }
        if (marks) {
          // What still grows, or has grown back, hides the scar.
          const bare = 1 - Math.min(0.92, v * 1.9);
          const pale = (marks.pale[i] / 255) * bare;
          const dark = (marks.dark[i] / 255) * bare;
          if (pale > 0) {
            mix(P.ejecta, pale * 0.95);
            sand = Math.max(sand * (1 - pale), pale * 0.5);
            rock *= 1 - pale;
            grass *= 1 - pale;
            floor *= 1 - pale;
          }
          if (dark > 0) {
            mix(P.char, dark * 0.95);
            basalt = Math.max(basalt, dark * 0.85);
            sand *= 1 - dark;
            grass *= 1 - dark;
            floor *= 1 - dark;
          }
          if (marks.salt[i]) {
            const f = (marks.salt[i] / 255) * (1 - Math.min(0.75, v * 1.2));
            mix(P.salt, f * 0.85);
            sand = Math.max(sand, f * 0.6);
            grass *= 1 - f;
            floor *= 1 - f;
          }
          if (marks.heat[i]) heat = marks.heat[i] / 255;
        }
        // Snow follows today's temperature, so the snow line moves with the seasons.
        if (now < 1) snow = clamp01((1 - now) / 6);
        if (world.burnFlag[i]) {
          if (!(glow > 0 && vol > 100)) heat = 0.42;
          mix(P.char, 0.85);
          grass = floor = 0;
        }
        if (heat > 0) snow *= 1 - Math.min(1, heat * 2);
      }
      A[k] = Math.sqrt(r) * 255 + 0.5;
      A[k + 1] = Math.sqrt(g) * 255 + 0.5;
      A[k + 2] = Math.sqrt(b) * 255 + 0.5;
      A[k + 3] = gloss * 255;
      M[k] = sand * 255;
      M[k + 1] = rock * 255;
      M[k + 2] = basalt * 255;
      M[k + 3] = snow * 255;
      N[k] = grass * 255;
      N[k + 1] = floor * 255;
      N[k + 2] = bad * 255;
      N[k + 3] = heat * 255;
    }
  }
  return { side: m, albedo: A, mat: M, mat2: N };
}

/** r: seabed height around sea level, g: distance to shore, b: ice (see makeSea). */
function seaMap(world: World, H: Float32Array): Bytes {
  const { size, stat } = world;
  const w = stat.water;
  const shore = distanceTo(w, Water.Ocean, size, SHORE_RANGE, true);
  const seasonT = seasonalOffset(worldDate(world.tick).yearPhase) + climateOffset(world);
  const sea: Bytes = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const y = w[i] === Water.Ocean ? Math.min(-0.02, H[i]) : Math.max(0.6, H[i]);
    sea[i * 4] = Math.round(clamp01(0.5 + y / (DEPTH_RANGE * 2)) * 255);
    sea[i * 4 + 1] = Math.round((shore[i] / SHORE_RANGE) * 255);
    sea[i * 4 + 2] = Math.round(clamp01((-3 - stat.baseTemp[i] - seasonT) / 9) * 255);
    sea[i * 4 + 3] = 255;
  }
  return sea;
}

/** Half the side, each texel the mean of four. */
function halve(d: Bytes, size: number): Bytes {
  const m = size >> 1;
  const out: Bytes = new Uint8Array(m * m * 4);
  for (let y = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      const a = (y * 2 * size + x * 2) * 4;
      const b = a + size * 4;
      const o = (y * m + x) * 4;
      for (let k = 0; k < 4; k++) out[o + k] = (d[a + k] + d[a + 4 + k] + d[b + k] + d[b + 4 + k] + 2) >> 2;
    }
  }
  return out;
}

export interface Painted {
  side: number;
  albedo: Bytes;
  mat: Bytes;
  mat2: Bytes;
}
/** Square maps of four bytes a texel, each with its side. */
export interface GroundData extends Painted {
  relief: Bytes;
  reliefSide: number;
  fresh: Bytes;
  freshSide: number;
  sea: Bytes;
  seaSide: number;
}

/** Texels along one side that are worth painting, by quality: close up, the surface shader adds the detail. */
const SIDES = { low: 640, medium: 1100, high: 2048 };

export function groundData(world: World, H: Float32Array, hscale: number, tier: keyof typeof SIDES): GroundData {
  const { size } = world;
  // The lie of the land is read from a grid no finer than will be drawn.
  let coarse = H;
  let reliefSide = size;
  for (; reliefSide > SIDES[tier] * 1.3; reliefSide >>= 1) {
    const m = reliefSide >> 1;
    const next = new Float32Array(m * m);
    for (let y = 0; y < m; y++) for (let x = 0, a = y * 2 * reliefSide; x < m; x++, a += 2) next[y * m + x] = (coarse[a] + coarse[a + 1] + coarse[a + reliefSide] + coarse[a + reliefSide + 1]) / 4;
    coarse = next;
  }
  const relief = reliefMap(coarse, reliefSide, size / reliefSide);
  let sea = seaMap(world, H);
  let seaSide = size;
  for (; seaSide > SIDES[tier] * 1.3; seaSide >>= 1) sea = halve(sea, seaSide);
  return { ...paintGround(world, Math.max(1, Math.ceil(size / SIDES[tier]))), relief, reliefSide, fresh: freshMap(world, H, hscale), freshSide: size, sea, seaSide };
}

/** Where lava runs on the cone: a few channels that wander downhill from the crater. 1 = middle of a channel. */
export function lavaStream(seed: number, dx: number, dy: number, dist: number): number {
  const l = Math.sqrt(dx * dx + dy * dy) || 1;
  // Noise on a circle, so the pattern closes on itself; it shears with distance so channels bend.
  const cx = dx / l;
  const cy = dy / l;
  const bend = (valueNoise(seed ^ 0x1a7a, dist * 4 + cx * 2 + 9, cy * 2 + 9) - 0.5) * 0.7;
  const n = valueNoise(seed ^ 0x33b1, (cx - cy * bend) * 4.2 + 20, (cy + cx * bend) * 4.2 + 20);
  const ridge = 1 - Math.min(1, Math.abs(n - 0.5) * (5 + dist * 5));
  return dist < 0.16 ? 1 : ridge;
}

/** Ground risen since the founding: how strongly each cell belongs to a landform, and of which kind (1 uplift or islet, 2 delta, 3 lava). */
function rawLand(world: World): { kind: Uint8Array; amount: Uint8Array } | null {
  const forms = world.geo?.forms;
  if (!forms || forms.length === 0) return null;
  const { size } = world;
  const kind = new Uint8Array(size * size);
  const amount = new Uint8Array(size * size);
  for (const f of forms) {
    const code = f.kind === 'lava' ? 3 : f.kind === 'delta' ? 2 : 1;
    for (let y = Math.max(0, Math.floor(f.y - f.r)); y <= Math.min(size - 1, Math.ceil(f.y + f.r)); y++) {
      for (let x = Math.max(0, Math.floor(f.x - f.r)); x <= Math.min(size - 1, Math.ceil(f.x + f.r)); x++) {
        const i = y * size + x;
        if (world.stat.water[i] === Water.Ocean) continue;
        const d2 = ((x - f.x) * (x - f.x) + (y - f.y) * (y - f.y)) / (f.r * f.r);
        if (d2 >= 1) continue;
        const d = Math.sqrt(d2);
        // An uplift also passes under older, higher ground, which it only nudges.
        const low = f.kind === 'islet' ? 1 : clamp01((SEA_LEVEL + 0.09 - world.stat.height[i]) * 25);
        const a = Math.round(255 * Math.min(1, (1 - d) * 3) * Math.min(1, f.grown * 3) * low);
        if (a > amount[i]) {
          amount[i] = a;
          kind[i] = code;
        }
      }
    }
  }
  return { kind, amount };
}

/** What upheavals have left on the ground: scorched rock, thrown-up pale rock, salt, and embers in the newest craters. */
function scarMarks(world: World, salty = true): { dark: Uint8Array; pale: Uint8Array; salt: Uint8Array; heat: Uint8Array } | null {
  const scars = world.scars.filter((c) => freshness(world, c) > 0);
  if (!scars.length) return null;
  const { size, stat } = world;
  const n = size * size;
  const out = { dark: new Uint8Array(n), pale: new Uint8Array(n), salt: new Uint8Array(n), heat: new Uint8Array(n) };
  const lay = (map: Uint8Array, i: number, v: number) => {
    const q = Math.round(255 * clamp01(v));
    if (q > map[i]) map[i] = q;
  };
  const each = (c: Scar, reach: number, visit: (i: number, dx: number, dy: number, dist: number) => void) => {
    for (let y = Math.max(0, Math.ceil(c.y - reach)); y <= Math.min(size - 1, c.y + reach); y++) {
      for (let x = Math.max(0, Math.ceil(c.x - reach)); x <= Math.min(size - 1, c.x + reach); x++) {
        const dx = x - c.x;
        const dy = y - c.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= reach && stat.water[y * size + x] === Water.Land) visit(y * size + x, dx, dy, dist);
      }
    }
  };
  let inland: Float32Array | undefined; // cells from the sea
  let shore: number[] | undefined;
  for (const c of scars) {
    const fresh = freshness(world, c);
    const k = Math.min(1, fresh * 1.6);
    if (c.kind === 'crater') {
      const ember = clamp01(1 - (world.tick - c.tick) / (TICKS_PER_DAY * 25));
      each(c, c.r * 3.4, (i, dx, dy, dist) => {
        const x = dx + c.x;
        const y = dy + c.y;
        const d = (dist / c.r) * (0.94 + 0.12 * valueNoise(c.tick, x / 6, y / 6));
        // The bowl: burnt black, greyer up the wall.
        if (d < 0.9) lay(out.dark, i, k * (0.95 - 0.35 * d * d) * clamp01((0.9 - d) * 9));
        // The rim, thrown up in fresh pale rock, and rays of it flung outward.
        lay(out.pale, i, k * 1.25 * clamp01(1 - Math.abs(d - 0.99) / 0.17));
        if (d > 1) {
          const l = dist || 1;
          const spoke = valueNoise(c.tick ^ 0x51, (dx / l) * 7 + 30, (dy / l) * 7 + 30);
          const fall = clamp01((3.4 - d) / 2.4);
          lay(out.pale, i, k * fall * clamp01((spoke - 0.56) * 7) * 0.9);
          lay(out.dark, i, k * clamp01((1.9 - d) / 0.9) * 0.55 * clamp01((0.6 - spoke) * 4));
        }
        if (ember > 0 && d < 0.75) lay(out.heat, i, 0.4 * ember * clamp01((0.75 - d) * 2.5) * clamp01((valueNoise(c.tick ^ 0x7, x / 5, y / 5) - 0.52) * 5));
      });
    } else if (c.kind === 'rift') {
      // A crack that jinks along one line and throws off side cracks.
      const turn = hash2(c.x, c.y, c.tick & 0xffff) * Math.PI;
      const ux = Math.cos(turn);
      const uy = Math.sin(turn);
      const half = Math.max(2.4, c.r * 0.085);
      const zig = (u: number, salt: number, amp: number) => (valueNoise(c.tick ^ salt, u / 9 + 80, 3) - 0.5) * amp * 2 + (valueNoise(c.tick ^ salt, u / 2.6 + 80, 9) - 0.5) * amp * 0.6;
      each(c, c.r * 1.15, (i, dx, dy) => {
        const u = dx * ux + dy * uy;
        const v = dy * ux - dx * uy;
        const main = Math.abs(v - zig(u, 1, c.r * 0.16));
        let off = main;
        for (let b = 0; b < 4; b++) {
          const from = c.r * (-0.6 + 0.4 * b);
          const side = b % 2 ? 1 : -1;
          const w = (v - zig(from, 1, c.r * 0.16)) * side;
          if (w > 0 && w < c.r * 0.5) off = Math.min(off, Math.abs(u - from - w * 0.6 - zig(w + b * 31, 2, c.r * 0.07)) * 1.7 + (w / c.r) * 3);
        }
        const wide = half * clamp01(1.15 - (Math.abs(u) / c.r) ** 2);
        lay(out.dark, i, k * 1.2 * clamp01((wide - off) / 1.1 + 0.35));
        lay(out.pale, i, k * 0.9 * clamp01(1.4 - Math.abs(off - wide * 1.8) / (half * 0.9)) * clamp01((1.1 - Math.abs(u) / c.r) * 5));
      });
    } else if (salty) {
      // Ground the sea ran over: low, close to the shore, and stained with salt.
      const salt = freshness(world, c, 5);
      const reach = Math.min(44, 10 + c.r * 0.09);
      const sea = (inland ??= distanceTo(stat.water, Water.Ocean, size, 48));
      // Only low ground by the shore can have been reached: gathered once, for a wave runs over half the map.
      if (!shore) {
        shore = [];
        for (let i = 0; i < n; i++) if (stat.water[i] === Water.Land && sea[i] <= 44 && stat.height[i] - SEA_LEVEL <= 0.042) shore.push(i);
      }
      const r2 = (c.r + reach) ** 2;
      for (const i of shore) {
        const dx = (i % size) - c.x;
        const dy = Math.floor(i / size) - c.y;
        if (dx * dx + dy * dy > r2 || sea[i] > reach) continue;
        const k = salt * clamp01((0.042 - stat.height[i] + SEA_LEVEL) * 45) * clamp01(1.3 - sea[i] / reach);
        if (k * 1.15 * 255 > out.salt[i]) lay(out.salt, i, k * (0.55 + 0.6 * valueNoise(c.tick, (dx + 900) / 7, (dy + 900) / 7)));
      }
    }
  }
  return out;
}

/** Plants as they are drawn: thinned where a scar is still fresh, for the simulation does not fell the trees along a crack. */
export function standing(world: World, marks = scarMarks(world, false)): Uint8Array {
  if (!marks) return world.vegetation;
  const out = world.vegetation.slice();
  for (let i = 0; i < out.length; i++) {
    const hit = Math.max(marks.dark[i], marks.pale[i] * 0.85);
    if (hit) out[i] *= 1 - hit / 255;
  }
  return out;
}

/** Ground already burnt over by fires still alive: stripped of plants, within the fire's reach. */
function burntGround(world: World): Uint8Array | null {
  if (!world.fires.length) return null;
  const { size, stat } = world;
  const out = new Uint8Array(size * size);
  for (const f of world.fires) {
    const r = Math.sqrt(f.burned / Math.PI) * 2.4 + 4;
    for (let y = Math.max(0, Math.floor(f.oy - r)); y <= Math.min(size - 1, Math.ceil(f.oy + r)); y++) {
      for (let x = Math.max(0, Math.floor(f.ox - r)); x <= Math.min(size - 1, Math.ceil(f.ox + r)); x++) {
        const i = y * size + x;
        if (stat.water[i] !== Water.Land || world.vegetation[i] >= 30) continue;
        const d = Math.hypot(x - f.ox, y - f.oy) / r;
        // Bare sand and rock have nothing to burn: only ground wet enough to carry plants shows it.
        if (d < 1 && stat.rainBase[i] > 0.22) out[i] = Math.max(out[i], 255 * Math.min(1, (1 - d) * 4) * (1 - world.vegetation[i] / 30));
      }
    }
  }
  return out;
}
