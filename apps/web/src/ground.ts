/**
 * The ground: a terrain mesh that spends its triangles where the land is rough or meets the
 * sea, maps painted from the persisted fields (what grows, what is wet, frozen, burning or
 * freshly risen), and the surface shader that turns those maps into grass, sand, rock and water.
 */
import * as THREE from 'three';
import { DAYS_PER_YEAR, SEA_LEVEL, TICKS_PER_DAY, Water, biomeAt, climateOffset, hash2, lavaGlow, seasonalOffset, valueNoise, worldDate, type Scar, type World } from '@genesis/engine';
import { AIR_GLSL, DEPTH_RANGE, OPAQUE_DEPTH, SHORE_RANGE, tierDefine, type Air, type Tier } from './scenery.ts';
import type { SurfaceTextures } from './textures.ts';
import { GROUND_SPELLS, groundSpells, veilCode } from './vfx.ts';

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
/**
 * A crack-free adaptive mesh of right triangles. Each triangle splits while the height at the
 * middle of its long edge differs too much from the straight line; the tolerance is chosen to
 * meet a triangle budget, so any map size costs the same to draw.
 */
export function terrainGeometry(H: Float32Array, size: number, budget: number): THREE.BufferGeometry {
  let grid = 1;
  while (grid + 1 < size) grid *= 2;
  const g = grid + 1;
  const at = (x: number, y: number) => H[(y < size ? y : size - 1) * size + (x < size ? x : size - 1)];
  const errors = new Float32Array(g * g);
  // Longest edges first at the smallest scale, so every error includes those of its children.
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
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setIndex(new THREE.BufferAttribute(idx.slice(0, t), 1));
  geo.computeBoundingSphere();
  geo.userData = { tris: t / 3, tolerance: tol, heights };
  return geo;
}

// ------------------------------------------------------------------ maps ---
/** `anisotropy` 1 marks low quality, which also makes do with the nearest mip: half the reads. */
function dataMap(data: Uint8Array<ArrayBuffer>, size: number, mips: boolean, anisotropy = 4): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = !mips ? THREE.LinearFilter : anisotropy > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
  t.generateMipmaps = mips;
  if (mips) t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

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

/** Distance in cells from every cell to the nearest marked one, up to `reach`. */
function distanceTo(mark: (i: number) => boolean, size: number, reach: number): Float32Array {
  const d = new Float32Array(size * size);
  for (let i = 0; i < d.length; i++) d[i] = mark(i) ? 0 : reach;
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
function reliefMap(H: Float32Array, size: number, anisotropy: number): THREE.DataTexture {
  const near = boxBlur(H, size, 3);
  const wide = boxBlur(H, size, 11);
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const up = Math.max(0, y - 1) * size;
    const dn = Math.min(size - 1, y + 1) * size;
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(size - 1, x + 1);
      const gx = (2 * (H[y * size + x0] - H[y * size + x1]) + H[up + x0] - H[up + x1] + H[dn + x0] - H[dn + x1]) / 8;
      const gz = (2 * (H[up + x] - H[dn + x]) + H[up + x0] - H[dn + x0] + H[up + x1] - H[dn + x1]) / 8;
      const l = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      d[i * 4] = Math.round((gx * l * 0.5 + 0.5) * 255);
      d[i * 4 + 1] = Math.round((gz * l * 0.5 + 0.5) * 255);
      const pit = Math.max(-0.35, (near[i] - H[i]) * 0.17 + (wide[i] - H[i]) * 0.05);
      d[i * 4 + 2] = Math.round(clamp01(0.74 - pit) * 255);
      d[i * 4 + 3] = 255;
    }
  }
  return dataMap(d, size, true, anisotropy);
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

/**
 * Fresh water as a smooth shape rather than a trail of cells.
 * r: signed distance to the bank, gb: direction of flow (none on lakes), a: lake depth, or how steeply a river falls.
 */
function freshMap(world: World, H: Float32Array, hscale: number): THREE.DataTexture {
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
    const out = distanceTo(lake, size, 5);
    const inn = distanceTo((i) => !lake(i), size, 5);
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
  return dataMap(d, size, false);
}

const lin = (hex: number): [number, number, number] => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};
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
type Rgb = [number, number, number];

/** What the shader reads about a world; `paint` refreshes everything that changes from day to day. */
export class GroundMaps {
  readonly uniforms = {
    tRelief: { value: null as THREE.Texture | null },
    tFresh: { value: null as THREE.Texture | null },
    tAlbedo: { value: null as THREE.Texture | null },
    tMat: { value: null as THREE.Texture | null },
    tMat2: { value: null as THREE.Texture | null },
    uSize: { value: 1 },
    uLava: { value: 0 },
    /** Spells over the ground (x, z, reach, strength) and what each one is; the places are shared with vfx.ts. */
    uSpell: { value: Array.from({ length: GROUND_SPELLS }, () => new THREE.Vector4(0, 0, 1, 0)) },
    uSpellKind: { value: new Array<number>(GROUND_SPELLS).fill(0) },
    uSpells: { value: 0 },
  };
  /** The sea's own map (see makeSea). */
  sea!: THREE.DataTexture;
  private albedo!: THREE.DataTexture;
  private mat!: THREE.DataTexture;
  private mat2!: THREE.DataTexture;
  private step = 1;

  constructor(world: World, H: Float32Array, hscale: number, tier: Tier) {
    const { size } = world;
    this.uniforms.uSize.value = size;
    this.uniforms.tRelief.value = reliefMap(H, size, tier === 'low' ? 1 : 4);
    this.uniforms.tFresh.value = freshMap(world, H, hscale);
    // Phones on low quality paint every second cell.
    // …and wider ones as the map widens, so the picture never outgrows the device.
    this.step = tier === 'low' && size > 512 ? Math.max(2, Math.ceil(size / 800)) : Math.ceil(size / 2048);
    const m = Math.floor(size / this.step);
    this.albedo = dataMap(new Uint8Array(m * m * 4), m, true, tier === 'low' ? 1 : 4);
    this.mat = dataMap(new Uint8Array(m * m * 4), m, true, tier === 'low' ? 1 : 4);
    this.mat2 = dataMap(new Uint8Array(m * m * 4), m, true, tier === 'low' ? 1 : 4);
    this.uniforms.tAlbedo.value = this.albedo;
    this.uniforms.tMat.value = this.mat;
    this.uniforms.tMat2.value = this.mat2;

    const w = world.stat.water;
    const shore = distanceTo((i) => w[i] !== Water.Ocean, size, SHORE_RANGE);
    const sea = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const y = w[i] === Water.Ocean ? Math.min(-0.02, H[i]) : Math.max(0.6, H[i]);
      sea[i * 4] = Math.round(clamp01(0.5 + y / (DEPTH_RANGE * 2)) * 255);
      sea[i * 4 + 1] = Math.round((shore[i] / SHORE_RANGE) * 255);
      sea[i * 4 + 3] = 255;
    }
    this.sea = dataMap(sea, size, false);
  }

  dispose(): void {
    for (const t of [this.uniforms.tRelief.value, this.uniforms.tFresh.value, this.albedo, this.mat, this.mat2, this.sea]) t?.dispose();
  }

  /** Repaint from the persisted fields: plants, moisture, snow line, fire, lava and new land. */
  paint(world: World): void {
    const { size } = world;
    const s = world.stat;
    const date = worldDate(world.tick);
    // The snow line follows the season, the long swing of the climate and any impact winter. A blizzard's own snow is laid by the shader, because it moves.
    const seasonT = seasonalOffset(date.yearPhase) + climateOffset(world);
    const over = groundSpells(world);
    this.uniforms.uSpells.value = over.length;
    this.uniforms.uSpellKind.value = Array.from({ length: GROUND_SPELLS }, (_, i) => (over[i] ? veilCode(over[i]) : 0));
    const marks = scarMarks(world);
    const plants = standing(world, marks);
    const autumn = date.seasonIndex === 2 ? 1 : date.seasonIndex === 3 ? 0.35 : 0;
    const winter = date.seasonIndex === 3 ? 1 : 0;
    const glow = lavaGlow(world);
    this.uniforms.uLava.value = glow;
    const raw = rawLand(world);
    const burnt = burntGround(world);
    const A = this.albedo.image.data as unknown as Uint8Array;
    const M = this.mat.image.data as unknown as Uint8Array;
    const N = this.mat2.image.data as unknown as Uint8Array;
    const step = this.step;
    const m = Math.floor(size / step);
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
    this.albedo.needsUpdate = this.mat.needsUpdate = this.mat2.needsUpdate = true;

    const sea = this.sea.image.data as unknown as Uint8Array;
    for (let i = 0; i < size * size; i++) sea[i * 4 + 2] = Math.round(clamp01((-3 - s.baseTemp[i] - seasonT) / 9) * 255);
    this.sea.needsUpdate = true;
  }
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
function scarMarks(world: World): { dark: Uint8Array; pale: Uint8Array; salt: Uint8Array; heat: Uint8Array } | null {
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
    } else {
      // Ground the sea ran over: low, close to the shore, and stained with salt.
      const salt = freshness(world, c, 5);
      const reach = Math.min(44, 10 + c.r * 0.09);
      const sea = (inland ??= distanceTo((i) => stat.water[i] === Water.Ocean, size, 48));
      each(c, c.r + reach, (i, dx, dy) => {
        const low = stat.height[i] - SEA_LEVEL;
        if (low > 0.042 || sea[i] > reach) return;
        const q = valueNoise(c.tick, (dx + 900) / 7, (dy + 900) / 7);
        lay(out.salt, i, salt * clamp01((0.042 - low) * 45) * clamp01(1.3 - sea[i] / reach) * (0.55 + 0.6 * q));
      });
    }
  }
  return out;
}

/** Plants as they are drawn: thinned where a scar is still fresh, for the simulation does not fell the trees along a crack. */
export function standing(world: World, marks = scarMarks(world)): Uint8Array {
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

// ---------------------------------------------------------------- shader ---
/** The ground's material. Low quality keeps the maps, the water and the light but skips the close-up layers. */
export function groundMaterial(air: Air, maps: GroundMaps, tier: Tier, tex: SurfaceTextures): THREE.Material {
  const mat = tier === 'low' ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  // Haze comes from the shared air instead.
  mat.fog = false;
  mat.defines = { ...(mat.defines ?? {}), TIER: tierDefine(tier) };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, air, maps.uniforms, { tNoise: { value: tex.noise }, tDetail: { value: tex.detail }, tWave: { value: tex.wave } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_PARS}`)
      .replace('#include <color_fragment>', GROUND_SURFACE)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gNormal, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gEmis;')
      .replace('#include <aomap_fragment>', GROUND_LIGHT)
      .replace('#include <opaque_fragment>', GROUND_FINISH);
  };
  mat.customProgramCacheKey = () => `ground-${tier}`;
  return mat;
}

const GROUND_PARS = /* glsl */ `
uniform sampler2D tRelief;
uniform sampler2D tFresh;
uniform sampler2D tAlbedo;
uniform sampler2D tMat;
uniform sampler2D tMat2;
uniform sampler2D tNoise;
uniform sampler2D tDetail;
uniform sampler2D tWave;
uniform float uSize;
uniform float uLava;
uniform vec4 uSpell[${GROUND_SPELLS}];
uniform float uSpellKind[${GROUND_SPELLS}];
uniform int uSpells;
varying vec3 vWPos;
${AIR_GLSL}
vec3 gNormal;
vec3 gEmis;
float gRough;
float gWater;
float gOpen;
float gFoam;
float gIce;
float gSparkle;
float gShade;`;

const GROUND_SURFACE = /* glsl */ `
{
  vec3 wp = vWPos;
  vec2 gp = wp.xz;
  vec2 muv = (gp + 0.5) / uSize + 0.5;
#if TIER > 0
  vec4 nA = texture2D(tNoise, gp * 0.0131);
#endif
  // Height shears the lookup, or patterns would smear into streaks down a cliff.
  vec2 gq = gp + wp.y * vec2(0.62, 0.47);
  vec4 nB = texture2D(tNoise, gq * 0.071 + 0.37);
#if TIER == 0
  vec4 nA = nB;
#endif
  // Borders between kinds of ground wander instead of following the grid.
  vec2 wander = ((nB.rg - 0.5) * 3.4 + (nA.gr - 0.5) * 5.0) / uSize;
  vec4 alb = texture2D(tAlbedo, muv + wander);
  vec4 m1 = texture2D(tMat, muv + wander);
  vec4 m2 = texture2D(tMat2, muv + wander);
  vec4 relief = texture2D(tRelief, muv);
  vec3 base = alb.rgb * alb.rgb;
  gOpen = relief.b;
  vec3 N = vec3(relief.r * 2.0 - 1.0, 0.0, relief.g * 2.0 - 1.0);
  N.y = sqrt(max(0.02, 1.0 - dot(N.xz, N.xz)));
  float steep = 1.0 - N.y;
  float dist = length(cameraPosition - wp);
  float sand = m1.r;
  float rock = clamp(m1.g * 1.15 + smoothstep(0.26, 0.5, steep + (nB.g - 0.5) * 0.18) * (1.0 - m2.r * 0.35), 0.0, 1.0);
  float basalt = m1.b;
  float snow = m1.a;
  // Spells passing over: snow under a blizzard, plants gone brown, bleached ground, flowers.
  float blight = 0.0;
  float bleach = 0.0;
  float bloom = 0.0;
  for (int i = 0; i < ${GROUND_SPELLS}; i++) {
    if (i >= uSpells) break;
    vec4 s = uSpell[i];
    float e = smoothstep(1.0, 0.74, length(gp - s.xy) / s.z + (nA.r - 0.5) * 0.45) * min(1.0, s.w * 1.15);
    float kind = uSpellKind[i];
    if (kind < 1.5) snow = max(snow, e * 0.95);
    else if (kind > 2.5 && kind < 3.5) blight = max(blight, e);
    else if (kind > 3.5 && kind < 4.5) bleach = max(bleach, e);
    else if (kind > 4.5 && kind < 5.5) bloom = max(bloom, e);
  }
  float land = smoothstep(-0.1, 0.15, wp.y);
  gRough = 0.96;
  gEmis = vec3(0.0);
  gFoam = 0.0;
  gIce = 0.0;
  gSparkle = 0.0;
  vec2 bump = vec2(0.0);

  // Broad mottling, so no field is one flat colour from afar.
  float mott = nA.r * 0.6 + nB.r * 0.4;
  vec3 tone = mix(vec3(0.72, 0.76, 0.74), vec3(1.26, 1.22, 1.16), mott);
#if TIER > 0
  float close = smoothstep(420.0, 60.0, dist);
  vec4 fineN = texture2D(tNoise, gq * 0.29);
  vec4 turf = texture2D(tDetail, gq * 0.165);
  // Turf: darker roots between lighter tufts.
  float tuft = mix(0.5, 1.0 - fineN.b, 0.55 + 0.45 * close);
  vec3 grassTone = mix(vec3(0.62, 0.70, 0.60), vec3(1.30, 1.24, 1.02), tuft * 0.6 + fineN.g * 0.45);
  tone *= mix(vec3(1.0), grassTone, m2.r);
  // Forest floor: litter and shade, broken by moss.
  vec3 litter = mix(vec3(0.55, 0.47, 0.40), vec3(1.12, 1.10, 0.90), smoothstep(0.25, 0.8, fineN.r));
  tone *= mix(vec3(1.0), litter, m2.g * 0.8);
  bump += (turf.rg - 0.5) * (0.35 + 0.75 * m2.r + 0.5 * m2.g) * (1.0 - sand * 0.6);
  // Wind ripples on open sand.
  float dune = nA.g * 7.0 + dot(gp, vec2(0.86, 0.5)) * 1.9;
  bump += vec2(0.86, 0.5) * cos(dune) * 0.20 * sand * close * land * (1.0 - rock);
  tone *= mix(1.0, 0.94 + 0.12 * fineN.g, sand);
#endif
#if TIER > 0
  // Ground nothing covers yet is a patchwork of grit, silt and pale crust.
  float bare = (1.0 - m2.r) * (1.0 - m2.g) * land * (1.0 - m2.b);
  tone *= mix(vec3(1.0), mix(vec3(0.66, 0.64, 0.64), vec3(1.16, 1.12, 1.04), smoothstep(0.36, 0.62, nA.b * 0.55 + fineN.r * 0.45)), bare * 0.75);
  bump += (turf.ba - 0.5) * 0.7 * bare * (1.0 - sand * 0.5);
#endif
  base *= tone;
  if (blight + bleach + bloom > 0.0) {
    float growth = clamp(m2.r + m2.g, 0.0, 1.0);
    base = mix(base, mix(vec3(0.085, 0.045, 0.020), vec3(0.26, 0.165, 0.07), nB.g) * mix(0.8, 1.2, mott), blight * growth * (0.55 + 0.45 * smoothstep(0.25, 0.6, nB.r)));
    base = mix(base, vec3(0.62, 0.50, 0.30) * mix(0.85, 1.15, mott), bleach * 0.5 * land);
    if (bloom > 0.0) {
      // Drifts of one colour running into the next, each made of separate heads of flower.
      vec4 heads = texture2D(tNoise, gp * 0.23);
      float drift = nA.b;
      vec3 petal = drift < 0.42 ? vec3(0.86, 0.13, 0.34) : drift < 0.52 ? vec3(0.95, 0.70, 0.80) : drift < 0.62 ? vec3(0.95, 0.52, 0.04) : vec3(0.42, 0.18, 0.82);
      float patchy = smoothstep(0.34, 0.56, nB.g * 0.6 + nA.r * 0.4);
      base = mix(base, petal, bloom * patchy * (0.35 + 0.6 * smoothstep(0.42, 0.58, heads.g)) * smoothstep(0.02, 0.3, growth) * (1.0 - rock) * (1.0 - smoothstep(0.1, 0.4, snow)));
    }
  }

  // Bare rock: beds of harder and softer stone in the cliffs, cracked and weathered.
  if (rock > 0.01 || m2.b > 0.01) {
    float bed = wp.y + (nA.r - 0.5) * 9.0 + (nB.r - 0.5) * 2.0;
    float strata = texture2D(tNoise, vec2(bed * 0.021, 0.21 + nA.g * 0.02)).g;
#if TIER > 0
    float fineBed = texture2D(tNoise, vec2(bed * 0.093, 0.71)).r;
#else
    float fineBed = strata;
#endif
    vec3 stone = mix(vec3(0.60, 0.57, 0.55), vec3(1.34, 1.28, 1.18), strata * 0.65 + fineBed * 0.35);
#if TIER > 0
    // Seen from the side, a cliff needs its texture laid down its face, not from above.
    vec3 tw = pow(abs(N), vec3(3.0));
    tw /= tw.x + tw.y + tw.z;
    vec2 px = wp.zy * vec2(0.030, 0.062);
    vec2 pz = wp.xy * vec2(0.030, 0.062);
    vec4 rk = texture2D(tNoise, gp * 0.041) * tw.y + texture2D(tNoise, px) * tw.x + texture2D(tNoise, pz) * tw.z;
    vec4 rn = texture2D(tDetail, gp * 0.052) * tw.y + texture2D(tDetail, px * 1.3) * tw.x + texture2D(tDetail, pz * 1.3) * tw.z;
    // Fissures open only here and there, so the face does not read as a net.
    stone *= mix(1.0, 0.55 + 0.45 * smoothstep(0.0, 0.16, rk.a), smoothstep(0.45, 0.7, rk.r)) * (0.68 + 0.64 * rk.g);
    bump = mix(bump, (rn.ba - 0.5) * 2.1, max(rock, m2.b * 0.8));
#endif
    vec3 rockCol = mix(vec3(0.255, 0.235, 0.205), base, 0.35) * stone;
    base = mix(base, rockCol, rock * (1.0 - m2.b * 0.7) * mix(0.55, 1.0, land));
    // Badlands: the same beds, but painted.
    vec3 painted = mix(vec3(0.42, 0.135, 0.065), vec3(0.62, 0.34, 0.17), smoothstep(0.25, 0.7, strata));
    painted = mix(painted, vec3(0.70, 0.55, 0.38), smoothstep(0.62, 0.8, fineBed));
    painted = mix(painted, vec3(0.24, 0.09, 0.07), smoothstep(0.34, 0.2, fineBed));
    base = mix(base, painted * (0.75 + 0.5 * mott), m2.b * 0.85);
    gRough = mix(gRough, 0.86, rock);
  }

  // Volcanic rock: near black, blistered, with a dull sheen.
  if (basalt > 0.01) {
    vec4 bn = texture2D(tNoise, gq * 0.085 + 0.11);
    base *= mix(1.0, 0.42 + 0.95 * bn.g * (0.72 + 0.28 * smoothstep(0.0, 0.25, bn.a)), basalt);
#if TIER > 0
    bump = mix(bump, (texture2D(tDetail, gq * 0.085 + 0.11).ba - 0.5) * 2.4, basalt);
#endif
    gRough = mix(gRough, 0.7, basalt);
  }

  // Heat: below a half it is burning ground, above it is molten rock.
  float heat = m2.a;
  if (heat > 0.02) {
    vec2 downhill = N.xz / max(length(N.xz), 0.05);
    float hot = smoothstep(0.42, 0.95, heat) * max(uLava, step(0.96, heat) * 0.5);
    float slide = uTime * 0.05;
    float ca = fract(slide);
    float cb = fract(slide + 0.5);
    vec4 fa = texture2D(tNoise, gp * 0.075 - downhill * ca * 0.22);
    vec4 fb = texture2D(tNoise, gp * 0.075 + 0.43 - downhill * cb * 0.22);
    vec4 fl = mix(fa, fb, abs(ca * 2.0 - 1.0));
    float crust = smoothstep(0.10, 0.62, fl.a) * (0.5 + 0.7 * fl.g);
    float melt = clamp(hot * 1.5 - crust * (1.25 - hot * 0.55), 0.0, 1.0);
    gEmis += (vec3(1.0, 0.075, 0.004) * melt * 3.4 + vec3(1.0, 0.42, 0.06) * melt * melt * melt * 3.6);
    gEmis += vec3(0.55, 0.045, 0.004) * hot * 0.35;
    float ember = smoothstep(0.12, 0.42, heat) * (1.0 - smoothstep(0.45, 0.6, heat));
    vec4 en = texture2D(tNoise, gp * 0.21 + vec2(0.0, uTime * 0.010));
    gEmis += vec3(1.0, 0.16, 0.015) * ember * (0.25 + 2.6 * smoothstep(0.35, 0.0, en.a) * (0.6 + 0.4 * sin(uTime * 3.0 + en.r * 40.0)));
    base *= 1.0 - 0.8 * smoothstep(0.1, 0.5, heat);
  }

  // Snow settles on level ground first and slides off cliffs.
  float lie = snow * 1.5 - (1.0 - snow) * (nB.g * 0.9 + 0.1) - smoothstep(0.13, 0.42, steep + (nB.g - 0.5) * 0.12) * 1.25 + (gOpen < 0.7 ? 0.12 : 0.0);
  lie = smoothstep(0.0, 0.28, lie) * land;
  if (lie > 0.0) {
    base = mix(base, mix(vec3(0.36, 0.47, 0.64), vec3(0.66, 0.71, 0.77), smoothstep(0.55, 0.85, gOpen + (nB.r - 0.5) * 0.12)), lie);
    bump = mix(bump, (texture2D(tDetail, gp * 0.021).rg - 0.5) * 0.8, lie);
    gRough = mix(gRough, 0.55, lie);
    gSparkle = lie;
  }

  // Shoreline: sand darkened by the last wave, and a strip of wrack above it.
  if (wp.y < 4.0) {
    float wash = 0.35 + 0.35 * sin(uTime * 0.75 + nA.g * 14.0);
    float wet = smoothstep(1.3 + wash, 0.15, wp.y + (nB.r - 0.5) * 1.2);
    base *= mix(1.0, 0.50, wet * land);
    gRough = mix(gRough, 0.32, wet * land * (1.0 - rock * 0.5));
    base *= 1.0 - 0.18 * land * smoothstep(0.35, 0.0, abs(wp.y - 2.1 - nB.g * 1.2)) * step(0.5, fract(nB.b * 7.0));
  }
  // Under the sea: colour drains away with depth, red first, and sunlight dances on the bottom.
  if (wp.y < 0.0) {
    float depth = -wp.y;
    float weed = m2.g;
#if TIER > 0
    vec4 sw = texture2D(tNoise, gp * 0.23 + vec2(sin(uTime * 0.5 + gp.y * 0.12) * 0.012, 0.0));
#else
    vec4 sw = nB;
#endif
    base *= mix(vec3(1.0), mix(vec3(0.25, 0.40, 0.18), vec3(1.25, 1.35, 0.75), sw.g), weed * 0.9);
    base = mix(base, base * (0.55 + 0.9 * sw.b), rock);
    float cau = texture2D(tWave, gp * 0.055 + vec2(uTime * 0.010, 0.0)).a;
#if TIER > 0
    cau *= texture2D(tWave, gp.yx * 0.049 - vec2(uTime * 0.012, uTime * 0.005)).a;
#else
    cau *= cau;
#endif
    base *= exp(-depth * vec3(0.23, 0.052, 0.040)) * (0.82 + 2.4 * cau * exp(-depth * 0.16) * uDay);
    gRough = 1.0;
    bump *= 0.5;
  }

  // Fresh water, drawn from the smooth map rather than the mesh.
  vec4 fw = texture2D(tFresh, muv);
  float bank = (fw.r - 0.5) * 8.0 + (nB.g - 0.5) * (0.35 + 1.5 * smoothstep(0.25, 0.7, steep));
  gWater = smoothstep(-0.12, 0.22, bank) * smoothstep(-0.6, 0.05, wp.y);
  float damp = smoothstep(-2.4, -0.1, bank) * (1.0 - gWater) * land;
  base *= 1.0 - 0.32 * damp * damp * (1.0 - lie);
  gRough = mix(gRough, 0.45, damp * 0.8 * (1.0 - lie));
  if (gWater > 0.001) {
    vec2 flow = (fw.gb * 255.0 - 128.0) / 127.0;
    float run = clamp(length(flow), 0.0, 1.0);
    float fall = fw.a * run;
    // Two copies of the ripple pattern carried downstream in turn hide the reset.
    float ca = fract(uTime * 0.38);
    float cb = fract(uTime * 0.38 + 0.5);
    float speed = 1.6 + 5.0 * fall;
    vec4 ra = texture2D(tWave, (gp - flow * ca * speed) * 0.115);
    vec4 rb = texture2D(tWave, (gp - flow * cb * speed) * 0.115 + 0.37);
    vec4 rip = mix(ra, rb, abs(ca * 2.0 - 1.0));
    vec2 still = texture2D(tWave, gp * 0.045 + uTime * vec2(0.006, 0.004)).xy - 0.5;
    vec2 tilt = mix(still * 0.05, (rip.xy - 0.5) * (0.20 + 0.5 * fall), run);
    float deep = mix(clamp(0.25 + fw.a * 1.3, 0.0, 1.0) * smoothstep(0.0, 2.6, bank), 0.35 * smoothstep(0.0, 1.3, bank), run);
    vec3 bed = mix(vec3(0.075, 0.175, 0.150), vec3(0.006, 0.070, 0.125), deep);
    bed = mix(bed, base * 0.5, smoothstep(0.9, 0.0, bank) * 0.55);
    float froth = run * smoothstep(0.12, 0.6, fall) * smoothstep(0.38, 0.8, rip.a + fall * 0.35);
    froth = max(froth, run * smoothstep(0.02, 0.2, fall) * smoothstep(0.35, 0.05, bank) * smoothstep(0.55, 0.85, rip.a) * 0.5);
    gFoam = froth * gWater;
    // Frozen over: grey-blue, cracked, dusted with snow.
    gIce = smoothstep(0.12, 0.45, snow + (nB.r - 0.5) * 0.25) * (1.0 - smoothstep(0.35, 0.7, fall));
    vec3 ice = mix(vec3(0.42, 0.58, 0.66), vec3(0.80, 0.87, 0.92), smoothstep(0.35, 0.75, nB.r + snow * 0.3)) * (0.85 + 0.15 * smoothstep(0.0, 0.12, nA.a));
    base = mix(base, mix(mix(bed, vec3(0.78, 0.84, 0.86), froth), ice, gIce), gWater);
    N = normalize(mix(N, vec3(tilt.x, 1.0, tilt.y) + vec3(N.x, 0.0, N.z) * run * 0.6, gWater * (1.0 - gIce)));
    bump *= 1.0 - gWater;
    gRough = mix(gRough, mix(0.9, 0.35, gIce), gWater);
  }
#if TIER == 0
  bump = vec2(0.0);
#endif
  float soft = mix(0.45, 1.0, smoothstep(700.0, 90.0, dist));
  gNormal = normalize(N + vec3(bump.x, 0.0, bump.y) * soft);
  diffuseColor.rgb = base;
}`;

const GROUND_LIGHT = /* glsl */ `
{
  float open = mix(1.0, clamp(gOpen * 1.35, 0.25, 1.15), 1.0 - gWater);
  float shade = gShade = cloudShade(vWPos.xz);
  reflectedLight.directDiffuse *= shade * mix(1.0, open, 0.35);
  reflectedLight.indirectDiffuse *= open * mix(0.85, 1.0, shade);
#ifdef STANDARD
  reflectedLight.directSpecular *= shade * open;
#endif
}`;

const GROUND_FINISH = /* glsl */ `
{
  vec3 to = cameraPosition - vWPos;
  float dist = length(to);
  vec3 view = to / dist;
  float shade = gShade;
  if (gWater > 0.001) {
    float open = gWater * (1.0 - gIce) * (1.0 - gFoam * 0.85);
    float fres = 0.10 + 0.90 * pow(1.0 - max(dot(gNormal, view), 0.0), 4.0) * 0.9;
    vec3 r = reflect(-view, gNormal);
    r.y = abs(r.y) + 0.03;
    vec3 lamp = uDay > 0.03 ? uSunDir : uMoonDir;
    float nh = max(dot(gNormal, normalize(lamp + view)), 0.0);
    outgoingLight = mix(outgoingLight, airColor(normalize(r)) * mix(0.8, 1.0, shade), fres * open);
    outgoingLight += (uDay > 0.03 ? uSunCol * uDay : vec3(0.16, 0.20, 0.34)) * (pow(nh, 420.0) * 5.0 + pow(nh, 50.0) * 0.10) * open * shade;
  }
#if TIER > 0
  if (gSparkle > 0.3 && uDay > 0.1) {
    // Single crystals catching the sun, only near enough to see.
    vec3 g = texture2D(tNoise, vWPos.xz * 0.9 + view.xz * 0.35).rgb;
    float glint = smoothstep(0.80, 0.97, g.g * 0.62 + g.r * 0.42) * smoothstep(260.0, 40.0, dist);
    outgoingLight += uSunCol * glint * gSparkle * shade * uDay * 0.9;
  }
#endif
  outgoingLight += diffuseColor.rgb * vec3(0.7, 0.8, 1.0) * flashAt(vWPos) * 1.6;
  outgoingLight = throughAir(outgoingLight, vWPos);
}
#include <opaque_fragment>`;
