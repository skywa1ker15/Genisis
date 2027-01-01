/**
 * What grows and lies where: the rules that follow from the world itself (vegetation, moisture, climate,
 * slope, the volcano, the date) and from hashes of the seed, so every visitor sees the same trees and a
 * grazed or burnt slope looks it. Only numbers come out of here; flora.ts draws them, and the far trees
 * are worked out off the page's own thread (see scene.worker.ts).
 */
import * as THREE from 'three';
import { SEA_LEVEL, Water, biomeAt, climateOffset, hash2, seasonalOffset, spellTemp, thermalSpells, valueNoise, worldDate, type World } from '@genesis/engine';
import { FarShape, Kind, model } from './flora-models.ts';

export type FloraQuality = 'low' | 'medium' | 'high';

export interface Budget {
  /** Trees drawn as silhouettes across the whole map, and how finely that map is split for culling. */
  far: number;
  farTiles: number;
  /** Distances from the camera, in cells, at which detail drops. */
  near: number;
  mid: number;
  /** Share of plants and stones drawn near the camera. */
  density: number;
  /** Ground cover: how far it reaches and how many tufts per cell. */
  turf: number;
  tufts: number;
  sheet: number;
  /** Milliseconds per frame that may go on preparing new ground. */
  work: number;
}

export const BUDGET: Record<FloraQuality, Budget> = {
  low: { far: 2300, farTiles: 2, near: 18, mid: 90, density: 0.6, turf: 34, tufts: 1, sheet: 128, work: 3 },
  medium: { far: 9000, farTiles: 3, near: 52, mid: 170, density: 1, turf: 85, tufts: 2, sheet: 256, work: 4 },
  high: { far: 30000, farTiles: 4, near: 78, mid: 235, density: 1, turf: 125, tufts: 3, sheet: 256, work: 6 },
};

const c = (hex: number) => new THREE.Color(hex);
const TINT = {
  oak: c(0x6f9a3f),
  beech: c(0x5f9440),
  birch: c(0x93b04c),
  spruce: c(0x55805e),
  fir: c(0x638f56),
  giant: c(0x5f9648),
  jungle: c(0x4d8a40),
  palm: c(0x7fae4a),
  acacia: c(0x94a851),
  mangrove: c(0x5b8a4a),
  withered: c(0x9c8450),
  bare: c(0x7d6a58),
  snag: c(0x9a9084),
  char: c(0x2a2523),
  blossom: c(0xf3b9cf),
  shrub: c(0x6d9145),
  thorn: c(0xb5ad70),
  reed: c(0xa3a55a),
  heather: c(0xa06a94),
  heath: c(0x7d7a4c),
  cactus: c(0x5f8f5a),
  succulent: c(0x8fae8a),
  cushion: c(0x6f9a4a),
  fern: c(0x5c9a3c),
  kelp: c(0x8a8a35),
  seagrass: c(0x5fa052),
  rock: c(0x9a948c),
  sandstone: c(0xc98a5c),
  basalt: c(0x4a484c),
  ice: c(0xbfe0f0),
  scrub: c(0x9c9a62),
  grass: c(0x7da44a),
  lush: c(0x4f8a3a),
  savanna: c(0xc2b25a),
  alpine: c(0x93b35a),
  straw: c(0xcdb672),
  jungleFloor: c(0x3d7a38),
  taigaFloor: c(0x55744a),
  autumnGrass: c(0xb5762c),
};
const AUTUMN = [0x9fa550, 0xd0b84c, 0xdcaa40, 0xd48c3a, 0xc26c34, 0xa64a34].map(c);
const CORAL = [0xf0857a, 0xf2b46a, 0xc77fd0, 0x8fd0b8, 0xe86fa0, 0xe8d58a].map(c);

/** Cells per side of a chunk of trees, and of a patch of ground cover, in blocks and cells. */
export const CHUNK_BLOCKS = 10;
export const PATCH = 10;

/** One plant or stone, filled in by the placement rules. */
export interface Spot {
  kind: Kind;
  x: number;
  y: number;
  sx: number;
  sy: number;
  rot: number;
  /** How far it leans with the ground, 0..1, and how deep it is set in. */
  tilt: number;
  sink: number;
  color: THREE.Color;
  snow: number;
  rank: number;
}

/** Instance data for one chunk, by kind. */
export interface Bundle {
  kinds: { kind: number; n: number; m: Float32Array; c: Float32Array; f: Float32Array }[];
  x: number;
  y: number;
  z: number;
  r: number;
}

/** One shape of silhouette in one part of the map, with a sphere around the lot. */
export interface FarGroup {
  shape: FarShape;
  n: number;
  m: Float32Array<ArrayBuffer>;
  c: Float32Array<ArrayBuffer>;
  f: Float32Array<ArrayBuffer>;
  x: number;
  y: number;
  z: number;
  r: number;
}
export interface FarPlan {
  trees: number;
  groups: FarGroup[];
}

export class Planter {
  /** Cells to a side of the grid trees stand on, and the size of things against the founding island's. */
  readonly block: number;
  readonly unit: number;
  readonly autumn: number;
  readonly winter: number;
  readonly spring: number;
  private readonly seasonT: number;
  private readonly spells: ReturnType<typeof thermalSpells>;

  /** `heights` gives the drawn height of every cell, so that everything meets the ground as it is drawn. */
  constructor(private readonly world: World, private readonly heights: Float32Array, private readonly density: number, private readonly tufts: number) {
    // Plants keep their size when the map grows around the founding island.
    const base = world.geo?.base.size ?? world.size;
    this.block = Math.max(1, Math.round(base / 256));
    this.unit = this.block / 3;
    const ph = worldDate(world.tick).yearPhase;
    const ease = (a: number, b: number) => THREE.MathUtils.smoothstep(ph, a, b);
    this.seasonT = seasonalOffset(ph) + climateOffset(world);
    this.spells = thermalSpells(world);
    this.autumn = ease(0.48, 0.58) * (1 - ease(0.78, 0.9));
    this.winter = Math.max(ease(0.66, 0.84), 1 - ease(0.02, 0.1));
    this.spring = ease(0.0, 0.06) * (1 - ease(0.2, 0.3));
  }

  // ------------------------------------------------------------ placement ---
  /** Height of the drawn ground at a point: the same triangles the terrain mesh has. */
  private surface(x: number, y: number): number {
    const H = this.heights;
    const s = 1;
    const size = this.world.size;
    const last = Math.floor((size - 1) / s) * s;
    const x0 = Math.max(0, Math.min(last - s, Math.floor(x / s) * s));
    const y0 = Math.max(0, Math.min(last - s, Math.floor(y / s) * s));
    const fx = Math.max(0, Math.min(1, (x - x0) / s));
    const fy = Math.max(0, Math.min(1, (y - y0) / s));
    const b = H[y0 * size + x0 + s];
    const d = H[(y0 + s) * size + x0];
    if (fx + fy < 1) {
      const a = H[y0 * size + x0];
      return a + fx * (b - a) + fy * (d - a);
    }
    const e = H[(y0 + s) * size + x0 + s];
    return e + (1 - fx) * (d - e) + (1 - fy) * (b - e);
  }

  private cellAt(x: number, y: number): number {
    const size = this.world.size;
    return Math.min(size - 1, Math.max(0, Math.round(y))) * size + Math.min(size - 1, Math.max(0, Math.round(x)));
  }

  /** Put the candidate of a block somewhere inside it. Returns its cell. */
  private jitter(o: Spot, bx: number, by: number, salt: number): number {
    const seed = this.world.seed ^ salt;
    o.x = (bx + 0.12 + hash2(seed, bx, by) * 0.76) * this.block;
    o.y = (by + 0.12 + hash2(seed ^ 0x3d1, bx, by) * 0.76) * this.block;
    o.rot = hash2(seed ^ 0x7e5, bx, by) * Math.PI * 2;
    o.rank = hash2(seed ^ 0x1c9, bx, by);
    o.tilt = 0;
    o.sink = 0.05;
    o.snow = 0;
    return this.cellAt(o.x, o.y);
  }

  private snowAt(i: number): number {
    const { size, stat } = this.world;
    const now = stat.baseTemp[i] + this.seasonT + (this.spells.length ? spellTemp(this.spells, i % size, Math.floor(i / size)) : 0);
    return now < 0.5 ? Math.min(1, (0.5 - now) / 5) : 0;
  }

  /** The tree of a block, if one stands there. */
  private tree(bx: number, by: number, o: Spot): boolean {
    const w = this.world;
    const s = w.stat;
    const i = this.jitter(o, bx, by, 0x51ed);
    if (s.water[i] !== Water.Land) return false;
    const v = w.vegetation[i];
    const roll = hash2(w.seed ^ 0xa17, bx, by);
    const t = s.baseTemp[i];
    const m = w.moisture[i];
    const h = s.height[i];
    const r = hash2(w.seed ^ 0x6b3, bx, by);
    const size = this.unit * (0.78 + 0.4 * r) * (0.82 + Math.min(1, v / 210) * 0.3);
    o.sx = o.sy = size;
    o.snow = this.snowAt(i);

    if (v < 60) {
      // Where a forest could stand but does not: burnt or parched snags.
      if (w.burnFlag[i] || (s.rainBase[i] > 0.3 && t > 6 && s.slope[i] < 0.55 && s.volcanic[i] < 150 && h > SEA_LEVEL + 0.006 && this.besideForest(o.x, o.y))) {
        const burning = w.burnFlag[i] === 1;
        if (roll > (burning ? 0.7 : 0.05)) return false;
        o.kind = Kind.Snag;
        o.color.copy(burning || this.nearFire(i) ? TINT.char : TINT.snag).multiplyScalar(0.8 + r * 0.4);
        return true;
      }
      // Coconut palms hold on along warm beaches.
      if (t > 21 && h < SEA_LEVEL + 0.012 && v > 8 && roll < 0.1) {
        o.kind = Kind.Palm;
        o.color.copy(TINT.palm).multiplyScalar(0.85 + r * 0.3);
        return true;
      }
      return false;
    }
    const steep = s.slope[i] > 0.6 ? Math.max(0, 1 - (s.slope[i] - 0.6) * 2.4) : 1;
    const stand = valueNoise(w.seed ^ 0x57a, bx / 9, by / 9);
    const b = biomeAt(w, i);
    if (w.burnFlag[i]) {
      if (roll > 0.8) return false;
      o.kind = Kind.Snag;
      o.color.copy(TINT.char);
      return true;
    }
    if (b === 15) {
      if (roll > 0.35 + v / 300) return false;
      o.kind = r < 0.12 ? Kind.Palm : Kind.Mangrove;
      o.color.copy(o.kind === Kind.Palm ? TINT.palm : TINT.mangrove).multiplyScalar(0.8 + r * 0.4);
      return true;
    }
    // Open country carries scattered trees, more where growth is thicker; forest closes over from 120.
    const p = b === 14 ? 0.05 + (v - 60) * 0.0022 : v < 120 ? (b === 10 || b === 20 ? 0.03 : 0.02) + Math.max(0, v - 75) * 0.0045 * stand * 2 : 0.6 + Math.min(1, (v - 120) / 70) * 0.36;
    if (roll > p * steep) return false;
    // Trees that lost their neighbours to drought stand dead among the living.
    if (m < 28 && v < 150 && r < 0.12) {
      o.kind = Kind.Snag;
      o.color.copy(TINT.snag).multiplyScalar(0.8 + r);
      return true;
    }
    const k = hash2(w.seed ^ 0x4d9, bx, by);
    const vary = 0.8 + 0.4 * hash2(w.seed ^ 0x2f5, bx, by);
    if (t > 21 && h < SEA_LEVEL + 0.02) {
      o.kind = Kind.Palm;
      o.color.copy(TINT.palm);
    } else if (t > 19 && m > 140 && v >= 120) {
      o.kind = k < 0.13 ? Kind.Giant : k < 0.2 ? Kind.Palm : Kind.Jungle;
      o.color.copy(o.kind === Kind.Giant ? TINT.giant : o.kind === Kind.Palm ? TINT.palm : TINT.jungle);
      if (o.kind === Kind.Jungle && stand > 0.6) o.color.lerp(TINT.palm, 0.35);
    } else if (t > 19) {
      // Dry warm country: acacias in the open, mixed woodland where it is denser.
      o.kind = v < 135 || k < 0.35 ? Kind.Acacia : m > 95 ? Kind.Jungle : Kind.Oak;
      o.color.copy(o.kind === Kind.Acacia ? TINT.acacia : o.kind === Kind.Oak ? TINT.oak : TINT.jungle);
    } else if (t < 5 || (t < 11 && k < ((11 - t) / 6) * (0.35 + stand))) {
      o.kind = stand + k * 0.4 > 0.72 ? Kind.Fir : Kind.Spruce;
      o.color.copy(o.kind === Kind.Fir ? TINT.fir : TINT.spruce);
      // Trees shrink and bend towards the tree line.
      if (h > 0.68) o.sx = o.sy = size * Math.max(0.5, 1 - (h - 0.68) * 3.2);
    } else {
      o.kind = stand > 0.62 && k < 0.75 ? Kind.Birch : k < 0.55 ? Kind.Oak : k < 0.9 ? Kind.Beech : Kind.Birch;
      o.color.copy(o.kind === Kind.Birch ? TINT.birch : o.kind === Kind.Oak ? TINT.oak : TINT.beech);
      // Leaves turn tree by tree, stands together, and the coldest slopes lose them first.
      const cold = 1.5 - (t + this.seasonT);
      if (this.winter > 0 && hash2(w.seed ^ 0x8d1, bx, by) < this.winter * (0.72 + cold * 0.12)) {
        o.kind = Kind.Bare;
        o.color.copy(TINT.bare).multiplyScalar(0.8 + r * 0.5);
        o.sx = o.sy = size * 1.1;
        return true;
      }
      const turn = this.autumn * (t < 5 || t > 19 ? 0 : 1) * Math.min(1, 0.45 + 1.1 * hash2(w.seed ^ 0x1e3, bx, by));
      if (turn > 0) {
        const pick = Math.max(0, Math.min(5, Math.floor(stand * 4.6 + k * 2.6 - 0.9)));
        o.color.lerp(AUTUMN[pick], turn * 0.9);
      }
      // What hangs on through the winter is dull and dry.
      if (this.winter > 0) o.color.lerp(TINT.withered, 0.65 * this.winter);
      if (this.spring > 0 && k > 0.62 && k < 0.62 + 0.3 * stand) o.color.lerp(TINT.blossom, 0.85 * this.spring);
    }
    if (o.kind === Kind.Birch) o.sx *= 0.95;
    o.sy *= 0.88 + 0.26 * hash2(w.seed ^ 0x31b, bx, by);
    o.color.multiplyScalar(vary);
    return true;
  }

  /** Bare ground next to standing forest was forest itself; land newly risen from the sea never was. */
  private besideForest(x: number, y: number): boolean {
    const v = this.world.vegetation;
    const d = 6 * this.unit;
    return v[this.cellAt(x + d, y)] >= 110 || v[this.cellAt(x - d, y)] >= 110 || v[this.cellAt(x, y + d)] >= 110 || v[this.cellAt(x, y - d)] >= 110;
  }

  private nearFire(i: number): boolean {
    const w = this.world;
    const x = i % w.size;
    const y = (i - x) / w.size;
    for (const f of w.fires) if (Math.hypot(f.ox - x, f.oy - y) < 60) return true;
    return false;
  }

  /** Undergrowth and sea plants. */
  private small(bx: number, by: number, o: Spot, layer: number): boolean {
    const w = this.world;
    const s = w.stat;
    const salt = 0x9e10 + layer * 77;
    const i = this.jitter(o, bx, by, salt);
    const roll = hash2(w.seed ^ salt ^ 0x5a5, bx, by);
    const r = hash2(w.seed ^ salt ^ 0x1b1, bx, by);
    const v = w.vegetation[i];
    const t = s.baseTemp[i];
    const u = this.unit;
    o.sx = o.sy = u * (0.75 + r * 0.55);
    o.tilt = 0.6;
    const vary = 0.8 + r * 0.4;
    if (s.water[i] === Water.Ocean) return this.seabed(i, bx, by, o, roll, r, layer);
    if (s.water[i] !== Water.Land) return false;
    const m = w.moisture[i];
    o.snow = this.snowAt(i);
    const b = biomeAt(w, i);
    const set = (kind: Kind, col: THREE.Color, p: number): boolean => {
      if (roll >= p) return false;
      o.kind = kind;
      o.color.copy(col).multiplyScalar(vary);
      return true;
    };
    if (b === 3) {
      if (layer) return set(Kind.Shells, TINT.rock, 0.05);
      o.tilt = 1;
      return set(Kind.Drift, TINT.rock, 0.014);
    }
    // Reeds crowd fresh water and wet ground.
    if (v > 25 && s.slope[i] < 0.3 && (s.waterDist[i] <= 2 || (b === 10 && m > 170)) && t > -1) {
      o.sy *= 0.8 + v / 300;
      return set(Kind.Reed, this.autumn > 0.3 || this.winter > 0.3 ? TINT.straw : TINT.reed, s.waterDist[i] <= 2 ? 0.75 : 0.4);
    }
    if (b === 20) {
      if (r < 0.1) return set(Kind.Thorn, TINT.thorn, 0.4);
      // Heather flowers in late summer and autumn.
      const bloom = Math.max(this.autumn, 0.25);
      if (!set(Kind.Heather, TINT.heath, 0.8)) return false;
      o.color.lerp(TINT.heather, bloom * (0.5 + 0.5 * valueNoise(w.seed ^ 0x77e, bx / 4, by / 4)));
      return true;
    }
    if (b === 18 || b === 11) o.sx = o.sy = u * (0.4 + r * 0.55);
    if (b === 18 || b === 11) return set(Kind.Cushion, TINT.cushion, (b === 18 ? 0.4 : 0.05 + v / 400) * (o.snow > 0.7 ? 0.25 : 1));
    if (b === 4 || b === 19) {
      if (t < 12 || v < 1) return false;
      return r < 0.45 ? set(Kind.Cactus, TINT.cactus, 0.05 + v * 0.01) : set(Kind.Succulent, TINT.succulent, 0.07 + v * 0.012);
    }
    if (b === 5 || b === 14) return set(Kind.Thorn, TINT.thorn, v < 3 ? 0.01 : 0.05 + v * 0.0022);
    if (v >= 120) {
      if (m > 85 && t > 6) return set(Kind.Fern, TINT.fern, t > 19 ? 0.6 : 0.34);
      if (!set(Kind.Shrub, TINT.shrub, 0.12)) return false;
      if (this.autumn > 0 && t < 19) o.color.lerp(AUTUMN[Math.floor(r * 5)], this.autumn * 0.6);
      return true;
    }
    if (v >= 45) {
      if (!set(Kind.Shrub, TINT.shrub, 0.03 + (v - 45) * 0.0018)) return false;
      if (this.autumn > 0 && t < 19) o.color.lerp(AUTUMN[Math.floor(r * 5)], this.autumn * 0.6);
      return true;
    }
    return false;
  }

  /** Kelp forest over deeper shallows, sea grass inshore, coral heads on the reefs. */
  private seabed(i: number, bx: number, by: number, o: Spot, roll: number, r: number, layer: number): boolean {
    const w = this.world;
    const s = w.stat;
    const under = SEA_LEVEL - s.height[i];
    if (under < 0.004 || under > 0.09) return false;
    const deep = -this.surface(o.x, o.y); // in scene units
    if (deep < 0.35) return false;
    const v = w.vegetation[i];
    const vary = 0.8 + r * 0.4;
    if (biomeAt(w, i) === 17 && (layer === 1 || v < 40)) {
      if (roll > 0.5) return false;
      o.kind = r < 0.35 ? Kind.Brain : r < 0.68 ? Kind.Stag : Kind.Fan;
      const k = Math.min(1.1, deep / 1.7) * (0.7 + 0.5 * hash2(w.seed ^ 0xcc1, bx, by)) * this.unit;
      o.sx = Math.max(0.5 * this.unit, k);
      o.sy = k;
      o.color.copy(CORAL[Math.floor(valueNoise(w.seed ^ 0xcc2, bx / 2, by / 2) * 2.5 + r * 3.5)]).multiplyScalar(vary);
      return true;
    }
    if (v < 6 || roll > 0.15 + v / 200) return false;
    if (deep > 2.4 * this.unit && s.baseTemp[i] < 24) {
      o.kind = Kind.Kelp;
      // Well-grown kelp reaches the surface and spreads along it; the rest stops short.
      const full = v * (0.6 + 0.4 * r) > 60;
      o.sy = full ? deep + 0.12 : Math.min(deep * 0.92, 9 * this.unit) * (0.5 + 0.45 * r);
      if (full) o.sink = 0;
      o.sx = this.unit * (1 + r * 0.5);
      o.tilt = 0;
      o.color.copy(TINT.kelp).multiplyScalar(vary);
    } else {
      o.kind = Kind.SeaGrass;
      o.sx = this.unit * (1.1 + r * 0.7);
      o.sy = Math.min(deep * 0.8, o.sx * (0.7 + v / 200));
      o.color.copy(TINT.seagrass).multiplyScalar(vary);
    }
    return true;
  }

  /** Rock of a block: boulders, scree, basalt, sea stacks, ice. */
  private rock(bx: number, by: number, o: Spot): boolean {
    const w = this.world;
    const s = w.stat;
    const i = this.jitter(o, bx, by, 0x70c1);
    const roll = hash2(w.seed ^ 0x70c, bx, by);
    const r = hash2(w.seed ^ 0x3311, bx, by);
    const u = this.unit;
    o.tilt = 0.5;
    o.sink = 0.2;
    if (s.water[i] === Water.Ocean) {
      // Stacks stand just off steep coasts, where the sea has cut the cliff back.
      const under = SEA_LEVEL - s.height[i];
      if (roll > 0.03 || under < 0.006 || under > 0.05 || !this.cliffNear(o.x, o.y)) return false;
      o.kind = Kind.Stack;
      o.tilt = 0;
      o.sink = 0;
      o.sx = u * (0.55 + r * 0.75);
      o.sy = u * (0.45 + r * 0.6 + hash2(w.seed ^ 0x91, bx, by) * 0.4);
      this.stone(i, o, r);
      o.snow = this.snowAt(i);
      return true;
    }
    if (s.water[i] !== Water.Land || w.burnFlag[i]) return false;
    const slope = s.slope[i];
    const vol = s.volcanic[i];
    const t = s.baseTemp[i];
    o.snow = this.snowAt(i) * 0.9;
    this.stone(i, o, r);
    if (vol > 160 && roll < 0.085 && slope < 0.85) {
      o.kind = Kind.Basalt;
      o.tilt = 0.15;
      o.sx = o.sy = u * (0.6 + r * 0.75);
      o.sink = 0.3;
      return true;
    }
    if (t + this.seasonT < -5 && roll < 0.035) {
      o.kind = Kind.Ice;
      o.color.copy(TINT.ice);
      o.snow = 0.25;
      o.sx = o.sy = u * (0.7 + r * 1.1);
      return true;
    }
    const cover = 1 - Math.min(0.85, w.vegetation[i] / 200);
    if (slope > 0.5 && roll < 0.2 * cover) {
      o.kind = Kind.Scree;
      o.tilt = 1;
      o.sink = 0.05;
      o.sx = o.sy = u * (0.8 + r * 0.7);
      return true;
    }
    const p = (slope > 0.42 ? 0.16 : vol > 150 ? 0.08 : s.rainBase[i] < 0.2 ? 0.035 + slope * 0.2 : 0.016) * cover;
    if (roll < 0.2 * cover || roll > 0.2 * cover + p) return false;
    o.kind = hash2(w.seed ^ 0x99aa, bx, by) < 0.6 ? Kind.BoulderA : Kind.BoulderB;
    // Mostly small, now and then a big one.
    o.sx = u * (0.4 + 1.5 * r * r * r + 0.35 * r);
    o.sy = o.sx * (0.8 + 0.5 * hash2(w.seed ^ 0x12, bx, by));
    return true;
  }

  private stone(i: number, o: Spot, r: number): void {
    const s = this.world.stat;
    o.color.copy(s.volcanic[i] > 150 ? TINT.basalt : s.rainBase[i] < 0.2 && s.baseTemp[i] > 12 ? TINT.sandstone : TINT.rock).multiplyScalar(0.75 + r * 0.4);
  }

  private cliffNear(x: number, y: number): boolean {
    const w = this.world;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const i = this.cellAt(x + Math.cos(a) * 6 * this.unit, y + Math.sin(a) * 6 * this.unit);
      if (w.stat.water[i] === Water.Land && w.stat.height[i] > SEA_LEVEL + 0.03) return true;
    }
    return false;
  }

  tuftRank(x: number, y: number, k: number): number {
    return hash2(this.world.seed ^ (0x6a55 + k * 131) ^ 0x444, x, y);
  }

  /** Ground cover at one spot of a cell: turf, tall dry grass or flowers, as long as the plants there are. */
  private tuft(x: number, y: number, k: number, o: Spot): number {
    const w = this.world;
    const s = w.stat;
    const i = y * w.size + x;
    if (s.water[i] !== Water.Land || w.burnFlag[i]) return -1;
    const v = w.vegetation[i];
    if (v < 6) return -1;
    const seed = w.seed ^ (0x6a55 + k * 131);
    const roll = hash2(seed, x, y);
    const t = s.baseTemp[i];
    const now = t + this.seasonT;
    // Grazed-down ground keeps a few short tufts; snow buries most of the rest.
    const p = Math.min(1, 0.06 + v / 95) * (now < 0 ? Math.max(0.08, 1 + now / 4) : 1) * (s.slope[i] > 0.7 ? 0.4 : 1);
    if (roll > p) return -1;
    const m = w.moisture[i];
    const r = hash2(seed ^ 0x333, x, y);
    o.x = x + hash2(seed ^ 0x111, x, y) - 0.5;
    o.y = y + hash2(seed ^ 0x222, x, y) - 0.5;
    o.rot = r * 6.283;
    o.rank = this.tuftRank(x, y, k);
    const grown = Math.min(1, v / 110);
    o.sx = this.unit * (0.7 + r * 0.45) * (0.7 + grown * 0.4);
    o.sy = this.unit * (0.3 + grown * 0.85) * (0.75 + r * 0.5);
    o.snow = this.snowAt(i) * 0.8;
    // The ground's own colour, so tufts read as part of it (see the viewer's paintTerrain).
    const b = biomeAt(w, i);
    const col = o.color.copy(v < 50 ? TINT.scrub : TINT.grass);
    if (v > 76) col.lerp(TINT.lush, Math.min(1, (v - 76) / 44));
    if (v > 120) col.lerp(t < 5 ? TINT.taigaFloor : t > 19 && m > 140 ? TINT.jungleFloor : TINT.lush, 0.6);
    if (b === 14) col.lerp(TINT.savanna, 0.55);
    else if (b === 18) col.lerp(TINT.alpine, 0.6);
    else if (b === 20) col.lerp(TINT.heath, 0.5);
    const dry = Math.max(0, Math.min(1, (75 - m) / 55)) * (v < 130 ? 1 : 0.4);
    col.lerp(TINT.straw, dry * 0.45);
    if (this.autumn > 0 && t > 4 && t < 20) col.lerp(TINT.autumnGrass, 0.5 * this.autumn);
    if (this.winter > 0 && t < 21) col.lerp(TINT.straw, 0.4 * this.winter);
    col.multiplyScalar(1.45 + 0.6 * hash2(seed ^ 0x555, x, y));
    if (dry > 0.45 && v > 40 && v < 130 && r < 0.6) return 1;
    const bloom = Math.max(0, this.spring + (1 - this.autumn - this.winter - this.spring) * 0.55 + this.autumn * 0.06);
    const meadow = valueNoise(w.seed ^ 0xf10, x / 7, y / 7);
    if (v > 45 && v < 150 && t < 24 && meadow > 0.5 && hash2(seed ^ 0x666, x, y) < bloom * (meadow - 0.35) * 0.9) return 2;
    return 0;
  }

  // -------------------------------------------------------------- chunks ---
  private m4 = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private turn = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private nrm = new THREE.Vector3();

  private matrix(o: Spot, out: Float32Array, k: number, sx = o.sx, sy = o.sy): number {
    const half = this.world.size / 2;
    const y = this.surface(o.x, o.y);
    this.quat.setFromAxisAngle(this.up, o.rot);
    if (o.tilt > 0) {
      this.nrm.set(this.surface(o.x - 1, o.y) - this.surface(o.x + 1, o.y), 2, this.surface(o.x, o.y - 1) - this.surface(o.x, o.y + 1)).normalize();
      // Plants on a cliff still grow upwards: only gentle ground tips them right over.
      this.nrm.lerp(this.up, 1 - o.tilt * Math.min(1, this.nrm.y * this.nrm.y * 1.4)).normalize();
      this.quat.premultiply(this.turn.setFromUnitVectors(this.up, this.nrm));
    }
    this.at.set(o.x - half, y - o.sink * o.sx, o.y - half);
    this.scl.set(sx, sy, sx);
    this.m4.compose(this.at, this.quat, this.scl).toArray(out, k * 16);
    return y;
  }

  /** Collect spots into per-kind instance arrays, with a sphere around the lot. */
  private bundle(x0: number, y0: number, span: number, tall: number, fill: (emit: (kind: number, o: Spot) => void) => void): Bundle {
    const lists = new Map<number, { m: number[]; c: number[]; f: number[]; n: number }>();
    const tmp = new Float32Array(16);
    let lo = Infinity;
    let hi = -Infinity;
    fill((kind, o) => {
      let l = lists.get(kind);
      if (!l) lists.set(kind, (l = { m: [], c: [], f: [], n: 0 }));
      const y = this.matrix(o, tmp, 0);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
      for (let k = 0; k < 16; k++) l.m.push(tmp[k]);
      l.c.push(o.color.r, o.color.g, o.color.b);
      l.f.push(o.snow, o.rank, (o.rank * 7.31 + o.rot) % 1);
      l.n++;
    });
    if (lo > hi) lo = hi = 0;
    const half = this.world.size / 2;
    return {
      kinds: [...lists].map(([kind, l]) => ({ kind, n: l.n, m: new Float32Array(l.m), c: new Float32Array(l.c), f: new Float32Array(l.f) })),
      x: x0 + span / 2 - half,
      y: (lo + hi) / 2 + tall / 2,
      z: y0 + span / 2 - half,
      r: Math.hypot(span * 0.71, (hi - lo + tall) / 2),
    };
  }

  private spot: Spot = { kind: Kind.Oak, x: 0, y: 0, sx: 1, sy: 1, rot: 0, tilt: 0, sink: 0, color: new THREE.Color(), snow: 0, rank: 0 };

  makeChunk = (gx: number, gy: number): Bundle => {
    const o = this.spot;
    const span = CHUNK_BLOCKS * this.block;
    return this.bundle(gx * span, gy * span, span, 9 * this.unit, (emit) => {
      for (let by = gy * CHUNK_BLOCKS; by < (gy + 1) * CHUNK_BLOCKS; by++) {
        for (let bx = gx * CHUNK_BLOCKS; bx < (gx + 1) * CHUNK_BLOCKS; bx++) {
          if (bx * this.block >= this.world.size || by * this.block >= this.world.size) continue;
          const D = this.density;
          if (this.tree(bx, by, o) && o.rank <= D) emit(o.kind, o);
          if (this.small(bx, by, o, 0) && o.rank <= D) emit(o.kind, o);
          if (this.small(bx, by, o, 1) && o.rank <= D) emit(o.kind, o);
          if (this.rock(bx, by, o) && o.rank <= D) emit(o.kind, o);
        }
      }
    });
  };

  makePatch = (gx: number, gy: number): Bundle => {
    const o = this.spot;
    const size = this.world.size;
    return this.bundle(gx * PATCH, gy * PATCH, PATCH, this.unit, (emit) => {
      o.tilt = 0.75;
      o.sink = 0;
      const cells: { r: number; x: number; y: number; k: number }[] = [];
      for (let y = gy * PATCH; y < Math.min(size, (gy + 1) * PATCH); y++) {
        for (let x = gx * PATCH; x < Math.min(size, (gx + 1) * PATCH); x++) {
          for (let k = 0; k < this.tufts; k++) cells.push({ r: this.tuftRank(x, y, k), x, y, k });
        }
      }
      cells.sort((a, b) => a.r - b.r);
      for (const q of cells) {
        const kind = this.tuft(q.x, q.y, q.k, o);
        if (kind >= 0) emit(kind, o);
      }
    });
  };

  /**
   * Every tree on the map as a silhouette, thinned to `most`; they also cast all the shadows. The map is
   * split into `tiles` × `tiles` parts for culling.
   */
  farPlan(most: number, tiles: number): FarPlan {
    const n = Math.ceil(this.world.size / this.block);
    const o = this.spot;
    // First who stands where, as plain numbers: on a wide map this is hundreds of thousands of trees.
    let cap = 65536;
    let m = new Float32Array(cap * 16);
    let look = new Float32Array(cap * 6); // colour, snow, rank, whether it shrinks with distance
    let key = new Uint16Array(cap);
    let count = 0;
    for (let by = 0; by < n; by++) {
      for (let bx = 0; bx < n; bx++) {
        for (let pass = 0; pass < 2; pass++) {
          if (!(pass ? this.landmark(bx, by, o) : this.tree(bx, by, o))) continue;
          const far = model(o.kind).far;
          if (!far) continue;
          if (count === cap) {
            cap *= 2;
            const grow = <T extends Float32Array | Uint16Array>(a: T, per: number): T => {
              const b = new (a.constructor as new (n: number) => T)(cap * per);
              b.set(a);
              return b;
            };
            m = grow(m, 16);
            look = grow(look, 6);
            key = grow(key, 1);
          }
          this.matrix(o, m, count, o.sx * far.w, o.sy * far.h);
          look.set([o.color.r * far.tone, o.color.g * far.tone, o.color.b * far.tone, o.snow, o.rank, pass ? 0 : o.rank], count * 6);
          key[count++] = (Math.min(tiles - 1, Math.floor((by * tiles) / n)) * tiles + Math.min(tiles - 1, Math.floor((bx * tiles) / n))) * 8 + far.shape;
        }
      }
    }
    const share = Math.min(1, most / Math.max(1, count));
    // Fewer trees stand in for all of them, so each covers a little more ground.
    const fat = Math.min(1.45, Math.pow(share, -0.35));
    const sizes = new Map<number, number>();
    // In order of rank, which is as good as shuffled: the first half of a group is then an even half of it.
    const picked: number[] = [];
    for (let t = 0; t < count; t++) if (look[t * 6 + 5] <= share) picked.push(t);
    picked.sort((a, b) => look[a * 6 + 5] - look[b * 6 + 5]);
    for (const t of picked) sizes.set(key[t], (sizes.get(key[t]) ?? 0) + 1);
    const groups = new Map<number, FarGroup & { lo: THREE.Vector3; hi: THREE.Vector3 }>();
    for (const [k, size] of sizes) groups.set(k, { shape: k & 7, n: 0, m: new Float32Array(size * 16), c: new Float32Array(size * 3), f: new Float32Array(size * 3), x: 0, y: 0, z: 0, r: 0, lo: new THREE.Vector3(Infinity, Infinity, Infinity), hi: new THREE.Vector3(-Infinity, -Infinity, -Infinity) });
    for (const t of picked) {
      const g = groups.get(key[t])!;
      const k = g.n++;
      if (g.shape !== FarShape.Crag) for (const e of [0, 1, 2, 8, 9, 10]) m[t * 16 + e] *= fat;
      g.m.set(m.subarray(t * 16, t * 16 + 16), k * 16);
      g.c.set(look.subarray(t * 6, t * 6 + 3), k * 3);
      g.f[k * 3] = look[t * 6 + 3];
      g.f[k * 3 + 1] = look[t * 6 + 4];
      this.at.set(m[t * 16 + 12], m[t * 16 + 13], m[t * 16 + 14]);
      g.lo.min(this.at);
      g.hi.max(this.at);
    }
    return {
      trees: count,
      groups: [...groups.values()].map(({ lo, hi, ...g }) => {
        const mid = lo.clone().add(hi).multiplyScalar(0.5);
        return { ...g, x: mid.x, y: mid.y, z: mid.z, r: hi.distanceTo(mid) + 14 * this.unit * Math.sqrt(3) };
      }),
    };
  }

  /** Rocks big enough to be seen from across the island. */
  private landmark(bx: number, by: number, o: Spot): boolean {
    return this.rock(bx, by, o) && (o.kind === Kind.Stack || o.kind === Kind.Basalt);
  }
}
