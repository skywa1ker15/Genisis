/**
 * Core primitives shared by every engine module: time constants, a
 * serialisable PRNG and arithmetic-only noise.
 *
 * World generation deliberately uses only integer hashing and + - * /, so the
 * same seed produces a bit-identical planet in Node (the cloud runner) and in
 * the browser (the viewer), without shipping the terrain over the network.
 */

export const TICKS_PER_DAY = 144; // one tick = 10 simulated minutes
export const DAYS_PER_YEAR = 100;
export const TICKS_PER_YEAR = TICKS_PER_DAY * DAYS_PER_YEAR; // 14 400
/** The original world clock: 600 ticks per real hour, one world year per real day. The GitHub runner now sets its own pace (see `Clock` there). */
export const TICKS_PER_REAL_HOUR = 600;
export const MS_PER_TICK = 3_600_000 / TICKS_PER_REAL_HOUR; // 6 000 ms
/** Climate (moisture, storms, fire) updates once per simulated hour. */
export const ENV_STEP_TICKS = 6;

export const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'] as const;

export interface WorldDate {
  year: number; // 1-based
  day: number; // 1..100
  season: (typeof SEASONS)[number];
  seasonIndex: number;
  hour: number;
  minute: number;
  yearPhase: number; // 0..1
  dayPhase: number; // 0..1
}

export function worldDate(tick: number): WorldDate {
  const tickOfYear = tick % TICKS_PER_YEAR;
  const dayIdx = Math.floor(tickOfYear / TICKS_PER_DAY);
  const tickOfDay = tick % TICKS_PER_DAY;
  const seasonIndex = Math.min(3, Math.floor((dayIdx / DAYS_PER_YEAR) * 4));
  return {
    year: Math.floor(tick / TICKS_PER_YEAR) + 1,
    day: dayIdx + 1,
    season: SEASONS[seasonIndex],
    seasonIndex,
    hour: Math.floor(tickOfDay / 6),
    minute: (tickOfDay % 6) * 10,
    yearPhase: tickOfYear / TICKS_PER_YEAR,
    dayPhase: tickOfDay / TICKS_PER_DAY,
  };
}

export function formatWorldDate(tick: number): string {
  const d = worldDate(tick);
  const hh = String(d.hour).padStart(2, '0');
  const mm = String(d.minute).padStart(2, '0');
  return `Year ${d.year}, Day ${d.day} (${d.season}) ${hh}:${mm}`;
}

/** sfc32 — small, fast, good quality, and its whole state is four integers. */
export class Rng {
  a: number;
  b: number;
  c: number;
  d: number;
  constructor(state: readonly number[]) {
    this.a = state[0] >>> 0;
    this.b = state[1] >>> 0;
    this.c = state[2] >>> 0;
    this.d = state[3] >>> 0;
  }
  static fromSeed(seed: number): Rng {
    const r = new Rng([seed ^ 0x9e3779b9, Math.imul(seed, 0x85ebca6b) ^ 0x243f6a88, seed + 0xb7e15162, 1]);
    for (let i = 0; i < 20; i++) r.next();
    return r;
  }
  /** Uniform float in [0, 1). */
  next(): number {
    const t = (((this.a + this.b) | 0) + this.d) | 0;
    this.d = (this.d + 1) | 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) | 0;
    this.c = (this.c << 21) | (this.c >>> 11);
    this.c = (this.c + t) | 0;
    return (t >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  range(lo: number, hi: number): number {
    return lo + this.next() * (hi - lo);
  }
  state(): number[] {
    return [this.a >>> 0, this.b >>> 0, this.c >>> 0, this.d >>> 0];
  }
}

export function hash2(seed: number, x: number, y: number): number {
  let h = seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Smoothly interpolated lattice noise in [0, 1). */
export function valueNoise(seed: number, x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smooth(x - x0);
  const fy = smooth(y - y0);
  const a = hash2(seed, x0, y0);
  const b = hash2(seed, x0 + 1, y0);
  const c = hash2(seed, x0, y0 + 1);
  const d = hash2(seed, x0 + 1, y0 + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** Fractal noise in [0, 1). */
export function fbm(seed: number, x: number, y: number, octaves: number): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(seed + o * 1013, x * freq, y * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
