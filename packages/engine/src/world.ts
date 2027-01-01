/**
 * World state and the simulation step. The engine is deterministic: given the
 * same snapshot and tick count it always produces the same world, and it has
 * no dependency on Node, the browser, Cloudflare or the wall clock.
 */
import { ENV_STEP_TICKS, Rng, TICKS_PER_DAY, clamp, valueNoise } from './core.ts';
import { SEA_LEVEL, SHALLOW_DEPTH, Water, generateStaticWorld, type StaticWorld } from './worldgen.ts';
import { dailyStep, envStep } from './environment.ts';
import { Life, type SpeciesInfo } from './organisms.ts';
import { lifeDaily, lifeStep, newCensus, newLifeCache, seedLife, type Census, type LifeCache } from './life.ts';
import { newClimate, upheavalDaily, upheavalHourly, type Climate, type Legend, type Scar, type Spell } from './upheaval.ts';
import { customsDaily, newCustoms, type Customs } from './customs.ts';
import { Ledger } from './annals.ts';
import { newWatch, observeDaily, type Watch } from './observatory.ts';
import { geologyDaily, type Geology } from './geology.ts';
import { newVolcano, volcanoDaily, type VolcanoState } from './volcano.ts';

export const SNAPSHOT_SCHEMA = 8;

export interface Storm {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  power: number;
  life: number;
  startTick: number;
  drenched: number;
}

export interface Fire {
  id: number;
  startTick: number;
  ox: number;
  oy: number;
  burned: number;
  active: number;
}

export interface WorldEvent {
  tick: number;
  type: string;
  /** 1 = routine … 5 = world-changing. */
  significance: number;
  title: string;
  detail: Record<string, unknown>;
  x?: number;
  y?: number;
  /** What the event is about, so the journal can link to it. */
  refKind?: 'species' | 'organism';
  refId?: number;
}

export interface World {
  schema: number;
  seed: number;
  size: number;
  tick: number;
  rng: Rng;
  stat: StaticWorld;
  /** Plant biomass per cell, 0..255. Zero stays zero until recolonised by neighbours. */
  vegetation: Uint8Array;
  /** Soil quality per cell, 0..255. */
  soil: Uint8Array;
  /** Soil moisture per cell, 0..255. */
  moisture: Uint8Array;
  /** Cells currently on fire and the fire each belongs to (parallel arrays). */
  burnCells: number[];
  burnFire: number[];
  /** Derived lookup: 1 where a cell is burning. Not persisted. */
  burnFlag: Uint8Array;
  storms: Storm[];
  fires: Fire[];
  drought: { active: boolean; startTick: number; endTick: number };
  volcano: VolcanoState;
  /** Extraordinary weather and other passing upheavals now under way (see upheaval.ts). */
  spells: Spell[];
  /** The long swing of the climate: ice ages and warm ages, in °C against the founding climate. */
  climate: Climate;
  /** Marks left on the land by impacts and quakes, newest last. */
  scars: Scar[];
  /** The one animal everybody is talking about, if there is one. */
  legend?: Legend | null;
  /** How the island has grown since it was raised; null for a world whose terrain never changes. */
  geo: Geology | null;
  nextId: number;
  /** Sparse terrain modifications made by inhabitants: cell index → height delta ×10000. */
  heightDelta: Map<number, number>;
  /** Events produced since the last drain. Not persisted in snapshots — the runner stores them. */
  events: WorldEvent[];

  // ---- Life (phase 2) ----
  life: Life;
  /** Births, deaths and parentage of the living and their forebears (see annals.ts). */
  ledger: Ledger;
  /** What the world has seen happen, and the running tallies its causes are read from (see observatory.ts). */
  watch: Watch;
  /** Habits the animals have come up with (see customs.ts). */
  customs: Customs;
  species: SpeciesInfo[];
  /** Dead flesh per cell (one unit ≈ 4 energy). Feeds scavengers, then the soil. */
  carrion: Uint8Array;
  nextOrgId: number;
  lifeSeeded: boolean;
  /** Births and deaths since the last drain. Not persisted — the runner stores them. */
  census: Census;
  /** Derived lookups. Not persisted. */
  cache: LifeCache;
  /** Set on a world that was loaded piece by piece to be looked at (see view.ts); such a world cannot be stepped. */
  pieces?: import('./view.ts').Pieces;
  /** The census of kinds, when it came ready-made. */
  digest?: import('./describe.ts').SpeciesStats[];
}

/** Maximum plant biomass a cell can sustain right now. */
export function capacity(stat: StaticWorld, i: number, moisture: number, soil: number): number {
  if (stat.water[i] === Water.Ocean || stat.water[i] === Water.Lake) return waterPlantCapacity(stat, i);
  if (stat.water[i] !== Water.Land) return 0;
  const moist = clamp((moisture - 15) / 80, 0, 1);
  const soilF = 0.62 + (0.38 * soil) / 255;
  const h = stat.height[i];
  const alpine = h < 0.7 ? 1 : h > 0.9 ? 0 : 1 - (h - 0.7) / 0.2;
  // Bare sand, except on warm wet shores where mangroves take root.
  const beach = h < SEA_LEVEL + 0.006 ? (stat.baseTemp[i] > 20 && stat.rainBase[i] > 0.35 ? 0.8 : 0.25) : 1;
  // Fresh lava near the crater is barren; the ash further down is fertile (see soil).
  const vol = stat.volcanic[i];
  const lava = vol > 150 ? 1 - 0.9 * ((vol - 150) / 105) : 1;
  return 255 * moist * soilF * (1 - stat.slope[i] * 0.75) * alpine * beach * lava;
}

/** Water plants need light: lush just below the surface, thin at the edge of the shallows, none in the deep. */
function waterPlantCapacity(stat: StaticWorld, i: number): number {
  const d = (stat.waterLevel[i] - stat.height[i]) / SHALLOW_DEPTH;
  return d >= 1 ? 0 : 215 * (1 - 0.65 * d);
}

/** Plant growth suitability of a temperature, 0..1. */
export function tempSuit(t: number): number {
  if (t <= -2 || t >= 44) return 0;
  if (t < 12) return (t + 2) / 14;
  if (t > 30) return (44 - t) / 14;
  return 1;
}

/** Soil moisture a cell settles at in an average year: solves rain = evaporation + drainage (see envStep). */
export function restingMoisture(stat: StaticWorld, i: number): number {
  const t = stat.baseTemp[i];
  const evapK = t > 0 ? t * 0.045 : 0;
  return clamp((stat.rainBase[i] * 1.6 - evapK * 0.15) / (evapK / 255 + 0.004), stat.waterProx[i], 255);
}

export function createWorld(seed: number, size = 768): World {
  const stat = generateStaticWorld(seed, size);
  const n = size * size;
  const world: World = {
    schema: SNAPSHOT_SCHEMA,
    seed,
    size,
    tick: 0,
    rng: Rng.fromSeed(seed ^ 0x5bd1e995),
    stat,
    vegetation: new Uint8Array(n),
    soil: new Uint8Array(n),
    moisture: new Uint8Array(n),
    burnCells: [],
    burnFire: [],
    burnFlag: new Uint8Array(n),
    storms: [],
    fires: [],
    drought: { active: false, startTick: 0, endTick: 0 },
    volcano: newVolcano(seed),
    geo: null,
    spells: [],
    climate: newClimate(),
    scars: [],
    nextId: 1,
    heightDelta: new Map(),
    events: [],
    life: new Life(),
    ledger: new Ledger(),
    watch: newWatch(),
    customs: newCustoms(),
    species: [],
    carrion: new Uint8Array(n),
    nextOrgId: 1,
    lifeSeeded: false,
    census: newCensus(),
    cache: newLifeCache(size),
  };
  // Start near climatic equilibrium so the first days are not a mass die-off.
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (stat.water[i] === Water.Ocean || stat.water[i] === Water.Lake) {
        world.moisture[i] = 255;
        continue;
      }
      const rb = stat.rainBase[i];
      const t = stat.baseTemp[i];
      const m = restingMoisture(stat, i);
      world.moisture[i] = Math.round(m);
      const soil = clamp(45 + 150 * valueNoise(seed + 131, x / 9, y / 9) * (1 - stat.slope[i]) + 40 * rb + 0.35 * stat.volcanic[i], 5, 255);
      world.soil[i] = Math.round(soil);
      const k = capacity(stat, i, m, soil) * Math.min(1, tempSuit(t) * 1.6);
      world.vegetation[i] = Math.round(k * (0.5 + 0.45 * valueNoise(seed + 151, x / 5, y / 5)));
    }
  }
  world.events.push({
    tick: 0,
    type: 'genesis',
    significance: 5,
    title: 'The world begins',
    detail: { seed, size },
  });
  return world;
}

/** Advance the world by `ticks` ticks. */
export function step(world: World, ticks: number, afterTick?: (world: World) => void): void {
  for (let t = 0; t < ticks; t++) {
    // A planet without life (new, or saved before creatures existed) is seeded once.
    if (!world.lifeSeeded) seedLife(world);
    world.tick++;
    if (world.tick % ENV_STEP_TICKS === 0) {
      envStep(world);
      upheavalHourly(world);
    }
    lifeStep(world);
    if (world.tick % TICKS_PER_DAY === 0) {
      dailyStep(world);
      volcanoDaily(world);
      geologyDaily(world);
      upheavalDaily(world);
      lifeDaily(world);
      customsDaily(world);
      if (world.lifeSeeded) observeDaily(world);
    }
    if (afterTick) afterTick(world);
  }
}

/**
 * Mix numbers from outside into the world's dice. Left alone, a world's whole future follows from its
 * seed; stirred with true random numbers, what happens next is decided by nothing and known to no one.
 */
export function stir(world: World, entropy: ArrayLike<number>): void {
  const state = world.rng.state();
  world.rng = new Rng(state.map((v, k) => (v ^ (entropy[k % entropy.length] ?? 0)) >>> 0 || 0x9e3779b9));
}

export function drainCensus(world: World): Census {
  const c = world.census;
  world.census = newCensus();
  return c;
}

export function drainEvents(world: World): WorldEvent[] {
  const e = world.events;
  world.events = [];
  return e;
}

export function rebuildDerived(world: World): void {
  world.burnFlag.fill(0);
  for (const i of world.burnCells) world.burnFlag[i] = 1;
}
