/**
 * Plant and rock shapes, and the one texture sheet they share. Everything is built in code:
 * crowns are clusters of leaf cards over a dark core, trunks are bent tubes, rocks are
 * chipped spheres and prisms. Shading that never changes (the dark inside of a crown, the
 * foot of a boulder) is baked into the vertex colours, so the lighting stays cheap.
 *
 * Vertex attributes: `color` = baked shade or bark colour; `aFx` = (how far the wind moves
 * this vertex, how much of the plant's own colour it takes: 0 bark, 1 leaf).
 */
import * as THREE from 'three';

type V3 = [number, number, number];
type Rnd = () => number;

/** Small repeatable generator, so every visitor sees the same shapes. */
function rng(seed: number): Rnd {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------- texture sheet ---
/** Tiles of the texture sheet, four to a row. */
export const enum Tile {
  Bark,
  Leaves,
  Needles,
  Frond,
  Fine,
  Grass,
  Flower,
  Fern,
  Reed,
  Heather,
  Kelp,
  Rock,
  BigLeaf,
  Coral,
  Twigs,
  Straw,
}

function drawTile(g: CanvasRenderingContext2D, tile: Tile, S: number): void {
  const r = rng(tile * 91 + 7);
  const grey = (v: number, a = 1) => `rgba(${v},${v},${v},${a})`;
  const leaf = (x: number, y: number, ang: number, len: number, wid: number, v: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    g.fillStyle = grey(v);
    g.beginPath();
    g.moveTo(0, 0);
    g.quadraticCurveTo(len * 0.45, -wid, len, 0);
    g.quadraticCurveTo(len * 0.45, wid, 0, 0);
    g.fill();
    g.strokeStyle = grey(Math.max(0, v - 38), 0.8);
    g.lineWidth = S / 200;
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(len * 0.92, 0);
    g.stroke();
    g.restore();
  };
  const cluster = (n: number, len: number, wid: number, spread: number) => {
    // Dark leaves first, light ones on top, so a card reads as depth rather than as confetti.
    for (let k = 0; k < n; k++) {
      const q = k / n;
      const a = r() * Math.PI * 2;
      const d = Math.pow(r(), 0.62) * spread * (0.85 + 0.3 * r());
      const x = S / 2 + Math.cos(a) * d * S;
      const y = S / 2 + Math.sin(a) * d * S;
      leaf(x, y, a + (r() - 0.5) * 3.4, len * S * (0.7 + r() * 0.5), wid * S, 118 + q * 105 + r() * 32);
    }
  };
  const blades = (n: number, wid: number, lean: number, lo: number, hi: number, v0 = 120) => {
    for (let k = 0; k < n; k++) {
      const x0 = S * (0.5 + (r() - 0.5) * 0.5);
      const h = S * (lo + r() * (hi - lo));
      const dx = (x0 - S / 2) * lean + (r() - 0.5) * S * 0.2;
      const gr = g.createLinearGradient(0, S, 0, S - h);
      const v = v0 + r() * 60;
      gr.addColorStop(0, grey(v * 0.75));
      gr.addColorStop(1, grey(Math.min(255, v + 60)));
      g.fillStyle = gr;
      g.beginPath();
      g.moveTo(x0 - (wid * S) / 2, S);
      g.quadraticCurveTo(x0 + dx * 0.25, S - h * 0.6, x0 + dx, S - h);
      g.quadraticCurveTo(x0 + dx * 0.25 + wid * S * 0.8, S - h * 0.55, x0 + (wid * S) / 2, S);
      g.fill();
    }
  };
  const speckle = (lo: number, hi: number, n: number, w: number, h: number) => {
    g.fillStyle = grey((lo + hi) / 2);
    g.fillRect(0, 0, S, S);
    for (let k = 0; k < n; k++) {
      g.fillStyle = grey(lo + r() * (hi - lo), 0.55);
      g.beginPath();
      g.ellipse(r() * S, r() * S, r() * w * S, r() * h * S, r() * 0.3, 0, 7);
      g.fill();
    }
  };
  switch (tile) {
    case Tile.Bark:
      speckle(140, 250, 260, 0.02, 0.2);
      break;
    case Tile.Rock:
      speckle(165, 250, 320, 0.09, 0.05);
      break;
    case Tile.Leaves:
      cluster(230, 0.115, 0.036, 0.35);
      break;
    case Tile.Fine:
      cluster(330, 0.08, 0.03, 0.37);
      break;
    case Tile.BigLeaf:
      cluster(80, 0.21, 0.066, 0.29);
      break;
    case Tile.Needles: {
      // A bough seen from above: stem along +x, side twigs swept forward, all of it needles.
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < 15; k++) {
          const u = (k + pass * 0.5) / 15;
          const x = S * (0.04 + u * 0.88);
          const len = S * (0.47 * (1 - u * 0.85) + 0.03) * (0.82 + r() * 0.3);
          for (const side of [-1, 1]) {
            const a = side * (1.05 - u * 0.35);
            const n = 13;
            for (let q = 0; q < n; q++) {
              const d = (q / n) * len;
              const px = x + Math.cos(a) * d;
              const py = S / 2 + Math.sin(a) * d;
              g.strokeStyle = grey((pass ? 165 : 95) + (q / n) * 60 + r() * 30);
              g.lineWidth = S / 110;
              for (const s2 of [-1, 1]) {
                g.beginPath();
                g.moveTo(px, py);
                g.lineTo(px + Math.cos(a + s2 * 0.62) * S * 0.046, py + Math.sin(a + s2 * 0.62) * S * 0.046);
                g.stroke();
              }
            }
          }
        }
      }
      g.strokeStyle = grey(95);
      g.lineWidth = S / 60;
      g.beginPath();
      g.moveTo(0, S / 2);
      g.lineTo(S * 0.93, S / 2);
      g.stroke();
      break;
    }
    case Tile.Frond:
    case Tile.Fern: {
      const n = tile === Tile.Frond ? 34 : 22;
      for (let k = 0; k < n; k++) {
        const u = k / n;
        const x = S * (0.05 + u * 0.88);
        const env = tile === Tile.Frond ? Math.sin(Math.PI * Math.min(1, 0.18 + u * 0.86)) : 1 - u * 0.92;
        for (const side of [-1, 1]) leaf(x, S / 2, side * (1.15 - u * 0.5), S * 0.45 * env + S * 0.03, S * (tile === Tile.Frond ? 0.014 : 0.035), 140 + r() * 80 + u * 20);
      }
      g.strokeStyle = grey(200);
      g.lineWidth = S / 48;
      g.beginPath();
      g.moveTo(0, S / 2);
      g.lineTo(S * 0.93, S / 2);
      g.stroke();
      break;
    }
    case Tile.Grass:
      blades(26, 0.035, 1.5, 0.35, 0.95);
      break;
    case Tile.Straw:
      blades(14, 0.018, 1.2, 0.5, 0.95, 150);
      for (let k = 0; k < 12; k++) leaf(S * (0.25 + r() * 0.5), S * (0.12 + r() * 0.28), -1.4 + r() * 0.5, S * 0.12, S * 0.014, 235);
      break;
    case Tile.Flower:
      // Loose flower heads: pale petals take the plant's tint, the eye stays darker.
      for (let k = 0; k < 9; k++) {
        const x = S * (0.16 + 0.68 * ((k % 3) / 2) + (r() - 0.5) * 0.14);
        const y = S * (0.16 + 0.68 * (Math.floor(k / 3) / 2) + (r() - 0.5) * 0.14);
        const R = S * (0.055 + r() * 0.03);
        for (let p = 0; p < 6; p++) {
          const a = (p / 6) * Math.PI * 2 + k;
          g.fillStyle = grey(225 + r() * 30);
          g.beginPath();
          g.ellipse(x + Math.cos(a) * R * 0.8, y + Math.sin(a) * R * 0.8, R * 0.75, R * 0.45, a, 0, 7);
          g.fill();
        }
        g.fillStyle = 'rgb(190,140,40)';
        g.beginPath();
        g.arc(x, y, R * 0.42, 0, 7);
        g.fill();
      }
      break;
    case Tile.Reed:
      blades(15, 0.026, 0.8, 0.5, 0.96);
      for (let k = 0; k < 5; k++) {
        const x = S * (0.3 + k * 0.1 + (r() - 0.5) * 0.05);
        const y = S * (0.08 + r() * 0.2);
        g.strokeStyle = grey(150);
        g.lineWidth = S / 90;
        g.beginPath();
        g.moveTo(S * 0.5 + (x - S * 0.5) * 0.6, S);
        g.lineTo(x, y);
        g.stroke();
        g.strokeStyle = 'rgb(120,72,40)';
        g.lineWidth = S / 26;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(x, y + S * 0.03);
        g.lineTo(x, y + S * 0.16);
        g.stroke();
      }
      break;
    case Tile.Heather:
      for (let k = 0; k < 24; k++) {
        const x0 = S * (0.5 + (r() - 0.5) * 0.35);
        const a = -Math.PI / 2 + (x0 / S - 0.5) * 2.4 + (r() - 0.5) * 0.4;
        const len = S * (0.45 + r() * 0.42);
        for (let q = 0; q < 26; q++) {
          const d = (q / 26) * len;
          g.fillStyle = grey(95 + q * 5.5 + r() * 25);
          g.beginPath();
          g.arc(x0 + Math.cos(a) * d + (r() - 0.5) * S * 0.03, S + Math.sin(a) * d, S * (0.007 + r() * 0.009), 0, 7);
          g.fill();
        }
      }
      break;
    case Tile.Kelp:
      // One blade, stem along +x, wavy edge.
      g.fillStyle = grey(190);
      g.beginPath();
      g.moveTo(0, S * 0.47);
      for (let k = 0; k <= 24; k++) g.lineTo((k / 24) * S * 0.95, S * (0.5 - 0.3 * Math.sin(Math.PI * Math.min(1, 0.08 + (k / 24) * 0.92)) - 0.05 * Math.sin(k * 1.7)));
      for (let k = 24; k >= 0; k--) g.lineTo((k / 24) * S * 0.95, S * (0.5 + 0.3 * Math.sin(Math.PI * Math.min(1, 0.08 + (k / 24) * 0.92)) + 0.05 * Math.sin(k * 1.7 + 1)));
      g.fill();
      g.strokeStyle = grey(245);
      g.lineWidth = S / 26;
      g.beginPath();
      g.moveTo(0, S / 2);
      g.lineTo(S * 0.9, S / 2);
      g.stroke();
      break;
    case Tile.Coral:
    case Tile.Twigs: {
      const branch = (x: number, y: number, a: number, len: number, w: number, d: number): void => {
        const x1 = x + Math.cos(a) * len;
        const y1 = y + Math.sin(a) * len;
        g.strokeStyle = grey(tile === Tile.Coral ? 150 + (5 - d) * 22 : 150 + r() * 60);
        g.lineWidth = w;
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x1, y1);
        g.stroke();
        if (d <= 0) return;
        const n = tile === Tile.Coral ? 3 : 2 + (r() < 0.6 ? 1 : 0);
        for (let k = 0; k < n; k++) branch(x1, y1, a + ((k + 0.5) / n - 0.5) * 1.7 + (r() - 0.5) * 0.35, len * (0.7 + r() * 0.14), w * 0.72, d - 1);
      };
      if (tile === Tile.Coral) branch(S / 2, S, -Math.PI / 2, S * 0.24, S * 0.06, 4);
      else for (const o of [-0.75, 0, 0.75]) branch(S / 2, S * 0.98, -Math.PI / 2 + o, S * 0.27, S * 0.022, 5);
      break;
    }
  }
}

let sheetTex: THREE.DataTexture | undefined;
/** The shared texture sheet. Smaller mip levels keep the same share of leaf to gap, so distant crowns do not thin out. */
export function plantSheet(tileSize: number): THREE.DataTexture {
  if (sheetTex && sheetTex.image.width === tileSize * 4) return sheetTex;
  sheetTex?.dispose();
  const S = tileSize;
  const N = S * 4;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  const base = new Uint8Array(N * N * 4);
  for (let t = 0; t < 16; t++) {
    g.clearRect(0, 0, S, S);
    drawTile(g, t as Tile, S);
    const src = g.getImageData(0, 0, S, S).data;
    let sum = 0;
    let cnt = 0;
    for (let k = 0; k < src.length; k += 4) {
      if (src[k + 3] > 128) {
        sum += src[k + 1];
        cnt++;
      }
    }
    const mean = cnt ? sum / cnt : 200;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const k = (y * S + x) * 4;
        // Row 0 of the sheet is v = 0, so tiles are stored upside down.
        const o = (((t >> 2) * S + (S - 1 - y)) * N + (t & 3) * S + x) * 4;
        const a = src[k + 3];
        for (let ch = 0; ch < 3; ch++) base[o + ch] = a > 40 ? src[k + ch] : mean * 0.8;
        base[o + 3] = a;
      }
    }
  }
  const mips: { data: Uint8Array; width: number; height: number }[] = [{ data: base, width: N, height: N }];
  let prev = base;
  let w = N;
  while (w > 1) {
    const h = w >> 1;
    const next = new Uint8Array(h * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < h; x++) {
        const o = (y * h + x) * 4;
        const a = (y * 2 * w + x * 2) * 4;
        for (let ch = 0; ch < 4; ch++) next[o + ch] = (prev[a + ch] + prev[a + 4 + ch] + prev[a + w * 4 + ch] + prev[a + w * 4 + 4 + ch] + 2) >> 2;
        next[o + 3] = Math.min(255, next[o + 3] * 1.12);
      }
    }
    mips.push({ data: next, width: h, height: h });
    prev = next;
    w = h;
  }
  const tex = new THREE.DataTexture(base, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mipmaps = mips as unknown as THREE.DataTexture['mipmaps'];
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = S > 128 ? 2 : 1;
  tex.needsUpdate = true;
  sheetTex = tex;
  return tex;
}

// ----------------------------------------------------------- mesh builder ---
interface CardOpts {
  tile: Tile;
  color?: V3;
  /** Sway at the near edge and the far edge. */
  sway?: [number, number];
  leaf?: number;
  normal?: V3;
  /** Fraction the far edge droops, as a share of the length. */
  droop?: number;
  segs?: number;
}

class Builder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  fx: number[] = [];

  vert(p: V3, n: V3, u: number, v: number, tile: Tile, c: V3, sway: number, leaf: number): void {
    this.pos.push(p[0], p[1], p[2]);
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    this.nor.push(n[0] / l, n[1] / l, n[2] / l);
    const e = 0.012;
    this.uv.push(((tile & 3) + e + u * (1 - 2 * e)) / 4, ((tile >> 2) + e + v * (1 - 2 * e)) / 4);
    this.col.push(c[0], c[1], c[2]);
    this.fx.push(sway, leaf);
  }

  /** A strip of leaf texture from `from` along `along`; `across` is its half width. The texture's stem end is at `from`. */
  strip(from: V3, along: V3, across: V3, o: CardOpts): void {
    const segs = o.segs ?? 1;
    const c = o.color ?? [1, 1, 1];
    const [s0, s1] = o.sway ?? [0, 0];
    const leaf = o.leaf ?? 1;
    const len = Math.hypot(...along);
    const row = (u: number) => {
      const y = -(o.droop ?? 0) * len * u * u;
      const m: V3 = [from[0] + along[0] * u, from[1] + along[1] * u + y, from[2] + along[2] * u];
      return [-1, 1].map((s) => [m[0] + across[0] * s, m[1] + across[1] * s, m[2] + across[2] * s] as V3);
    };
    const n: V3 = o.normal ?? [0, 1, 0];
    for (let k = 0; k < segs; k++) {
      const u0 = k / segs;
      const u1 = (k + 1) / segs;
      const [a, b] = row(u0);
      const [d, e] = row(u1);
      const sw0 = s0 + (s1 - s0) * u0;
      const sw1 = s0 + (s1 - s0) * u1;
      const put = (p: V3, u: number, v: number, sw: number) => this.vert(p, n, u, v, o.tile, c, sw, leaf);
      put(a, u0, 0, sw0);
      put(d, u1, 0, sw1);
      put(b, u0, 1, sw0);
      put(b, u0, 1, sw0);
      put(d, u1, 0, sw1);
      put(e, u1, 1, sw1);
    }
  }

  /** A fan of bare twigs growing on from `from`, starting `back` before it. Twigs run up the texture's v axis. */
  twigs(from: V3, along: V3, across: V3, back: number): void {
    const l = Math.hypot(...along);
    const o: V3 = [from[0] - (along[0] / l) * back, from[1] - (along[1] / l) * back, from[2] - (along[2] / l) * back];
    const n: V3 = [along[0], along[1] * 0.6 + 0.3, along[2]];
    for (const [s, t] of [[-1, 0], [1, 0], [-1, 1], [-1, 1], [1, 0], [1, 1]]) {
      const p: V3 = [o[0] + across[0] * s + along[0] * t, o[1] + across[1] * s + along[1] * t, o[2] + across[2] * s + along[2] * t];
      this.vert(p, n, (s + 1) / 2, t, Tile.Twigs, [0.95, 0.95, 0.95], 0.05 + 0.1 * t, 1);
    }
  }

  /** An upright card standing on the ground: texture bottom at `foot`. */
  upright(foot: V3, ang: number, w: number, h: number, o: CardOpts, lean = 0): void {
    const dx = Math.cos(ang) * w * 0.5;
    const dz = Math.sin(ang) * w * 0.5;
    const lx = -Math.sin(ang) * lean * h;
    const lz = Math.cos(ang) * lean * h;
    const c = o.color ?? [1, 1, 1];
    const lo: V3 = [c[0] * 0.72, c[1] * 0.72, c[2] * 0.72];
    const [s0, s1] = o.sway ?? [0, 0.5];
    const n = o.normal ?? [0, 1, 0];
    const L: V3 = [foot[0] - dx, foot[1], foot[2] - dz];
    const R: V3 = [foot[0] + dx, foot[1], foot[2] + dz];
    const LT: V3 = [L[0] + lx, L[1] + h, L[2] + lz];
    const RT: V3 = [R[0] + lx, R[1] + h, R[2] + lz];
    const leaf = o.leaf ?? 1;
    this.vert(L, n, 0, 0, o.tile, lo, s0, leaf);
    this.vert(R, n, 1, 0, o.tile, lo, s0, leaf);
    this.vert(LT, n, 0, 1, o.tile, c, s1, leaf);
    this.vert(LT, n, 0, 1, o.tile, c, s1, leaf);
    this.vert(R, n, 1, 0, o.tile, lo, s0, leaf);
    this.vert(RT, n, 1, 1, o.tile, c, s1, leaf);
  }

  /** A square card centred on `p`, facing `face`, spun by `spin`; shaded as if it belonged to a sphere (`normal`). */
  puff(p: V3, face: V3, spin: number, size: number, o: CardOpts): void {
    const f = new THREE.Vector3(...face).normalize();
    const up = Math.abs(f.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const a = new THREE.Vector3().crossVectors(up, f).normalize();
    const b = new THREE.Vector3().crossVectors(f, a);
    const ca = Math.cos(spin) * size * 0.5;
    const sa = Math.sin(spin) * size * 0.5;
    const ax = a.clone().multiplyScalar(ca).addScaledVector(b, sa);
    const by = b.clone().multiplyScalar(ca).addScaledVector(a, -sa);
    const c = o.color ?? [1, 1, 1];
    const [, sw] = o.sway ?? [0, 0];
    const n = o.normal ?? face;
    const leaf = o.leaf ?? 1;
    const at = (s: number, t: number): V3 => [p[0] + ax.x * s + by.x * t, p[1] + ax.y * s + by.y * t, p[2] + ax.z * s + by.z * t];
    const put = (s: number, t: number) => this.vert(at(s, t), n, (s + 1) / 2, (t + 1) / 2, o.tile, c, sw, leaf);
    put(-1, -1);
    put(1, -1);
    put(-1, 1);
    put(-1, 1);
    put(1, -1);
    put(1, 1);
  }

  /** A bent, tapering tube through `path`. Shade darkens towards the foot. */
  tube(path: V3[], radii: number[], sides: number, color: V3, o: { sway?: number[]; tile?: Tile; leaf?: number; foot?: number } = {}): void {
    const tile = o.tile ?? Tile.Bark;
    const rings = path.map((p, k) => {
      const a = path[Math.max(0, k - 1)];
      const b = path[Math.min(path.length - 1, k + 1)];
      const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      const ref = Math.abs(d.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      const u = new THREE.Vector3().crossVectors(ref, d).normalize();
      const v = new THREE.Vector3().crossVectors(d, u);
      const shade = 1 - (o.foot ?? 0) * Math.max(0, 1 - k / 1.5);
      return Array.from({ length: sides + 1 }, (_, s) => {
        const t = (s / sides) * Math.PI * 2;
        const n = u.clone().multiplyScalar(Math.cos(t)).addScaledVector(v, Math.sin(t));
        return { p: [p[0] + n.x * radii[k], p[1] + n.y * radii[k], p[2] + n.z * radii[k]] as V3, n: [n.x, n.y, n.z] as V3, u: 0.15 + 0.7 * (s / sides), v: 0.1 + 0.8 * (k % 2), shade, sw: o.sway?.[k] ?? 0 };
      });
    });
    for (let k = 0; k < rings.length - 1; k++) {
      for (let s = 0; s < sides; s++) {
        const a = rings[k][s];
        const b = rings[k][s + 1];
        const d = rings[k + 1][s];
        const e = rings[k + 1][s + 1];
        for (const q of [a, b, d, d, b, e]) this.vert(q.p, q.n, q.u, q.v, tile, [color[0] * q.shade, color[1] * q.shade, color[2] * q.shade], q.sw, o.leaf ?? 0);
      }
    }
  }

  /** A sphere with its surface pushed about (detail below 0: just an octahedron); `shade` gives the baked colour of a point on it. */
  blob(center: V3, radii: V3, detail: number, rough: number, seed: number, shade: (x: number, y: number, z: number) => V3, o: { tile?: Tile; leaf?: number; sway?: number; flat?: boolean; cut?: number } = {}): void {
    const g = detail < 0 ? new THREE.OctahedronGeometry(1, 0) : new THREE.IcosahedronGeometry(1, detail);
    const p = g.getAttribute('position');
    const key = new Map<string, number>();
    const r = rng(seed);
    const pts: V3[] = [];
    for (let k = 0; k < p.count; k++) {
      const x = p.getX(k);
      const y = p.getY(k);
      const z = p.getZ(k);
      const id = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      let m = key.get(id);
      if (m === undefined) key.set(id, (m = 1 + (r() - 0.5) * 2 * rough));
      let yy = y * m;
      if (o.cut !== undefined && yy < o.cut) yy = o.cut;
      pts.push([x * m, yy, z * m]);
    }
    for (let k = 0; k < pts.length; k += 3) {
      const [a, b, c] = [pts[k], pts[k + 1], pts[k + 2]].map((q) => new THREE.Vector3(q[0] * radii[0], q[1] * radii[1], q[2] * radii[2]));
      const fn = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).normalize();
      for (let j = 0; j < 3; j++) {
        const q = pts[k + j];
        const w = [a, b, c][j];
        const n: V3 = o.flat ? [fn.x, fn.y, fn.z] : [q[0] / radii[0], q[1] / radii[1], q[2] / radii[2]];
        this.vert([center[0] + w.x, center[1] + w.y, center[2] + w.z], n, 0.5 + 0.24 * (q[0] + q[1] * 0.45), 0.5 + 0.24 * (q[2] - q[1] * 0.45), o.tile ?? Tile.Rock, shade(q[0], q[1], q[2]), o.sway ?? 0, o.leaf ?? 1);
      }
    }
  }

  /** An upright prism (basalt column, ice block): flat sides, a lighter tilted top. */
  prism(x: number, z: number, r: number, h: number, sides: number, turn: number, tilt: number, side: V3, top: V3): void {
    const ring = Array.from({ length: sides }, (_, k) => {
      const a = turn + (k / sides) * Math.PI * 2;
      return [x + Math.cos(a) * r, z + Math.sin(a) * r, h + Math.cos(a) * tilt * r] as V3;
    });
    for (let k = 0; k < sides; k++) {
      const p = ring[k];
      const q = ring[(k + 1) % sides];
      const n: V3 = [(p[0] + q[0]) / 2 - x, 0, (p[1] + q[1]) / 2 - z];
      const lo: V3 = [side[0] * 0.45, side[1] * 0.45, side[2] * 0.45];
      const v = (a: V3, y: number, c: V3, u: number, w: number) => this.vert([a[0], y, a[1]], n, u, w, Tile.Rock, c, 0, 1);
      v(q, 0, lo, 0.8, 0.2);
      v(p, 0, lo, 0.2, 0.2);
      v(q, q[2], side, 0.8, 0.8);
      v(q, q[2], side, 0.8, 0.8);
      v(p, 0, lo, 0.2, 0.2);
      v(p, p[2], side, 0.2, 0.8);
      const up: V3 = [-tilt, 1, 0];
      this.vert([x, h, z], up, 0.5, 0.5, Tile.Rock, top, 0, 1);
      this.vert([q[0], q[2], q[1]], up, 0.8, 0.3, Tile.Rock, top, 0, 1);
      this.vert([p[0], p[2], p[1]], up, 0.3, 0.8, Tile.Rock, top, 0, 1);
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    const f = (a: number[], n: number) => new THREE.BufferAttribute(new Float32Array(a), n);
    g.setAttribute('position', f(this.pos, 3));
    g.setAttribute('normal', f(this.nor, 3));
    g.setAttribute('uv', f(this.uv, 2));
    g.setAttribute('color', f(this.col, 3));
    g.setAttribute('aFx', f(this.fx, 2));
    g.computeBoundingSphere();
    return g;
  }
}

// ------------------------------------------------------------------ crowns ---
const BARK: V3 = [0.2, 0.135, 0.09];
const PALE_BARK: V3 = [0.34, 0.27, 0.2];
const GREY_BARK: V3 = [0.24, 0.215, 0.19];

interface Clump {
  c: V3;
  r: V3;
}

/** Fill clumps with leaf cards over dark cores. `crown` is the whole crown's centre, for shading it as one mass. */
function foliage(b: Builder, clumps: Clump[], cards: number, size: number, tile: Tile, r: Rnd, crown: Clump, opts: { core?: number; sway?: number; droop?: number } = {}): void {
  const lowest = crown.c[1] - crown.r[1];
  const tall = crown.r[1] * 2;
  const shadeAt = (y: number, out: number): number => {
    const u = Math.max(0, Math.min(1, (y - lowest) / tall));
    return (0.48 + 0.66 * u) * (0.7 + 0.3 * out);
  };
  const core = clumps.length > 3 ? 0.72 : 0.62;
  const total = clumps.reduce((s, q) => s + q.r[0] * q.r[2], 0);
  for (const q of clumps) {
    if (opts.core !== 0) {
      b.blob(q.c, [q.r[0] * core, q.r[1] * core, q.r[2] * core], 0, 0.12, 5, (_x, y) => {
        const s = shadeAt(q.c[1] + y * q.r[1] * 0.7, 0.45) * 0.66;
        return [s, s, s];
      }, { tile: Tile.Rock, sway: (opts.sway ?? 0.12) * 0.7 });
    }
    const n = Math.max(3, Math.round((cards * q.r[0] * q.r[2]) / total));
    for (let k = 0; k < n; k++) {
      // Evenly spread directions, fewer underneath where nobody looks.
      const y = 1 - ((k + 0.5) / n) * 1.62;
      const a = k * 2.39996 + r() * 0.5;
      const h = Math.sqrt(Math.max(0, 1 - y * y));
      const d: V3 = [Math.cos(a) * h, y, Math.sin(a) * h];
      const out = 0.72 + r() * 0.26;
      const p: V3 = [q.c[0] + d[0] * q.r[0] * out, q.c[1] + d[1] * q.r[1] * out, q.c[2] + d[2] * q.r[2] * out];
      const face: V3 = [d[0] + (r() - 0.5) * 0.9, d[1] + (r() - 0.5) * 0.9 + 0.25, d[2] + (r() - 0.5) * 0.9];
      const s = shadeAt(p[1], Math.max(0, d[1] * 0.5 + 0.5)) * (0.9 + r() * 0.22);
      const nrm: V3 = [
        (p[0] - crown.c[0]) / crown.r[0] + d[0] * 0.8,
        (p[1] - crown.c[1]) / crown.r[1] + d[1] * 0.8 + 0.25,
        (p[2] - crown.c[2]) / crown.r[2] + d[2] * 0.8,
      ];
      b.puff(p, face, r() * 6.3, size * (0.82 + r() * 0.4), { tile, color: [s, s, s * 0.96], normal: nrm, sway: [0, (opts.sway ?? 0.12) * (0.6 + r() * 0.8)] });
    }
  }
}

/** Trunk with a slight lean, and branches reaching to each clump. */
function trunkTo(b: Builder, height: number, radius: number, clumps: Clump[], color: V3, sides: number, r: Rnd, lean = 0.25): void {
  const lx = (r() - 0.5) * lean * height * 0.4;
  const lz = (r() - 0.5) * lean * height * 0.4;
  const at = (u: number): V3 => [lx * u * u, height * u, lz * u * u];
  b.tube([[0, -0.6, 0], at(0.12), at(0.5), at(1)], [radius * 1.55, radius * 1.02, radius * 0.8, radius * 0.45], sides, color, { foot: 0.45, sway: [0, 0, 0.01, 0.04] });
  for (const q of clumps) {
    const u = Math.max(0.35, Math.min(0.95, (q.c[1] - q.r[1] * 1.3) / height));
    const p = at(u);
    const mid: V3 = [(p[0] + q.c[0]) / 2, (p[1] + q.c[1]) / 2 - q.r[1] * 0.15, (p[2] + q.c[2]) / 2];
    b.tube([p, mid, q.c], [radius * 0.45, radius * 0.32, radius * 0.14], Math.max(3, sides - 3), color, { sway: [0.02, 0.05, 0.08] });
  }
}

function ringClumps(n: number, R: number, y: number, rad: number, ry: number, r: Rnd, jitterY = 0.5): Clump[] {
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2 + r() * 0.7;
    const s = 0.82 + r() * 0.36;
    return { c: [Math.cos(a) * R * (0.8 + r() * 0.35), y + (r() - 0.5) * jitterY, Math.sin(a) * R * (0.8 + r() * 0.35)] as V3, r: [rad * s, ry * s, rad * s] as V3 };
  });
}

export interface Model {
  near: THREE.BufferGeometry;
  /** Simpler shape for the middle distance; small plants have none and simply fade out. */
  mid: THREE.BufferGeometry | null;
  /** Which far silhouette stands in for it, and that silhouette's height and width. */
  far: { shape: FarShape; h: number; w: number; tone: number } | null;
}

export const enum FarShape {
  Round,
  Cone,
  Flat,
  Bare,
  Crag,
  Palm,
}

/** Round broadleaf (oak, beech): a wide lower tier of clumps, a smaller upper tier. */
function broadleaf(seed: number, tall: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const w = 7.2 / tall / 1.0;
    const crown: Clump = { c: [0, tall * 0.64, 0], r: [w * 2.9, tall * 0.36, w * 2.9] };
    const clumps = [
      ...ringClumps(5, 1.55 * w, tall * 0.54, 1.5 * w, 1.15, r, 1),
      ...ringClumps(3, 0.8 * w, tall * 0.74, 1.35 * w, 1.1, r, 0.6),
      { c: [0.1, tall * 0.88, -0.1] as V3, r: [1.05 * w, 0.85, 1.05 * w] as V3 },
    ];
    trunkTo(b, tall * 0.7, 0.3, lod ? [] : clumps, BARK, lod ? 4 : 7, r);
    if (lod) foliage(b, [{ c: [0, tall * 0.55, 0], r: [2.6 * w, 1.6, 2.6 * w] }, { c: [0, tall * 0.8, 0], r: [1.8 * w, 1.4, 1.8 * w] }], 22, 2.7, Tile.Leaves, r, crown);
    else foliage(b, clumps, 120, 1.75, Tile.Leaves, r, crown);
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Round, h: tall * 1.0, w: 5.6 * (7.2 / tall), tone: 0.86 } };
}

/** Slender birch or poplar: pale trunk, a narrow loose crown. */
function slender(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const crown: Clump = { c: [0, 4.9, 0], r: [1.6, 3.2, 1.6] };
    const clumps: Clump[] = [];
    for (let k = 0; k < 6; k++) {
      const u = k / 5;
      const a = k * 2.4;
      const s = Math.sin(Math.PI * (0.22 + u * 0.68));
      clumps.push({ c: [Math.cos(a) * 0.55 * s, 2.7 + u * 4.6, Math.sin(a) * 0.55 * s], r: [0.65 + 0.65 * s, 0.95, 0.65 + 0.65 * s] });
    }
    trunkTo(b, 6.8, 0.17, lod ? [] : clumps.slice(0, 4), [0.62, 0.59, 0.54], lod ? 3 : 6, r, 0.3);
    if (lod) foliage(b, [{ c: [0, 3.6, 0], r: [1.35, 1.5, 1.35] }, { c: [0, 5.9, 0], r: [1.05, 1.7, 1.05] }], 18, 2.1, Tile.Leaves, r, crown);
    else foliage(b, clumps, 78, 1.35, Tile.Leaves, r, crown, { sway: 0.17 });
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Round, h: 7.8, w: 3.1, tone: 0.86 } };
}

/** Spruce: whorls of boughs that droop more towards the ground. */
function conifer(seed: number, tall: number, wide: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    b.tube([[0, -0.6, 0], [0, tall * 0.3, 0], [0.05, tall * 0.95, 0]], [0.32, 0.2, 0.04], lod ? 3 : 6, BARK, { foot: 0.4, sway: [0, 0, 0.09] });
    const tiers = lod ? 7 : 13;
    for (let k = 0; k < tiers; k++) {
      const u = k / (tiers - 1);
      const y = tall * (0.17 + 0.76 * Math.pow(u, 0.93));
      const len = wide * (1 - u * 0.88) * (0.92 + r() * 0.16);
      const n = lod ? 5 : Math.round(8 - u * 3.5);
      const turn = r() * 6.3;
      // A dark inner skirt keeps the sky from showing straight through the tree.
      const lo = (lod ? 0.52 : 0.42) + 0.28 * u;
      const cone = lod ? 0.82 : 0.74;
      for (let s = 0; s < 5; s++) {
        const a0 = turn + (s / 5) * Math.PI * 2;
        const a1 = turn + ((s + 1) / 5) * Math.PI * 2;
        const am = (a0 + a1) / 2;
        const nn: V3 = [Math.cos(am), 0.5, Math.sin(am)];
        const yb = y - len * 0.42;
        const yt = y + (tall * 1.15) / tiers;
        b.vert([Math.cos(a1) * len * cone, yb, Math.sin(a1) * len * cone], nn, 0.75, 0.3, Tile.Leaves, [lo * 0.7, lo * 0.7, lo * 0.7], 0.03 * u, 1);
        b.vert([Math.cos(a0) * len * cone, yb, Math.sin(a0) * len * cone], nn, 0.25, 0.3, Tile.Leaves, [lo * 0.7, lo * 0.7, lo * 0.7], 0.03 * u, 1);
        b.vert([0, yt, 0], nn, 0.5, 0.7, Tile.Fine, [lo, lo, lo], 0.05 * u, 1);
      }
      for (let s = 0; s < n; s++) {
        const a = turn + (s / n) * Math.PI * 2 + (r() - 0.5) * 0.25;
        const l = len * (0.86 + r() * 0.26);
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const hw = l * (lod ? 0.72 : 0.5);
        const sh = (0.52 + 0.55 * u) * (0.88 + r() * 0.24);
        b.strip([ca * 0.05, y + l * 0.08, sa * 0.05], [ca * l, l * 0.02, sa * l], [-sa * hw, 0, ca * hw], {
          tile: Tile.Needles,
          color: [sh, sh, sh],
          normal: [ca * 0.75, 0.8, sa * 0.75],
          droop: 0.52 - 0.16 * u,
          segs: lod ? 1 : 2,
          sway: [0.02 * u, 0.07 + 0.05 * u],
        });
      }
    }
    // Leader shoot.
    for (const a of [0, 1.57]) b.strip([0, tall * 0.88, 0], [0, tall * 0.15, 0], [Math.cos(a) * 0.35, 0, Math.sin(a) * 0.35], { tile: Tile.Needles, normal: [0, 1, 0.3], sway: [0.08, 0.12] });
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Cone, h: tall * 1.02, w: wide * 1.75, tone: 0.95 } };
}

/** Rainforest giant: buttressed pale trunk, a high spreading crown and hanging vines. */
function giant(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const H = 11.5;
    const crown: Clump = { c: [0, H - 0.6, 0], r: [4.4, 2.6, 4.4] };
    const clumps = [...ringClumps(6, 2.6, H - 1.1, 1.75, 1.05, r, 1.2), ...ringClumps(3, 1.1, H + 0.3, 1.7, 1.1, r, 0.5)];
    trunkTo(b, H - 1, 0.42, lod ? [] : clumps, PALE_BARK, lod ? 4 : 8, r, 0.1);
    if (!lod) {
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + 0.4;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const out = 1.35 + r() * 0.4;
        const h = 2.1 + r() * 0.7;
        // Buttress: a thin fin, seen from both sides.
        for (const side of [-1, 1]) {
          const n: V3 = [-s * side, 0.25, c * side];
          const t = 0.07 * side;
          const o: V3 = [-s * t, 0, c * t];
          const P: V3[] = [[c * 0.25 + o[0], h, s * 0.25 + o[2]], [c * 0.25 + o[0], -0.5, s * 0.25 + o[2]], [c * out + o[0], -0.5, s * out + o[2]]];
          const col: V3 = [PALE_BARK[0] * 0.8, PALE_BARK[1] * 0.8, PALE_BARK[2] * 0.8];
          const ord = side > 0 ? [0, 2, 1] : [0, 1, 2];
          for (const q of ord) b.vert(P[q], n, 0.3 + q * 0.2, 0.3 + q * 0.2, Tile.Bark, col, 0, 0);
        }
      }
      for (let k = 0; k < 9; k++) {
        const a = r() * 6.3;
        const R = 1.2 + r() * 2.4;
        const len = 2.5 + r() * 4;
        const top: V3 = [Math.cos(a) * R, H - 1.4, Math.sin(a) * R];
        b.strip(top, [(r() - 0.5) * 0.6, -len, (r() - 0.5) * 0.6], [Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3], { tile: Tile.Fern, color: [0.55, 0.6, 0.5], normal: [Math.cos(a), 0.6, Math.sin(a)], sway: [0.06, 0.4] });
      }
    }
    if (lod) foliage(b, [{ c: [0, H - 0.9, 0], r: [4.1, 1.5, 4.1] }, { c: [0, H + 0.5, 0], r: [2.7, 1.3, 2.7] }], 28, 3.3, Tile.BigLeaf, r, crown);
    else foliage(b, clumps, 125, 2.1, Tile.BigLeaf, r, crown);
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Flat, h: 13, w: 8.6, tone: 0.8 } };
}

/** Understorey jungle tree: denser and darker than the temperate broadleaf, big leaves down to head height. */
function jungle(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const crown: Clump = { c: [0, 4.6, 0], r: [2.9, 2.6, 2.9] };
    const clumps = [...ringClumps(4, 1.35, 3.4, 1.45, 1.1, r, 1.2), ...ringClumps(3, 0.9, 5.1, 1.35, 1.0, r, 0.6), { c: [0, 6.2, 0] as V3, r: [1.05, 0.8, 1.05] as V3 }];
    trunkTo(b, 5.2, 0.24, lod ? [] : clumps, GREY_BARK, lod ? 4 : 6, r);
    if (lod) foliage(b, [{ c: [0, 3.8, 0], r: [2.4, 1.6, 2.4] }, { c: [0, 5.6, 0], r: [1.7, 1.2, 1.7] }], 20, 2.8, Tile.BigLeaf, r, crown);
    else foliage(b, clumps, 88, 1.95, Tile.BigLeaf, r, crown);
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Round, h: 6.9, w: 5.2, tone: 0.78 } };
}

/** Coconut palm: a curved ringed trunk and arching fronds. */
function palm(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const H = 7.4;
    const lean = 1.5;
    const top: V3 = [lean, H, 0.2];
    b.tube([[0, -0.6, 0], [0.12, H * 0.25, 0], [0.55, H * 0.62, 0.08], top], [0.34, 0.2, 0.16, 0.14], lod ? 3 : 7, PALE_BARK, { foot: 0.35, sway: [0, 0.01, 0.08, 0.2] });
    const n = lod ? 9 : 17;
    for (let k = 0; k < n; k++) {
      const a = k * 2.39996;
      const u = k / n; // older fronds hang lower
      const l = 3.0 + r() * 0.6;
      const rise = 0.85 - u * 0.95;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const hw = lod ? 0.85 : 0.62;
      const sh = 1.05 - u * 0.42;
      b.strip([top[0], top[1] - 0.05, top[2]], [c * l, l * rise, s * l], [-s * hw, 0, c * hw], { tile: Tile.Frond, color: [sh, sh, sh * 0.92], normal: [c * 0.5, 0.9, s * 0.5], droop: 0.62, segs: lod ? 2 : 4, sway: [0.2, 0.5] });
    }
    if (!lod) for (let k = 0; k < 4; k++) b.blob([top[0] + Math.cos(k * 1.7) * 0.25, H - 0.3, top[2] + Math.sin(k * 1.7) * 0.25], [0.17, 0.2, 0.17], 0, 0, 1, () => [0.3, 0.2, 0.08], { leaf: 0, sway: 0.2 });
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Palm, h: 8.4, w: 6.4, tone: 0.9 } };
}

/** Acacia: a forked trunk under a wide, flat, layered canopy. */
function acacia(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const crown: Clump = { c: [0, 5.2, 0], r: [4.2, 1.5, 4.2] };
    const clumps: Clump[] = [
      ...ringClumps(5, 2.35, 4.9, 1.6, 0.5, r, 0.7),
      { c: [0.4, 5.7, -0.2], r: [1.9, 0.5, 1.9] },
      { c: [-1.0, 5.95, 0.9], r: [1.2, 0.42, 1.2] },
    ];
    b.tube([[0, -0.6, 0], [0.05, 0.9, 0], [0.25, 2.1, 0.1]], [0.38, 0.26, 0.24], lod ? 4 : 7, BARK, { foot: 0.35 });
    const forks = lod ? clumps.slice(0, 3) : clumps;
    for (const q of forks) b.tube([[0.25, 2.05, 0.1], [q.c[0] * 0.55, 3.6, q.c[2] * 0.55], [q.c[0], q.c[1], q.c[2]]], [0.17, 0.11, 0.05], lod ? 3 : 4, BARK, { sway: [0, 0.03, 0.07] });
    if (lod) foliage(b, [{ c: [0, 4.95, 0], r: [3.5, 0.55, 3.5] }, { c: [0, 5.7, 0], r: [2.1, 0.5, 2.1] }], 20, 2.6, Tile.Fine, r, crown);
    else foliage(b, clumps, 92, 1.75, Tile.Fine, r, crown);
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Flat, h: 6.4, w: 7.6, tone: 0.84 } };
}

/** Mangrove: arching stilt roots, a low dense crown. */
function mangrove(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const crown: Clump = { c: [0, 3.9, 0], r: [2.6, 1.7, 2.6] };
    const clumps = [...ringClumps(5, 1.35, 3.5, 1.25, 0.8, r, 0.6), { c: [0, 4.6, 0] as V3, r: [1.45, 0.85, 1.45] as V3 }];
    b.tube([[0, 1.0, 0], [0.1, 2.2, 0.05], [0, 3.8, 0]], [0.22, 0.17, 0.08], lod ? 3 : 6, GREY_BARK, {});
    const roots = lod ? 5 : 9;
    for (let k = 0; k < roots; k++) {
      const a = (k / roots) * Math.PI * 2 + r() * 0.4;
      const out = 1.1 + r() * 0.9;
      const c = Math.cos(a);
      const s = Math.sin(a);
      b.tube([[0, 1.25 + r() * 0.5, 0], [c * out * 0.6, 1.05, s * out * 0.6], [c * out, -0.7, s * out]], [0.09, 0.075, 0.06], 3, GREY_BARK, { foot: 0 });
    }
    if (lod) foliage(b, [{ c: [0, 3.7, 0], r: [2.3, 1.1, 2.3] }], 16, 2.4, Tile.Leaves, r, crown);
    else foliage(b, clumps, 72, 1.5, Tile.Leaves, r, crown);
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Round, h: 5.2, w: 4.8, tone: 0.78 } };
}

/** A leafless tree: a winter crown of twigs, or (without twigs) a dead snag. */
function bare(seed: number, twigs: boolean): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const col: V3 = [1, 1, 1];
    const H = twigs ? 5.6 : 5.0;
    b.tube([[0, -0.6, 0], [0.06, H * 0.35, 0], [0.22, H * 0.7, 0.1], [0.12, H, 0.2]], [0.36, 0.24, 0.15, 0.04], lod ? 3 : 6, col, { foot: 0.35, leaf: 1, sway: [0, 0, 0.02, 0.05] });
    const n = lod ? 4 : twigs ? 9 : 6;
    for (let k = 0; k < n; k++) {
      const a = k * 2.4 + r();
      const y0 = H * (0.36 + 0.52 * (k / n));
      const l = (twigs ? 2.3 : 1.7) * (1 - 0.45 * (k / n)) * (twigs ? 1 : 0.5 + r() * 0.7);
      const c = Math.cos(a);
      const s = Math.sin(a);
      const tip: V3 = [c * l, y0 + l * (0.75 + r() * 0.3), s * l];
      b.tube([[0.1, y0, 0.03], [c * l * 0.55, y0 + l * 0.3, s * l * 0.55], tip], [0.11, 0.07, 0.025], 3, col, { leaf: 1, sway: [0.02, 0.04, 0.08] });
      if (twigs) {
        for (const t of lod ? [0] : [0, 1.57]) {
          const w = l * 0.75;
          const px = -s * Math.cos(t) * w;
          const pz = c * Math.cos(t) * w;
          b.twigs(tip, [c * l * 0.75, l * 0.95, s * l * 0.75], [px, Math.sin(t) * w, pz], l * 0.45);
        }
      }
    }
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Bare, h: twigs ? 7.4 : 5.2, w: twigs ? 4.6 : 2.6, tone: 0.8 } };
}

// ------------------------------------------------------------ small plants ---
function shrub(seed: number, tile: Tile, h: number, w: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const crown: Clump = { c: [0, h * 0.5, 0], r: [w, h * 0.55, w] };
    const clumps = lod ? [{ c: [0, h * 0.45, 0] as V3, r: [w * 0.9, h * 0.5, w * 0.9] as V3 }] : [...ringClumps(3, w * 0.5, h * 0.42, w * 0.55, h * 0.38, r, h * 0.2), { c: [0, h * 0.66, 0] as V3, r: [w * 0.5, h * 0.34, w * 0.5] as V3 }];
    foliage(b, clumps, lod ? 7 : 26, w * (lod ? 1.5 : 0.95), tile, r, crown, { sway: 0.1 });
    return b.build();
  };
  return { near: make(0), mid: make(1), far: null };
}

/** Upright cards crossing at one foot: reeds, heather, ferny clumps, sea grass. */
function tussock(seed: number, tile: Tile, cards: number, w: number, h: number, sway: number, spread = 0.3): Model {
  const make = (n: number) => {
    const b = new Builder();
    const r = rng(seed);
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI + r() * 0.4;
      const o: V3 = [(r() - 0.5) * spread * w * 2, -0.08, (r() - 0.5) * spread * w * 2];
      const s = 0.85 + r() * 0.3;
      b.upright(o, a, w * s, h * s, { tile, color: [s, s, s], sway: [0, sway], normal: [(r() - 0.5) * 0.5, 1, (r() - 0.5) * 0.5] }, (r() - 0.5) * 0.35);
    }
    return b.build();
  };
  return { near: make(cards), mid: null, far: null };
}

/** Fern: fronds arching out of one crown. */
function fern(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  for (let k = 0; k < 9; k++) {
    const a = k * 2.4;
    const l = 1.15 + r() * 0.4;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const v = 0.75 + r() * 0.35;
    b.strip([0, 0, 0], [c * l, l * (0.75 - k * 0.04), s * l], [-s * 0.34, 0, c * 0.34], { tile: Tile.Fern, color: [v, v, v], droop: 0.6, segs: 3, normal: [c * 0.4, 1, s * 0.4], sway: [0, 0.16] });
  }
  return { near: b.build(), mid: null, far: null };
}

/** Saguaro: ribbed columns with raised arms. */
function cactus(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  const col: V3 = [1, 1, 1];
  const column = (path: V3[], rad: number) => {
    const p = [...path];
    const last = p[p.length - 1];
    p.push([last[0], last[1] + rad * 0.75, last[2]]);
    b.tube(p, [...path.map(() => rad), rad * 0.15], 8, col, { leaf: 1, foot: 0.35, tile: Tile.Bark });
  };
  column([[0, -0.4, 0], [0, 1.6, 0], [0.03, 3.4, 0]], 0.36);
  const arms = 2 + Math.floor(r() * 2);
  for (let k = 0; k < arms; k++) {
    const a = k * 2.6 + r();
    const y = 1.1 + r() * 0.9;
    const c = Math.cos(a);
    const s = Math.sin(a);
    column([[c * 0.3, y, s * 0.3], [c * 0.8, y + 0.12, s * 0.8], [c * 0.98, y + 0.45, s * 0.98], [c * 1.0, y + 1.1 + r() * 0.6, s * 1.0]], 0.21);
  }
  return { near: b.build(), mid: null, far: null };
}

/** Low desert rosettes and barrels. */
function succulent(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  for (let k = 0; k < 13; k++) {
    const a = k * 2.4;
    const l = 0.95 - k * 0.03;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const up = 0.35 + k * 0.09;
    b.tube([[c * 0.06, 0, s * 0.06], [c * l * 0.55, l * up * 0.7, s * l * 0.55], [c * l * 0.85, l * up * 1.35, s * l * 0.85]], [0.09, 0.13, 0.01], 4, [0.8 + r() * 0.25, 0.9, 0.85], { leaf: 1, foot: 0.4, tile: Tile.Rock });
  }
  return { near: b.build(), mid: null, far: null };
}

/** Alpine cushion: a tight mound dotted with flowers. */
function cushion(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  b.blob([0, 0.05, 0], [0.75, 0.42, 0.7], 1, 0.08, seed, (_x, y) => {
    const s = 0.55 + 0.5 * Math.max(0, y);
    return [s, s, s];
  }, { tile: Tile.Fine, cut: -0.2 });
  for (let k = 0; k < 5; k++) {
    const a = k * 2.4 + r();
    const d = 0.15 + r() * 0.3;
    const p: V3 = [Math.cos(a) * d, 0.42 - d * 0.28, Math.sin(a) * d];
    b.puff(p, [p[0], 0.9, p[2]], r() * 6, 0.55, { tile: Tile.Flower, color: k % 2 ? [1.0, 0.55, 0.78] : [0.95, 0.92, 0.98], leaf: 0, normal: [0, 1, 0] });
  }
  return { near: b.build(), mid: null, far: null };
}

// ----------------------------------------------------------------- the sea ---
/** Giant kelp: a rope of stalk with long blades streaming from it. */
function kelp(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    for (let st = 0; st < (lod ? 1 : 3); st++) {
      const ox = st ? (r() - 0.5) * 1.6 : 0;
      const oz = st ? (r() - 0.5) * 1.6 : 0;
      const H = 1 - st * 0.18;
      const n = lod ? 7 : 11;
      b.tube([[ox, -0.05, oz], [ox + 0.1, H * 0.5, oz], [ox, H, oz + 0.1]], [0.05, 0.04, 0.02], 3, [0.7, 0.7, 0.6], { leaf: 1, sway: [0, 0.4, 0.9] });
      // The canopy: blades trailing flat at the top.
      for (let k = 0; k < (lod ? 4 : 7); k++) {
        const a = -0.4 + (k - 2) * 0.35 + st;
        const l = 0.8 + r() * 0.8;
        const c = Math.cos(a);
        const s = Math.sin(a);
        b.strip([ox + k * 0.1, H, oz + (k - 2) * 0.18], [c * l, 0, s * l], [-s * 0.1, 0, c * 0.1], { tile: Tile.Kelp, color: [1.0, 0.95, 0.7], normal: [0, 1, 0], sway: [0.8, 1.2] });
      }
      for (let k = 0; k < n; k++) {
        const u = (k + 0.6) / n;
        const a = k * 2.4 + st;
        const l = (lod ? 1.5 : 1.15) * (0.75 + r() * 0.5);
        const c = Math.cos(a);
        const s = Math.sin(a);
        const v = 0.6 + 0.5 * u;
        b.strip([ox, H * u, oz], [c * l, 0.09, s * l], [-s * 0.12, 0.035, c * 0.12], { tile: Tile.Kelp, color: [v, v, v * 0.8], droop: -0.03, segs: 2, normal: [c * 0.4, 1, s * 0.4], sway: [0.9 * u, 0.9 * u + 0.35] });
      }
    }
    return b.build();
  };
  return { near: make(0), mid: make(1), far: null };
}

/** Coral heads: brain, staghorn, fan and plate growing together. */
function coral(seed: number, kind: number): Model {
  const b = new Builder();
  const r = rng(seed);
  if (kind === 0) {
    b.blob([0, 0.25, 0], [1.1, 0.8, 1.0], 2, 0.07, seed, (_x, y) => {
      const s = 0.55 + 0.5 * (y * 0.5 + 0.5);
      return [s, s, s];
    }, { cut: -0.4 });
    b.blob([1.1, 0.12, 0.4], [0.55, 0.42, 0.5], 1, 0.08, seed + 1, () => [0.8, 0.75, 0.6], { cut: -0.4 });
  } else if (kind === 1) {
    for (let k = 0; k < 13; k++) {
      const a = k * 2.4;
      const d = 0.12 + 0.05 * k;
      const h = 1.5 - 0.05 * k + r() * 0.4;
      const x = Math.cos(a) * d;
      const z = Math.sin(a) * d;
      b.tube([[x, -0.1, z], [x * 1.6, h * 0.55, z * 1.6], [x * 1.9 + (r() - 0.5) * 0.3, h, z * 1.9 + (r() - 0.5) * 0.3]], [0.13, 0.1, 0.05], 4, [0.9, 0.9, 0.9], { leaf: 1, foot: 0.45, tile: Tile.Rock });
    }
  } else {
    for (let k = 0; k < 4; k++) b.upright([(r() - 0.5) * 0.9, -0.1, (r() - 0.5) * 0.9], r() * 3, 1.7, 1.5 + r() * 0.5, { tile: Tile.Coral, sway: [0, 0.12], normal: [0.2, 1, 0.3] });
    for (let k = 0; k < 3; k++) b.blob([(r() - 0.5) * 1.6, 0.25 + k * 0.24, (r() - 0.5) * 1.6], [0.75, 0.07, 0.7], 1, 0.1, seed + k, (_x, y) => (y > 0 ? [0.85, 0.95, 1.0] : [0.4, 0.45, 0.5]));
  }
  return { near: b.build(), mid: null, far: null };
}

// ------------------------------------------------------------------- rocks ---
const rockShade = (x: number, y: number, z: number): V3 => {
  const s = (0.5 + 0.5 * Math.max(0, Math.min(1, y * 0.8 + 0.55))) * (0.92 + 0.08 * Math.sin(x * 9 + z * 7));
  return [s, s, s];
};

/** A stone: a ball chipped flat by random planes, so facets of different sizes meet at real edges. */
function chipped(b: Builder, at: V3, size: V3, detail: number, seed: number, planes = 11): void {
  const r = rng(seed * 7 + 1);
  const cuts = Array.from({ length: planes }, (_, k) => {
    const y = 1 - ((k + 0.5) / planes) * 1.7;
    const a = k * 2.4 + r();
    const h = Math.sqrt(Math.max(0, 1 - y * y));
    return new THREE.Vector4(Math.cos(a) * h, y, Math.sin(a) * h, 0.66 + r() * 0.26);
  });
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.getAttribute('position');
  const d = new THREE.Vector3();
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k < p.count; k++) {
    d.fromBufferAttribute(p, k).normalize();
    let R = 1;
    for (const q of cuts) {
      const along = d.x * q.x + d.y * q.y + d.z * q.z;
      if (along > 0.05) R = Math.min(R, q.w / along);
    }
    pts.push(new THREE.Vector3(d.x * R * size[0], d.y * R * size[1], d.z * R * size[2]));
  }
  const n = new THREE.Vector3();
  for (let k = 0; k < pts.length; k += 3) {
    n.crossVectors(pts[k + 1].clone().sub(pts[k]), pts[k + 2].clone().sub(pts[k])).normalize();
    const tone = 0.93 + 0.14 * Math.abs((n.x * 3.7 + n.z * 5.1) % 1);
    for (let j = 0; j < 3; j++) {
      const q = pts[k + j];
      const y = q.y / size[1];
      const s = (0.5 + 0.55 * Math.max(0, Math.min(1, y * 0.7 + 0.6))) * tone;
      b.vert([at[0] + q.x, at[1] + q.y, at[2] + q.z], [n.x, n.y, n.z], 0.5 + q.x * 0.3, 0.5 + (q.z + q.y) * 0.22, Tile.Rock, [s, s, s * 0.98], 0, 1);
    }
  }
}

function boulder(seed: number, tall: number): Model {
  const make = (detail: number) => {
    const b = new Builder();
    chipped(b, [0, 0.22, 0], [1.1, tall, 0.92], detail, seed);
    if (detail > 1) {
      chipped(b, [1.05, 0.02, 0.35], [0.38, 0.32, 0.34], 1, seed + 3, 7);
      chipped(b, [-0.55, 0.0, 0.95], [0.24, 0.18, 0.26], 0, seed + 5, 6);
    }
    return b.build();
  };
  return { near: make(2), mid: make(1), far: null };
}

/** Loose stones fanned over a steep slope. */
function scree(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  for (let k = 0; k < 13; k++) {
    const a = r() * 6.3;
    const d = Math.sqrt(r()) * 1.7;
    const s = 0.14 + r() * r() * 0.42;
    chipped(b, [Math.cos(a) * d, s * 0.2, Math.sin(a) * d], [s, s * 0.7, s * 0.85], s > 0.3 ? 1 : 0, seed + k, 7);
  }
  return { near: b.build(), mid: null, far: null };
}

/** A stand of basalt columns, tallest in the middle. */
function basalt(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const R = 0.42;
    for (let gy = -2; gy <= 2; gy++) {
      for (let gx = -2; gx <= 2; gx++) {
        const x = (gx + (gy & 1) * 0.5) * R * 1.72;
        const z = gy * R * 1.5;
        const d = Math.hypot(x, z);
        const h = (3.4 - d * 1.15) * (0.7 + r() * 0.5);
        const v = 0.8 + r() * 0.35;
        if (h < 0.35 || (lod && r() < 0.35)) continue;
        b.prism(x, z, R * (lod ? 1.2 : 0.98), h, lod ? 4 : 6, 0.52, (r() - 0.5) * 0.35, [v, v, v], [v * 1.35, v * 1.32, v * 1.28]);
      }
    }
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Crag, h: 3.2, w: 3.2, tone: 0.8 } };
}

/** Sea stack: a banded pillar undercut at the waterline, with a green cap. */
function stack(seed: number): Model {
  const make = (lod: number) => {
    const b = new Builder();
    const r = rng(seed);
    const layers = lod ? 4 : 8;
    const sides = lod ? 6 : 9;
    const H = 11;
    const prof = (u: number) => (u < 0.12 ? 1.15 - u * 2.2 : 1.0 - u * 0.42) * 2.1;
    const rim = Array.from({ length: sides }, () => 0.8 + r() * 0.4);
    const ring = (k: number) => {
      const u = k / layers;
      const jig = 0.9 + r() * 0.2;
      return Array.from({ length: sides }, (_, s) => {
        const a = (s / sides) * Math.PI * 2;
        const R = prof(u) * rim[s] * jig * (0.95 + r() * 0.1);
        return [Math.cos(a) * R + u * 0.5, -3 + u * H, Math.sin(a) * R] as V3;
      });
    };
    let lo = ring(0);
    for (let k = 1; k <= layers; k++) {
      const hi = ring(k);
      const band = (k % 2 ? 0.82 : 1.05) * (0.6 + 0.45 * (k / layers));
      for (let s = 0; s < sides; s++) {
        const [p, q, t, w] = [lo[s], lo[(s + 1) % sides], hi[s], hi[(s + 1) % sides]];
        const am = ((s + 0.5) / sides) * Math.PI * 2;
        const n: V3 = [Math.cos(am), 0.2, Math.sin(am)];
        for (const [v, i] of [[q, 0], [p, 1], [w, 2], [w, 2], [p, 1], [t, 3]] as [V3, number][]) b.vert(v, n, 0.2 + (i & 1) * 0.6, 0.2 + (i >> 1) * 0.6, Tile.Rock, [band, band, band * 0.97], 0, 1);
      }
      lo = hi;
    }
    const top: V3 = [0.5, H - 2.7, 0];
    for (let s = 0; s < sides; s++) {
      b.vert(top, [0, 1, 0], 0.5, 0.5, Tile.Rock, [0.16, 0.24, 0.08], 0, 0);
      b.vert(lo[(s + 1) % sides], [0, 1, 0], 0.7, 0.4, Tile.Rock, [0.12, 0.19, 0.06], 0, 0);
      b.vert(lo[s], [0, 1, 0], 0.4, 0.7, Tile.Rock, [0.12, 0.19, 0.06], 0, 0);
    }
    return b.build();
  };
  return { near: make(0), mid: make(1), far: { shape: FarShape.Crag, h: 8.2, w: 3.6, tone: 0.8 } };
}

/** Ice: tilted translucent-looking slabs. */
function ice(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  for (let k = 0; k < 5; k++) {
    const a = k * 2.4;
    const d = k ? 0.55 + r() * 0.35 : 0;
    b.prism(Math.cos(a) * d, Math.sin(a) * d, 0.3 + r() * 0.3, (k ? 0.6 : 1.5) + r() * 0.7, 4 + (k % 3), r() * 3, (r() - 0.5) * 1.3, [0.8, 0.95, 1.05], [1.05, 1.1, 1.12]);
  }
  return { near: b.build(), mid: null, far: null };
}

/** Driftwood: a bleached log with broken limbs. */
function driftwood(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  const c: V3 = [0.5, 0.45, 0.38];
  b.tube([[-1.7, 0.14, 0], [-0.4, 0.2, 0.15], [0.9, 0.26, 0], [1.8, 0.5, -0.25]], [0.13, 0.2, 0.17, 0.05], 6, c);
  b.tube([[0.7, 0.25, 0], [1.05, 0.55, 0.5], [1.1, 0.95, 0.75]], [0.09, 0.06, 0.015], 4, c);
  b.tube([[-0.6, 0.2, 0.1], [-0.9, 0.42, -0.4], [-1.2 - r() * 0.2, 0.5, -0.8]], [0.08, 0.05, 0.015], 4, c);
  return { near: b.build(), mid: null, far: null };
}

/** Shells and pebbles left at the tideline. */
function shells(seed: number): Model {
  const b = new Builder();
  const r = rng(seed);
  const tints: V3[] = [[0.9, 0.78, 0.66], [0.85, 0.6, 0.5], [0.93, 0.9, 0.84], [0.5, 0.48, 0.45]];
  for (let k = 0; k < 9; k++) {
    const a = r() * 6.3;
    const d = Math.sqrt(r()) * 1.2;
    const s = 0.08 + r() * 0.1;
    const t = tints[Math.floor(r() * 4)];
    b.blob([Math.cos(a) * d, 0.04, Math.sin(a) * d], [s, s * 0.5, s * 1.25], 0, 0.1, seed + k, (_x, y) => [t[0] * (0.75 + 0.3 * y), t[1] * (0.75 + 0.3 * y), t[2] * (0.75 + 0.3 * y)], { flat: true, leaf: 0 });
  }
  return { near: b.build(), mid: null, far: null };
}

// ------------------------------------------------------------- far shapes ---
/** Silhouettes one unit high and one wide, for the thousands of trees too far off to resolve. `full` spends a few more triangles on rounder crowns. */
export function farShapes(full: boolean): THREE.BufferGeometry[] {
  const lit = (y: number): V3 => {
    const s = 0.42 + 0.72 * y;
    return [s, s, s];
  };
  const round = new Builder();
  round.tube([[0, -0.08, 0], [0, 0.4, 0]], [0.05, 0.035], 3, BARK);
  // A solid heart, and a few leafy cards over it that give the outline its ragged edge.
  const crown = (b: Builder, y: number, w: number, h: number, seed: number) => {
    b.blob([0, y, 0], full ? [w * 0.76, h * 0.76, w * 0.76] : [w * 0.88, h * 0.88, w * 0.88], full ? 0 : -1, 0.12, seed, (_x, t) => {
      const v = lit(t * 0.5 + 0.45)[0] * 0.66;
      return [v, v, v];
    }, { tile: Tile.Rock });
    const sides = full ? 4 : 2;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * Math.PI * 2 + 0.4;
      const side = k < sides ? 1 : 0;
      const d: V3 = [Math.cos(a) * side * 0.8, side ? 0.55 : 1, Math.sin(a) * side * 0.8];
      const v = side ? 0.74 : 0.98;
      b.puff([d[0] * w * 0.62, y + d[1] * h * (side ? 0.3 : 0.72), d[2] * w * 0.62], [d[0], d[1] * (w / h), d[2]], k * 1.3, w * (side ? 1.62 : 1.85), { tile: Tile.Leaves, color: [v, v, v], normal: [d[0], d[1] + 0.35, d[2]] });
    }
  };
  crown(round, 0.62, 0.5, 0.38, 11);
  const cone = new Builder();
  cone.tube([[0, -0.08, 0], [0, 0.2, 0]], [0.06, 0.05], 3, BARK);
  for (const [y0, y1, R, s0, s1] of [[0.1, 0.72, 0.5, 0.4, 0.95], [0.45, 1, 0.31, 0.62, 1.2]]) {
    for (let k = 0; k < 6; k++) {
      const a0 = (k / 6) * Math.PI * 2;
      const a1 = ((k + 1) / 6) * Math.PI * 2;
      const n = (a: number): V3 => [Math.cos(a), 0.55, Math.sin(a)];
      cone.vert([Math.cos(a1) * R, y0, Math.sin(a1) * R], n(a1), 0.75, 0.3, Tile.Rock, [s0, s0, s0], 0, 1);
      cone.vert([Math.cos(a0) * R, y0, Math.sin(a0) * R], n(a0), 0.25, 0.3, Tile.Rock, [s0, s0, s0], 0, 1);
      cone.vert([0, y1, 0], n((a0 + a1) / 2), 0.5, 0.75, Tile.Rock, [s1, s1, s1], 0, 1);
    }
  }
  const flat = new Builder();
  flat.tube([[0, -0.08, 0], [0, 0.75, 0]], [0.035, 0.025], 3, BARK);
  crown(flat, 0.82, 0.5, 0.17, 17);
  const sticks = new Builder();
  sticks.tube([[0, -0.08, 0], [0, 0.75, 0]], [0.045, 0.02], 3, [0.9, 0.9, 0.9], { leaf: 1 });
  for (let k = 0; k < 4; k++) {
    const a = k * 1.7;
    sticks.tube([[0, 0.3 + k * 0.09, 0], [Math.cos(a) * 0.42, 0.72 + k * 0.08, Math.sin(a) * 0.42]], [0.03, 0.006], 3, [0.9, 0.9, 0.9], { leaf: 1 });
  }
  const crag = new Builder();
  crag.blob([0, 0.42, 0], [0.5, 0.6, 0.5], 0, 0.16, 23, rockShade, { flat: true });
  const fronds = new Builder();
  fronds.tube([[0, -0.08, 0], [0.05, 0.5, 0], [0.18, 0.88, 0]], [0.035, 0.025, 0.02], 3, PALE_BARK);
  for (let k = 0; k < 7; k++) {
    const a = k * 2.4;
    const x = Math.cos(a);
    const z = Math.sin(a);
    const y = 0.98 - k * 0.012;
    const n: V3 = [x * 0.4, 1, z * 0.4];
    const s = 1.05 - k * 0.06;
    const tip: V3 = [0.18 + x * 0.5, y - 0.16, z * 0.5];
    const mid = (w: number): V3 => [0.18 + x * 0.27 - z * w, y + 0.02, z * 0.27 + x * w];
    const root: V3 = [0.18, 0.88, 0];
    for (const [p, q, t] of [[root, mid(-0.07), mid(0.07)], [mid(0.07), mid(-0.07), tip]]) for (const v of [p, q, t]) fronds.vert(v, n, 0.4, 0.5, Tile.Rock, [s, s, s], 0, 1);
  }
  return [round, cone, flat, sticks, crag, fronds].map((b) => b.build());
}

// ---------------------------------------------------------------- the list ---
/** Every kind of plant and stone that can stand on a cell. */
export const enum Kind {
  Oak,
  Beech,
  Birch,
  Spruce,
  Fir,
  Giant,
  Jungle,
  Palm,
  Acacia,
  Mangrove,
  Bare,
  Snag,
  Shrub,
  Thorn,
  Reed,
  Heather,
  Cactus,
  Succulent,
  Cushion,
  Fern,
  BoulderA,
  BoulderB,
  Scree,
  Basalt,
  Stack,
  Ice,
  Drift,
  Shells,
  Kelp,
  SeaGrass,
  Brain,
  Stag,
  Fan,
  Count,
}

const MAKERS: (() => Model)[] = [
  () => broadleaf(3, 7.2),
  () => broadleaf(14, 8.6),
  () => slender(5),
  () => conifer(6, 9.2, 2.3),
  () => conifer(17, 7.4, 2.5),
  () => giant(8),
  () => jungle(9),
  () => palm(10),
  () => acacia(11),
  () => mangrove(12),
  () => bare(13, true),
  () => bare(21, false),
  () => shrub(15, Tile.Leaves, 1.5, 1.25),
  () => shrub(16, Tile.Fine, 1.25, 1.2),
  () => tussock(18, Tile.Reed, 4, 1.6, 2.5, 0.35, 0.35),
  () => tussock(19, Tile.Heather, 6, 1.5, 0.95, 0.08, 0.45),
  () => cactus(22),
  () => succulent(23),
  () => cushion(24),
  () => fern(25),
  () => boulder(31, 0.72),
  () => boulder(37, 0.95),
  () => scree(41),
  () => basalt(43),
  () => stack(47),
  () => ice(53),
  () => driftwood(59),
  () => shells(61),
  () => kelp(67),
  () => tussock(71, Tile.Grass, 5, 1.5, 1.3, 0.4, 0.5),
  () => coral(73, 0),
  () => coral(79, 1),
  () => coral(83, 2),
];

const cache: (Model | undefined)[] = [];
/** Built on first use and kept: the shapes never depend on the world. */
export function model(kind: Kind): Model {
  return (cache[kind] ??= MAKERS[kind]());
}

let tufts: THREE.BufferGeometry[] | undefined;
/** Ground cover: short turf, tall seeding grass, a flowering tuft. */
export function tuftShapes(): THREE.BufferGeometry[] {
  if (tufts) return tufts;
  const turf = (seed: number, tile: Tile, n: number, w: number, h: number) => {
    const b = new Builder();
    const r = rng(seed);
    for (let k = 0; k < n; k++) b.upright([(r() - 0.5) * 0.5, -0.06, (r() - 0.5) * 0.5], (k / n) * Math.PI + r() * 0.5, w, h * (0.85 + r() * 0.3), { tile, sway: [0, 0.16 * h] }, (r() - 0.5) * 0.5);
    return b;
  };
  const flowers = turf(3, Tile.Grass, 2, 1.1, 0.6);
  const r = rng(77);
  // Heads carry leaf = 0.5: the shader gives those the flower colour instead of the grass colour.
  for (let k = 0; k < 2; k++) flowers.puff([(r() - 0.5) * 0.4, 0.62 + k * 0.08, (r() - 0.5) * 0.4], [(r() - 0.5) * 0.6, 1, (r() - 0.5) * 0.6], r() * 6, 0.95, { tile: Tile.Flower, normal: [0, 1, 0], leaf: 0.5, sway: [0, 0.12] });
  tufts = [turf(1, Tile.Grass, 3, 1.15, 0.72).build(), turf(2, Tile.Straw, 3, 1.1, 1.35).build(), flowers.build()];
  return tufts;
}
