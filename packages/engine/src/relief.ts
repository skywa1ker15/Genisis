/**
 * How risen land is laid over the founding terrain. Each landform lifts a coarse grid of
 * nodes; the grid is read back smoothly, with its outline broken up by noise, and pushes the sea
 * floor up. Nodes hold whole numbers, so a finished landform can be added to the stored
 * relief for good without the ground moving by a hair.
 *
 * Like the rest of terrain generation this uses only + - * / and square roots, so the
 * runner and every browser build the same island.
 */
import { clamp, fbm, hash2, smoothstep } from './core.ts';
import type { Geology, Landform } from './geology.ts';

/** Intervals per side of the relief grid on the map an island first grows on. When the map widens the spacing stays and the grid gains nodes. */
const SPAN = 128;
export interface ReliefGrid {
  /** Cells between nodes, intervals per side and nodes per side. */
  step: number;
  span: number;
  nodes: number;
}
export function reliefGrid(size: number, geo: Geology): ReliefGrid {
  const step = geo.step ?? size / SPAN;
  const span = Math.round(size / step);
  return { step, span, nodes: span + 1 };
}
/** Whole units per unit of height. */
const UNIT = 10_000;
/** How far a landform's noisy outline can reach past its nominal radius. */
const SPILL = 1.4;
/** Widest shift (share of the founding map) the noise gives the outline when the grid is read. */
const WARP = 0.13;

/** Visit each grid node a landform can touch with the units it lifts there at `grown`. */
export function eachNode(seed: number, { step, span: SPAN, nodes: RELIEF_NODES }: ReliefGrid, f: Landform, grown: number, visit: (node: number, units: number) => void): void {
  const reach = f.r * SPILL;
  const x0 = Math.max(0, Math.ceil((f.x - reach) / step));
  const x1 = Math.min(SPAN, Math.floor((f.x + reach) / step));
  const y0 = Math.max(0, Math.ceil((f.y - reach) / step));
  const y1 = Math.min(SPAN, Math.floor((f.y + reach) / step));
  // Each landform has its own direction and stretch, so no two are the same shape.
  let ax = hash2(seed + 307, f.id, 1) * 2 - 1;
  let ay = hash2(seed + 307, f.id, 2) * 2 - 1;
  const len = Math.sqrt(ax * ax + ay * ay);
  if (len < 0.05) ax = 1, ay = 0;
  else ax /= len, ay /= len;
  const squash = 1 + (f.kind === 'uplift' ? 0.9 : 0.4) * hash2(seed + 307, f.id, 3);
  const own = seed + 311 + f.id * 17;
  for (let gy = y0; gy <= y1; gy++) {
    for (let gx = x0; gx <= x1; gx++) {
      const dx = (gx * step - f.x) / f.r;
      const dy = (gy * step - f.y) / f.r;
      const wx = dx + (fbm(own, dx * 1.9 + 9, dy * 1.9 + 9, 2) - 0.5) * 0.8;
      const wy = dy + (fbm(own + 5, dx * 1.9 + 9, dy * 1.9 + 9, 2) - 0.5) * 0.8;
      const along = wx * ax + wy * ay;
      const across = (wy * ax - wx * ay) * squash;
      const d2 = along * along + across * across;
      if (d2 >= 1) continue;
      const p = (1 - d2) * (1 - d2);
      // Islets stand up as a small hill with a low skirt; everything else is broad and flat.
      const units = Math.round(f.amp * grown * (f.kind === 'islet' ? p * (0.6 + 0.4 * p) : p) * UNIT);
      if (units !== 0) visit(gy * RELIEF_NODES + gx, units);
    }
  }
}

/** Total lift at every node: the settled relief plus every landform still on the list. */
export function reliefNodes(seed: number, size: number, geo: Geology, fullyGrown = false): Int32Array {
  const grid = reliefGrid(size, geo);
  const out = new Int32Array(grid.nodes * grid.nodes);
  if (geo.relief.length) out.set(geo.relief);
  for (const f of geo.forms) eachNode(seed, grid, f, fullyGrown ? 1 : f.grown, (n, u) => (out[n] += u));
  return out;
}

/** Wear the relief down around a point. Only risen land can be worn away: the founding island stays. */
export function wearNodes(relief: number[], total: Int32Array, { step, span: SPAN, nodes: RELIEF_NODES }: ReliefGrid, x: number, y: number, r: number, depth: number): void {
  for (let gy = Math.max(0, Math.ceil((y - r) / step)); gy <= Math.min(SPAN, Math.floor((y + r) / step)); gy++) {
    for (let gx = Math.max(0, Math.ceil((x - r) / step)); gx <= Math.min(SPAN, Math.floor((x + r) / step)); gx++) {
      const dx = (gx * step - x) / r;
      const dy = (gy * step - y) / r;
      const d2 = dx * dx + dy * dy;
      if (d2 >= 1) continue;
      const n = gy * RELIEF_NODES + gx;
      const cut = Math.min(Math.max(0, total[n]), Math.round(depth * (1 - d2) * UNIT));
      relief[n] -= cut;
      total[n] -= cut;
    }
  }
}

export interface Founding {
  height: Float32Array;
  /** Share of land around each cell of a coarse grid: 1 deep inside the founding island. */
  inland: Float32Array;
}

const INLAND = 48;

/** How deep inside the founding island each part of its map lies, on a coarse grid. */
export function inlandGrid(height: Float32Array, size: number, sea: number): Float32Array {
  const share = new Float32Array(INLAND * INLAND);
  const step = size / INLAND;
  for (let gy = 0; gy < INLAND; gy++) {
    for (let gx = 0; gx < INLAND; gx++) {
      let land = 0;
      for (let k = 0; k < 16; k++) {
        const x = Math.floor((gx + ((k & 3) + 0.5) / 4) * step);
        const y = Math.floor((gy + ((k >> 2) + 0.5) / 4) * step);
        if (height[y * size + x] > sea) land++;
      }
      share[gy * INLAND + gx] = land / 16;
    }
  }
  const out = new Float32Array(INLAND * INLAND);
  for (let gy = 0; gy < INLAND; gy++) {
    for (let gx = 0; gx < INLAND; gx++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = gx + dx;
          const y = gy + dy;
          if (x >= 0 && y >= 0 && x < INLAND && y < INLAND) sum += share[y * INLAND + x];
        }
      }
      out[gy * INLAND + gx] = sum / 9;
    }
  }
  return out;
}

/** Reads the height of any cell of the grown map. */
export class ReliefMap {
  readonly grid: ReliefGrid;
  private readonly active: Uint8Array;

  constructor(
    readonly seed: number,
    readonly size: number,
    readonly sea: number,
    readonly geo: Geology,
    readonly founding: Founding,
    readonly nodes: Int32Array,
  ) {
    this.grid = reliefGrid(size, geo);
    this.active = new Uint8Array(this.grid.span * this.grid.span);
    this.refresh();
  }

  /** Mark the grid squares where a lift could show, so the open sea costs nothing. */
  refresh(): void {
    const { step, span: SPAN, nodes: RELIEF_NODES } = this.grid;
    const reach = 2 + Math.ceil((WARP * this.geo.base.size) / 2 / step);
    this.active.fill(0);
    for (let gy = 0; gy <= SPAN; gy++) {
      for (let gx = 0; gx <= SPAN; gx++) {
        if (this.nodes[gy * RELIEF_NODES + gx] <= 0) continue;
        const y1 = Math.min(SPAN - 1, gy + reach);
        const x1 = Math.min(SPAN - 1, gx + reach);
        for (let y = Math.max(0, gy - reach); y <= y1; y++) this.active.fill(1, y * SPAN + Math.max(0, gx - reach), y * SPAN + x1 + 1);
      }
    }
  }

  /** Cells from the deep water that rings the map. Sea lately added around it is deep too, until it has silted up. */
  private offshore(x: number, y: number): number {
    return Math.min(x, y, this.size - 1 - x, this.size - 1 - y) - (this.geo.deep ?? 0);
  }

  /** Founding terrain, with a natural sea floor under and around it. */
  before(x: number, y: number): number {
    const { base } = this.geo;
    const s = base.size;
    const bx = x - base.ox;
    const by = y - base.oy;
    const h = bx >= 0 && by >= 0 && bx < s && by < s ? this.founding.height[by * s + bx] : 0;
    if (h > this.sea - 0.07) return h;
    // Banks and basins: where the floor is shallow, rising ground breaks the surface first.
    const floor = this.sea - 0.25 + 0.18 * smoothstep(0.3, 0.72, fbm(this.seed + 401, (bx / s) * 5, (by / s) * 5, 5));
    // Falling away toward the open ocean, along no straight line.
    const edge = this.offshore(x, y) / s + (fbm(this.seed + 449, (bx / s) * 4, (by / s) * 4, 2) - 0.5) * 0.22;
    const f = floor * (0.3 + 0.7 * smoothstep(-0.02, 0.17, edge));
    return h > f ? h : f;
  }

  /** Lift at a cell, in height units. */
  private lift(x: number, y: number, nx: number, ny: number): number {
    const { seed, nodes } = this;
    const { step, span: SPAN, nodes: RELIEF_NODES } = this.grid;
    const { base } = this.geo;
    const s = base.size;
    const gx = x / step;
    const gy = y / step;
    if (!this.active[Math.min(SPAN - 1, gy | 0) * SPAN + Math.min(SPAN - 1, gx | 0)]) return 0;
    const u = clamp(gx + ((fbm(seed + 421, nx * 7, ny * 7, 4) - 0.5) * WARP * s) / step, 0, SPAN);
    const v = clamp(gy + ((fbm(seed + 431, nx * 7, ny * 7, 4) - 0.5) * WARP * s) / step, 0, SPAN);
    const iu = Math.min(SPAN - 1, u | 0);
    const iv = Math.min(SPAN - 1, v | 0);
    const fu = u - iu;
    const fv = v - iv;
    // Cubic B-spline over the 4×4 surrounding nodes: smooth ground, no trace of the grid.
    const a = 1 - fu;
    const w0 = (a * a * a) / 6;
    const w1 = (3 * fu * fu * fu - 6 * fu * fu + 4) / 6;
    const w3 = (fu * fu * fu) / 6;
    const w2 = 1 - w0 - w1 - w3;
    const b = 1 - fv;
    const v0 = (b * b * b) / 6;
    const v1 = (3 * fv * fv * fv - 6 * fv * fv + 4) / 6;
    const v3 = (fv * fv * fv) / 6;
    const v2 = 1 - v0 - v1 - v3;
    let sum = 0;
    for (let k = -1; k <= 2; k++) {
      const row = clamp(iv + k, 0, SPAN) * RELIEF_NODES;
      const wv = k < 0 ? v0 : k === 0 ? v1 : k === 1 ? v2 : v3;
      sum += wv * (w0 * nodes[row + (iu > 0 ? iu - 1 : 0)] + w1 * nodes[row + iu] + w2 * nodes[row + iu + 1] + w3 * nodes[row + (iu + 2 > SPAN ? SPAN : iu + 2)]);
    }
    if (sum <= 0) return 0;
    // Nothing rises at the border of the map, and little deep inside the founding island.
    const edge = this.offshore(x, y) / s;
    let keep = smoothstep(0.02, 0.1, edge + (fbm(seed + 443, nx * 4, ny * 4, 2) - 0.5) * 0.2) * smoothstep(0.015, 0.05, edge);
    if (keep <= 0) return 0;
    const ix = Math.floor(nx * INLAND);
    const iy = Math.floor(ny * INLAND);
    if (ix >= 0 && iy >= 0 && ix < INLAND && iy < INLAND) {
      const tx = clamp(nx * INLAND - 0.5, 0, INLAND - 1);
      const ty = clamp(ny * INLAND - 0.5, 0, INLAND - 1);
      const x0 = tx | 0;
      const y0 = ty | 0;
      const x1 = Math.min(INLAND - 1, x0 + 1);
      const y1 = Math.min(INLAND - 1, y0 + 1);
      const g = this.founding.inland;
      const top = g[y0 * INLAND + x0] + (g[y0 * INLAND + x1] - g[y0 * INLAND + x0]) * (tx - x0);
      const bot = g[y1 * INLAND + x0] + (g[y1 * INLAND + x1] - g[y1 * INLAND + x0]) * (tx - x0);
      keep *= 1 - 0.95 * smoothstep(0.45, 0.95, top + (bot - top) * (ty - y0));
    }
    return (sum / UNIT) * keep;
  }

  /** Height of a cell with everything that has risen since. */
  at(x: number, y: number, before = this.before(x, y)): number {
    const s = this.geo.base.size;
    const nx = (x - this.geo.base.ox) / s;
    const ny = (y - this.geo.base.oy) / s;
    const up = this.lift(x, y, nx, ny);
    if (up <= 0) return before;
    const e = before - this.sea;
    // Shallow water comes up first; rough ground breaks the shore into spits, coves and skerries.
    const rough = (fbm(this.seed + 409, nx * 26, ny * 26, 4) - 0.5) * (up < 0.16 ? up : 0.16) * 0.8;
    const c = (e < 0 ? e : 0) + up + rough;
    let raised = c;
    if (c > 0) {
      // Above the sea the rise levels off into low, rolling country; only strong lifts build hills.
      const roll = 0.02 + 0.13 * smoothstep(0.42, 0.8, fbm(this.seed + 419, nx * 8, ny * 8, 3));
      const hill = c > 0.32 ? c - 0.32 : 0;
      raised = (roll * c) / (c + 3 * roll) + (0.16 * hill) / (hill + 0.4);
    }
    // Blend into ground that already stands higher.
    const k = up < 0.08 ? up * 0.25 : 0.02;
    const top = e > raised ? e : raised;
    const gap = k - (e > raised ? e - raised : raised - e);
    return this.sea + top + (gap > 0 ? (gap * gap) / (4 * k) : 0);
  }
}
