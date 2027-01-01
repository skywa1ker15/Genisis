/**
 * Small tileable textures every surface shader samples instead of computing noise per pixel.
 * They are made once in the browser: no image files, and cheaper on a phone than procedural
 * noise because the GPU also filters them at a distance (no shimmer).
 */
import * as THREE from 'three';

/** Integer hash on a wrapped lattice, so every pattern tiles. */
function lattice(period: number, seed: number): Float32Array {
  const a = new Float32Array(period * period);
  for (let i = 0; i < a.length; i++) {
    let h = Math.imul(i + 1, 0x27d4eb2d) ^ Math.imul(seed + 7, 0x165667b1);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    a[i] = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  return a;
}

/** Tileable value noise with `period` lattice cells across the texture, accumulated into `out`. */
function addNoise(out: Float32Array, n: number, period: number, amp: number, seed: number): void {
  const L = lattice(period, seed);
  const k = period / n;
  for (let y = 0; y < n; y++) {
    const v = y * k;
    const y0 = v | 0;
    let fy = v - y0;
    fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const r0 = y0 * period;
    const r1 = ((y0 + 1) % period) * period;
    for (let x = 0; x < n; x++) {
      const u = x * k;
      const x0 = u | 0;
      let fx = u - x0;
      fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
      const x1 = (x0 + 1) % period;
      const a = L[r0 + x0];
      const b = L[r0 + x1];
      const c = L[r1 + x0];
      const d = L[r1 + x1];
      out[y * n + x] += amp * (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy);
    }
  }
}

function fbm(n: number, period: number, octaves: number, seed: number): Float32Array {
  const out = new Float32Array(n * n);
  let amp = 1;
  for (let o = 0; o < octaves && period <= n; o++) {
    addNoise(out, n, period, amp, seed + o * 31);
    amp *= 0.5;
    period *= 2;
  }
  return normalise(out);
}

/** Stretch to 0..1 so a shader can rely on the full range. */
function normalise(a: Float32Array): Float32Array {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of a) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const k = 1 / (hi - lo || 1);
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - lo) * k;
  return a;
}

/** Cell noise: distance to the nearest point, and how close the second nearest is (0 on a crack). */
function worley(n: number, period: number, seed: number): { near: Float32Array; crack: Float32Array } {
  const px = lattice(period, seed);
  const py = lattice(period, seed + 99);
  const near = new Float32Array(n * n);
  const crack = new Float32Array(n * n);
  const k = period / n;
  for (let y = 0; y < n; y++) {
    const v = y * k;
    const cy = v | 0;
    for (let x = 0; x < n; x++) {
      const u = x * k;
      const cx = u | 0;
      let a = 9;
      let b = 9;
      for (let j = -1; j <= 1; j++) {
        const yy = (cy + j + period) % period;
        for (let i = -1; i <= 1; i++) {
          const q = yy * period + ((cx + i + period) % period);
          const dx = cx + i + px[q] - u;
          const dy = cy + j + py[q] - v;
          const d = dx * dx + dy * dy;
          if (d < a) {
            b = a;
            a = d;
          } else if (d < b) b = d;
        }
      }
      near[y * n + x] = Math.min(1, Math.sqrt(a));
      crack[y * n + x] = Math.min(1, Math.sqrt(b) - Math.sqrt(a));
    }
  }
  return { near, crack };
}

type Bytes = Uint8Array<ArrayBuffer>;
function pack(n: number, ch: Float32Array[]): Bytes {
  const d = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) for (let k = 0; k < 4; k++) d[i * 4 + k] = Math.max(0, Math.min(255, Math.round(ch[k][i] * 255)));
  return d;
}

function sheet(n: number, d: Bytes): THREE.DataTexture {
  const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = n > 128 ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
  t.generateMipmaps = true;
  // Small sheets belong to low quality, where every texture read counts.
  t.anisotropy = n > 128 ? 4 : 1;
  t.needsUpdate = true;
  return t;
}

/** Surface tilt of a height pattern, stored as two channels around 0.5. */
function tilt(h: Float32Array, n: number, k: number): [Float32Array, Float32Array] {
  const gx = new Float32Array(n * n);
  const gy = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const up = ((y + n - 1) % n) * n;
    const dn = ((y + 1) % n) * n;
    for (let x = 0; x < n; x++) {
      gx[y * n + x] = 0.5 + (h[y * n + ((x + n - 1) % n)] - h[y * n + ((x + 1) % n)]) * k;
      gy[y * n + x] = 0.5 + (h[up + x] - h[dn + x]) * k;
    }
  }
  return [gx, gy];
}

export interface SurfaceTextures {
  /** r: broad fractal, g: fine fractal, b: pebbles / clumps, a: cracks. */
  noise: THREE.DataTexture;
  /** rg: tilt of soil and turf, ba: tilt of broken rock. */
  detail: THREE.DataTexture;
  /** rg: tilt of a choppy sea, b: wave height, a: foam lace. */
  wave: THREE.DataTexture;
}

/** The same as bytes, with the sheet of puffs: slow to work out, so it is done off the page's own thread. */
export interface SurfacePixels {
  side: number;
  noise: Bytes;
  detail: Bytes;
  wave: Bytes;
  billow: Bytes;
}

const pixels = new Map<number, SurfacePixels>();
const cache = new Map<number, SurfaceTextures>();

/** Take in bytes worked out elsewhere. */
export function primeSurface(p: SurfacePixels): void {
  if (!pixels.has(p.side)) pixels.set(p.side, p);
}

export function surfaceTextures(n: number): SurfaceTextures {
  let have = cache.get(n);
  if (!have) {
    const p = pixels.get(n) ?? surfacePixels(n);
    pixels.set(n, p);
    cache.set(n, (have = { noise: sheet(n, p.noise), detail: sheet(n, p.detail), wave: sheet(n, p.wave) }));
  }
  return have;
}

export function surfacePixels(n: number): SurfacePixels {
  const broad = fbm(n, 4, 6, 11);
  const fine = fbm(n, 16, 5, 47);
  const cells = worley(n, 18, 5);
  const cracks = worley(n, 7, 23);
  // Bend the crack lines so rock does not look like tiles.
  const bent = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const xx = (x + Math.round((fine[i] - 0.5) * n * 0.05) + n) % n;
      const yy = (y + Math.round((broad[i] - 0.5) * n * 0.08) + n) % n;
      bent[i] = Math.min(1, cracks.crack[yy * n + xx] * 2.6);
    }
  }
  const noise = pack(n, [broad, fine, cells.near, bent]);

  const turf = new Float32Array(n * n);
  const rock = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) {
    turf[i] = fine[i] * 0.7 + (1 - cells.near[i]) * 0.3;
    rock[i] = Math.sqrt(bent[i]) * 0.16 + (1 - Math.abs(broad[i] * 2 - 1)) * 0.55 + (1 - Math.abs(fine[i] * 2 - 1)) * 0.38;
  }
  const s = n / 60;
  const detail = pack(n, [...tilt(turf, n, s), ...tilt(rock, n, s * 0.8)]);

  // A sea surface as a sum of waves whose lengths all divide the tile, running mostly one way.
  const h = new Float32Array(n * n);
  const rnd = lattice(16, 77);
  const sin = new Float32Array(n);
  for (let k = 0; k < n; k++) sin[k] = Math.sin((k / n) * Math.PI * 2);
  for (let w = 0; w < 26; w++) {
    const ang = 0.5 + (rnd[w * 3] - 0.5) * 2.1;
    const f = 2 + w * 0.62;
    const kx = Math.round(Math.cos(ang) * f);
    const ky = Math.round(Math.sin(ang) * f);
    const len = Math.hypot(kx, ky) || 1;
    const amp = 1 / len ** 1.25;
    const ph = Math.floor(rnd[w * 3 + 1] * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const p = (((kx * x + ky * y + ph) % n) + n) % n;
        // Crests a little sharper than troughs.
        const v = 0.5 + 0.5 * sin[p];
        h[y * n + x] += amp * v * Math.sqrt(v);
      }
    }
  }
  normalise(h);
  const lace = worley(n, 13, 61);
  const lace2 = worley(n, 29, 83);
  const foam = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) foam[i] = Math.max(0, 1 - lace.crack[i] * 2.2) * 0.65 + Math.max(0, 1 - lace2.crack[i] * 2.4) * 0.35 + (fine[i] - 0.5) * 0.35;
  // Stretch the tilt over the whole byte range: coarser steps would show as patches in reflections.
  let steepest = 0;
  for (const c of tilt(h, n, 1)) for (const v of c) steepest = Math.max(steepest, Math.abs(v - 0.5));
  const wave = pack(n, [...tilt(h, n, 0.499 / steepest), h, foam]);

  return { side: n, noise, detail, wave, billow: billowPixels() };
}

let billow: THREE.DataTexture | undefined;
/**
 * Four cauliflower-shaped puffs in a 2x2 sheet, with their surface tilt baked in so smoke and
 * cloud can be lit from the sun's side. rg: tilt, b: thickness, a: opacity.
 */
export function billowTexture(): THREE.DataTexture {
  if (billow) return billow;
  billow = sheet(256, [...pixels.values()][0]?.billow ?? billowPixels());
  billow.wrapS = billow.wrapT = THREE.ClampToEdgeWrapping;
  return billow;
}

function billowPixels(): Bytes {
  const n = 256;
  const half = n / 2;
  const fine = fbm(n, 16, 4, 133);
  const h = new Float32Array(n * n);
  const rnd = lattice(16, 401);
  for (let v = 0; v < 4; v++) {
    const ox = (v % 2) * half;
    const oy = (v >> 1) * half;
    const lumps: number[][] = [[half / 2, half / 2, half * 0.27]];
    for (let k = 0; k < 15; k++) {
      const a = rnd[v * 40 + k * 2] * Math.PI * 2;
      const d = half * (0.1 + 0.17 * rnd[v * 40 + k * 2 + 1]);
      lumps.push([half / 2 + Math.cos(a) * d, half / 2 + Math.sin(a) * d, half * (0.1 + 0.1 * rnd[(v * 53 + k * 7) % 256])]);
    }
    for (const [cx, cy, r] of lumps) {
      for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(half - 1, cy + r); y++) {
        for (let x = Math.max(0, Math.ceil(cx - r)); x <= Math.min(half - 1, cx + r); x++) {
          const left = r * r - (x - cx) * (x - cx) - (y - cy) * (y - cy);
          if (left <= 0) continue;
          const i = (oy + y) * n + ox + x;
          h[i] = Math.max(h[i], (Math.sqrt(left) + r * 0.4) / (half * 0.42));
        }
      }
    }
    for (let y = oy; y < oy + half; y++) for (let x = ox; x < ox + half; x++) if (h[y * n + x] > 0) h[y * n + x] -= (fine[y * n + x] - 0.35) * 0.3;
  }
  // Soften before taking the tilt: cloud has no hard creases.
  for (let pass = 0; pass < 3; pass++) {
    const src = h.slice();
    for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      h[i] = (src[i] * 2 + src[i - 1] + src[i + 1] + src[i - n] + src[i + n]) / 6;
    }
  }
  const [gx, gy] = tilt(h, n, 3.2);
  const thick = new Float32Array(n * n);
  const alpha = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const i = y * n + x;
    const dx = ((x % half) - half / 2) / (half / 2);
    const dy = ((y % half) - half / 2) / (half / 2);
    const rim = Math.max(0, 1 - Math.hypot(dx, dy));
    thick[i] = Math.max(0, Math.min(1, h[i]));
    alpha[i] = Math.min(1, Math.max(0, h[i] * 1.5)) * Math.min(1, rim * 3);
  }
  return pack(n, [gx, gy, thick, alpha]);
}
