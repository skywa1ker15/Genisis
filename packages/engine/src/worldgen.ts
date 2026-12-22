/**
 * Procedural planet generation. Everything here is a pure function of
 * (seed, size) and is never stored: both the runner and the viewer rebuild it.
 * Changes creatures make to the terrain later are stored as sparse deltas on
 * top of this base.
 */
import type { Geology } from './geology.ts';
import { clamp, fbm, hash2, smoothstep, valueNoise } from './core.ts';

export const SEA_LEVEL = 0.38;

export const enum Water {
  Land = 0,
  Ocean = 1,
  Lake = 2,
  River = 3,
}

export interface StaticWorld {
  seed: number;
  size: number;
  /** Elevation 0..1; SEA_LEVEL is the ocean surface. */
  height: Float32Array;
  /** Water surface elevation for lake cells (else equals height). */
  waterLevel: Float32Array;
  water: Uint8Array;
  /** 0..255 river magnitude (log of upstream catchment). */
  river: Uint8Array;
  /** Local steepness 0..1. */
  slope: Float32Array;
  /** Climatic rainfall 0..1. */
  rainBase: Float32Array;
  /** Annual-mean sea-level-corrected temperature in °C. */
  baseTemp: Float32Array;
  /** Moisture floor 0..255 from nearby fresh water and coast. */
  waterProx: Uint8Array;
  /** Indices of all non-ocean, non-lake cells (rivers included). */
  land: Uint32Array;
  /** Walking distance in cells to the nearest fresh water (0 on rivers, 255 = none within reach). */
  waterDist: Uint8Array;
  /** The island's volcano: crater centre (cells) and cone radius (cells). */
  volcano: { x: number; y: number; r: number };
  /** 0..255 nearness to the volcano: basalt and ash near the crater, rich soil on the lower slopes. */
  volcanic: Uint8Array;
  /** Sunlit shallow sea cells (indices), where sea plants grow and swimmers can feed. */
  shallow: Uint32Array;
  /** Geology revision this terrain was built from (0 = the original, unchanging terrain). */
  revision: number;
}

/** Ocean cells no deeper than this (in height units) count as shallow. */
export const SHALLOW_DEPTH = 0.06;

/** Share of the map that is ocean. Lower = a bigger island. */
export const OCEAN_SHARE = 0.36;
/** Cone radius as a share of the map. */
const VOLCANO_R = 0.085;

class MinHeap {
  private idx: Uint32Array;
  private key: Float32Array;
  private n = 0;
  constructor(cap: number) {
    this.idx = new Uint32Array(cap);
    this.key = new Float32Array(cap);
  }
  get size(): number {
    return this.n;
  }
  push(i: number, k: number): void {
    let p = this.n++;
    while (p > 0) {
      const parent = (p - 1) >> 1;
      if (this.key[parent] <= k) break;
      this.idx[p] = this.idx[parent];
      this.key[p] = this.key[parent];
      p = parent;
    }
    this.idx[p] = i;
    this.key[p] = k;
  }
  pop(): number {
    const top = this.idx[0];
    const n = --this.n;
    if (n > 0) {
      const li = this.idx[n];
      const lk = this.key[n];
      let p = 0;
      for (;;) {
        let c = 2 * p + 1;
        if (c >= n) break;
        if (c + 1 < n && this.key[c + 1] < this.key[c]) c++;
        if (this.key[c] >= lk) break;
        this.idx[p] = this.idx[c];
        this.key[p] = this.key[c];
        p = c;
      }
      this.idx[p] = li;
      this.key[p] = lk;
    }
    return top;
  }
}

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

export function generateStaticWorld(seed: number, size: number, geo: Geology | null = null): StaticWorld {
  const n = size * size;
  const raw = new Float32Array(n);

  // --- Elevation: continents, ridged mountain belts, fine detail ------------
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size;
      const ny = y / size;
      // Warp the coastline so the island has capes, bays and peninsulas rather than a round shore.
      const wx = (fbm(seed + 3, nx * 3.1, ny * 3.1, 3) - 0.5) * 0.34;
      const wy = (fbm(seed + 5, nx * 3.1 + 7.3, ny * 3.1 + 1.9, 3) - 0.5) * 0.34;
      const dx = (nx + wx) * 2 - 1;
      const dy = (ny + wy) * 2 - 1;
      const edge = Math.max(Math.abs(dx), Math.abs(dy));
      const radial = (dx * dx + dy * dy) / 2;
      // The warp may pull land outward, so the true map border is sunk regardless: the world is always ringed by sea.
      const border = Math.max(Math.abs(nx * 2 - 1), Math.abs(ny * 2 - 1));
      const falloff = (1 - smoothstep(0.66, 1.04, edge * 0.6 + radial * 0.75)) * (1 - smoothstep(0.8, 0.96, border));
      const continent = fbm(seed + 11, nx * 2.4, ny * 2.4, 5);
      const beltMask = smoothstep(0.5, 0.78, valueNoise(seed + 23, nx * 1.7, ny * 1.7));
      const r = fbm(seed + 37, nx * 5.5, ny * 5.5, 4);
      const ridge = 1 - Math.abs(2 * r - 1);
      const mountains = ridge * ridge * beltMask;
      const detail = fbm(seed + 53, nx * 18, ny * 18, 3) - 0.5;
      raw[y * size + x] = (0.12 + continent * 0.62 + mountains * 0.42 + detail * 0.05) * falloff;
    }
  }

  // Normalise so a fixed share of the planet is ocean regardless of seed.
  const sorted = Float32Array.from(raw).sort();
  const pivot = sorted[Math.floor(n * OCEAN_SHARE)];
  const top = sorted[n - 1];
  const height = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const h = raw[i];
    height[i] =
      h <= pivot ? (SEA_LEVEL * h) / pivot : SEA_LEVEL + (1 - SEA_LEVEL) * pow01((h - pivot) / (top - pivot));
  }

  // --- The volcano: on solid ground in the warm south, where the land is already high ---
  let vx = 0.5;
  let vy = 0.62;
  let bestH = -1;
  for (let k = 0; k < 40; k++) {
    const cx = 0.28 + 0.44 * hash2(seed + 211, k, 1);
    const cy = 0.5 + 0.26 * hash2(seed + 223, k, 2);
    const h = height[Math.floor(cy * size) * size + Math.floor(cx * size)];
    // Prefer land, but not the very highest ground (the cone should stand on its own).
    const score = h > SEA_LEVEL + 0.04 ? 1 - Math.abs(h - 0.55) : -1;
    if (score > bestH) {
      bestH = score;
      vx = cx;
      vy = cy;
    }
  }
  const volcanic = new Uint8Array(n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ddx = x / size - vx;
      const ddy = y / size - vy;
      const d = Math.sqrt(ddx * ddx + ddy * ddy) / VOLCANO_R;
      const i = y * size + x;
      if (d < 1) {
        // A cone rising to ~0.86 with a crater in its summit, blended into the land around it.
        const c = 1 - d;
        const peak = d < 0.14 ? 0.82 - (0.14 - d) * 0.9 : SEA_LEVEL + 0.06 + 0.42 * c * c * (2 - c) ;
        const blend = c < 0.35 ? c / 0.35 : 1;
        const target = peak > height[i] ? peak : height[i];
        height[i] += (target - height[i]) * blend;
      }
      if (d < 1.7) volcanic[i] = Math.round(255 * (1 - d / 1.7));
    }
  }

  // --- Climate statics ------------------------------------------------------
  const rainBase = new Float32Array(n);
  const baseTemp = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    const lat = y / (size - 1); // 0 = cold north, 1 = warm south
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const nx = x / size;
      const ny = y / size;
      const elev = Math.max(0, height[i] - SEA_LEVEL);
      const wet = fbm(seed + 71, nx * 2.1, ny * 2.1, 4);
      rainBase[i] = clamp(0.02 + (wet - 0.37) * 1.7 + elev * 0.35, 0.02, 1);
      baseTemp[i] = 4 + 32 * lat - elev * 34 + (valueNoise(seed + 89, nx * 3, ny * 3) - 0.5) * 3;
    }
  }

  // --- Depression filling (priority flood) → lakes --------------------------
  const filled = new Float32Array(n);
  const seen = new Uint8Array(n);
  const heap = new MinHeap(n);
  for (let x = 0; x < size; x++) {
    for (const i of [x, (size - 1) * size + x]) {
      if (!seen[i]) {
        seen[i] = 1;
        filled[i] = height[i];
        heap.push(i, height[i]);
      }
    }
  }
  for (let y = 0; y < size; y++) {
    for (const i of [y * size, y * size + size - 1]) {
      if (!seen[i]) {
        seen[i] = 1;
        filled[i] = height[i];
        heap.push(i, height[i]);
      }
    }
  }
  const EPS = 1e-5;
  while (heap.size > 0) {
    const i = heap.pop();
    const x = i % size;
    const y = (i - x) / size;
    for (let k = 0; k < 4; k++) {
      const xx = x + DX[k];
      const yy = y + DY[k];
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const j = yy * size + xx;
      if (seen[j]) continue;
      seen[j] = 1;
      const f = Math.max(height[j], filled[i] + EPS);
      filled[j] = f;
      heap.push(j, f);
    }
  }

  const water = new Uint8Array(n);
  const waterLevel = Float32Array.from(height);
  for (let i = 0; i < n; i++) {
    if (height[i] <= SEA_LEVEL) {
      water[i] = Water.Ocean;
      waterLevel[i] = SEA_LEVEL;
    } else if (filled[i] - height[i] > 0.012) {
      water[i] = Water.Lake;
      waterLevel[i] = filled[i];
    }
  }

  // --- Flow accumulation → rivers ------------------------------------------
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const orderArr = Array.from(order).sort((a, b) => filled[b] - filled[a] || a - b);
  const acc = new Float32Array(n);
  for (let i = 0; i < n; i++) acc[i] = water[i] === Water.Ocean ? 0 : 0.3 + rainBase[i];
  for (let o = 0; o < n; o++) {
    const i = orderArr[o];
    if (water[i] === Water.Ocean) continue;
    const x = i % size;
    const y = (i - x) / size;
    let best = -1;
    let bestDrop = 0;
    for (let k = 0; k < 8; k++) {
      const xx = x + DX[k];
      const yy = y + DY[k];
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const j = yy * size + xx;
      const drop = (filled[i] - filled[j]) * (k < 4 ? 1 : 0.7071);
      if (drop > bestDrop) {
        bestDrop = drop;
        best = j;
      }
    }
    if (best >= 0) acc[best] += acc[i];
  }
  const river = new Uint8Array(n);
  const riverThreshold = 0.0011 * n;
  const logSpan = Math.log2(n) - Math.log2(riverThreshold);
  for (let i = 0; i < n; i++) {
    if (water[i] !== Water.Land || acc[i] < riverThreshold) continue;
    water[i] = Water.River;
    river[i] = clamp(Math.round(60 + (195 * (Math.log2(acc[i]) - Math.log2(riverThreshold))) / logSpan), 60, 255);
    waterLevel[i] = height[i];
  }

  // --- Slope ----------------------------------------------------------------
  const slope = new Float32Array(n);
  const slopeScale = size / 6;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      let m = 0;
      for (let k = 0; k < 4; k++) {
        const xx = x + DX[k];
        const yy = y + DY[k];
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        const d = Math.abs(height[i] - height[yy * size + xx]);
        if (d > m) m = d;
      }
      slope[i] = clamp(m * slopeScale, 0, 1);
    }
  }

  // --- Proximity to water (multi-source BFS) → moisture floor ---------------
  const waterProx = new Uint8Array(n);
  const dist = new Uint8Array(n).fill(255);
  const src = new Uint8Array(n); // 1 = coast, 2 = fresh water
  let frontier: number[] = [];
  for (let i = 0; i < n; i++) {
    if (water[i] !== Water.Land) {
      dist[i] = 0;
      src[i] = water[i] === Water.Ocean ? 1 : 2;
      frontier.push(i);
    }
  }
  const REACH = Math.max(4, Math.round(size / 64));
  for (let d = 1; d <= REACH && frontier.length; d++) {
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % size;
      const y = (i - x) / size;
      for (let k = 0; k < 4; k++) {
        const xx = x + DX[k];
        const yy = y + DY[k];
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        const j = yy * size + xx;
        if (dist[j] <= d) {
          if (dist[j] === d && src[i] > src[j]) src[j] = src[i];
          continue;
        }
        dist[j] = d;
        src[j] = src[i];
        next.push(j);
      }
    }
    frontier = next;
  }
  for (let i = 0; i < n; i++) {
    if (water[i] !== Water.Land) {
      waterProx[i] = 255;
    } else if (dist[i] <= REACH) {
      const f = 1 - (dist[i] - 1) / REACH;
      waterProx[i] = Math.round((src[i] === 2 ? 215 : 95) * f * f);
    }
  }

  let landCount = 0;
  for (let i = 0; i < n; i++) if (water[i] === Water.Land || water[i] === Water.River) landCount++;
  const land = new Uint32Array(landCount);
  for (let i = 0, k = 0; i < n; i++) if (water[i] === Water.Land || water[i] === Water.River) land[k++] = i;

  const shallows: number[] = [];
  for (let i = 0; i < n; i++) if (water[i] === Water.Ocean && height[i] > SEA_LEVEL - SHALLOW_DEPTH) shallows.push(i);

  // --- Walking distance to fresh water (thirsty animals follow it downhill) --
  const waterDist = new Uint8Array(n).fill(255);
  let wf: number[] = [];
  for (let i = 0; i < n; i++) {
    if (water[i] === Water.River) {
      waterDist[i] = 0;
      wf.push(i);
    } else if (water[i] === Water.Land) {
      const x = i % size;
      const y = (i - x) / size;
      for (let k = 0; k < 4; k++) {
        const xx = x + DX[k];
        const yy = y + DY[k];
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        if (water[yy * size + xx] === Water.Lake) {
          waterDist[i] = 1;
          wf.push(i);
          break;
        }
      }
    }
  }
  for (let d = 1; d < 254 && wf.length; d++) {
    const next: number[] = [];
    for (const i of wf) {
      const x = i % size;
      const y = (i - x) / size;
      for (let k = 0; k < 4; k++) {
        const xx = x + DX[k];
        const yy = y + DY[k];
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        const j = yy * size + xx;
        if (water[j] !== Water.Land || waterDist[j] <= waterDist[i] + 1) continue;
        waterDist[j] = waterDist[i] + 1;
        next.push(j);
      }
    }
    wf = next;
  }

  return {
    seed,
    size,
    height,
    waterLevel,
    water,
    river,
    slope,
    rainBase,
    baseTemp,
    waterProx,
    land,
    waterDist,
    volcano: { x: Math.round(vx * size), y: Math.round(vy * size), r: Math.round(VOLCANO_R * size) },
    volcanic,
    shallow: Uint32Array.from(shallows),
    revision: geo?.revision ?? 0,
  };
}

/** x^1.375 on [0,1] using only sqrt and multiplication (bit-identical across JS engines). */
function pow01(x: number): number {
  const q = Math.sqrt(Math.sqrt(x));
  return x * q * Math.sqrt(q);
}
