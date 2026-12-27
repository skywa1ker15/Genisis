/**
 * The daily record: one compact, complete account of the world at the end of
 * each simulated day. The runner captures one every 144 ticks and files it
 * permanently; nothing in here feeds back into the simulation.
 */
import { TICKS_PER_DAY, TICKS_PER_YEAR, worldDate } from './core.ts';
import { Water } from './worldgen.ts';
import { BIOMES, computeStats } from './describe.ts';
import { BLOCK, type Census } from './life.ts';
import { DEATH_NAMES, Gene } from './organisms.ts';
import type { World } from './world.ts';

export interface DaySpecies {
  id: number;
  name: string;
  kind: string;
  pop: number;
  juv: number;
  /** Born and died during the day (or the span the record covers). */
  births: number;
  deaths: number;
  /** Where most of them are, and how many 16×16-cell areas hold at least one. */
  x: number;
  y: number;
  range?: number;
  energy: number;
  age: number;
  gen: number;
  drift: number;
  forage: number;
  hunt: number;
  /** 0 plant-eater, 1 eats plants and meat, 2 meat-eater (from the mean Diet gene). */
  diet: number;
  /** Mean of each gene across the living, 0..255. */
  genes: number[];
  parent: number | null;
  hybridOf: [number, number] | null;
}

export interface DayEvent {
  type: string;
  title: string;
  sig: number;
}

export interface DayRecord {
  /** Days completed since the island was born (tick / 144). */
  day: number;
  tick: number;
  /** Real time of the moment recorded (ms). */
  at: number;
  /** World days the births, deaths and events cover: 1 for a true daily record. */
  span: number;
  /** Taken from a run's saved snapshot rather than at the day's end (records from before daily tracking). */
  snap?: boolean;
  /** The day's counts miss its first hours (the first day recorded after tracking began). */
  partial?: boolean;
  pop: number;
  kinds: number;
  births: number;
  deaths: number;
  /** Deaths by cause. */
  causes: Record<string, number>;
  kills: number;
  mutations: number;
  hybrids: number;
  /** Castaways that came ashore, on days when any did: population = yesterday's + births + arrived - deaths. */
  arrived?: number;
  /** Kinds that arose or died out during the day (species ids). */
  arose: number[];
  lost: number[];
  /** Every kind alive at the day's end, and any lost during it. */
  species: DaySpecies[];
  /** Creatures by what they eat: plant-eaters, mixed feeders, meat-eaters. */
  diet: [number, number, number];
  /** Shannon diversity of the living kinds (0 = one kind only). */
  diversity: number;
  veg: { cover: number; biomass: number; bare?: number; lush?: number };
  res: { moisture: number; soil: number; freshwater: number; carrion?: number };
  climate: { temp: number; season: number; drought: boolean; storms: number; fires: number; burning: number };
  /** Side of the map its positions refer to, in cells (absent = the era's, in the history index). */
  size?: number;
  land: { cells: number; biomes: number[]; pressure?: number; eruptions?: number; reshaped?: number };
  events: DayEvent[];
}

/** Most events kept with one day; the most significant are kept first. */
export const DAY_EVENTS = 8;

export const dayYear = (r: { tick: number }) => Math.floor(Math.max(0, r.tick - 1) / TICKS_PER_YEAR) + 1;
/** "Year 3, Day 73 (Autumn)" for the day a record closes. */
export function dayLabel(tick: number): string {
  const d = worldDate(Math.max(0, tick - 1));
  return `Year ${d.year}, Day ${d.day} (${d.season})`;
}

const dietClass = (gene: number) => (gene / 255 < 0.25 ? 0 : gene / 255 < 0.6 ? 1 : 2);

export function shannon(pops: number[]): number {
  const total = pops.reduce((a, b) => a + b, 0);
  if (total <= 0) return 0;
  let h = 0;
  for (const p of pops) if (p > 0) h -= (p / total) * Math.log(p / total);
  return +h.toFixed(3);
}

export function pickEvents(events: { type: string; title: string; significance: number }[]): DayEvent[] {
  return events
    .filter((e) => e.significance >= 2)
    .sort((a, b) => b.significance - a.significance)
    .slice(0, DAY_EVENTS)
    .map((e) => ({ type: e.type, title: e.title, sig: e.significance }));
}

/**
 * Record the world as it stands. `census` holds the births and deaths since the
 * previous record, `events` what happened in that time, `at` the real time the day closed.
 */
export function captureDay(world: World, census: Census, events: { type: string; title: string; significance: number }[], at: number): DayRecord {
  const stats = computeStats(world);
  const since = world.tick - TICKS_PER_DAY;
  const L = world.life;

  // Range: how many areas each kind occupies.
  const blocks = Math.ceil(world.size / BLOCK);
  const seen = new Map<number, Set<number>>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    let set = seen.get(L.species[s]);
    if (!set) seen.set(L.species[s], (set = new Set()));
    set.add(Math.floor(L.y[s] / BLOCK) * blocks + Math.floor(L.x[s] / BLOCK));
  }

  const causes: Record<string, number> = {};
  let deaths = 0;
  const diedOf = new Map<number, number>();
  for (const [sp, list] of census.deaths) {
    let n = 0;
    list.forEach((v, k) => {
      if (!v) return;
      causes[DEATH_NAMES[k]] = (causes[DEATH_NAMES[k]] ?? 0) + v;
      n += v;
    });
    diedOf.set(sp, n);
    deaths += n;
  }
  let births = 0;
  for (const n of census.births.values()) births += n;

  const info = new Map(world.species.map((s) => [s.id, s]));
  const lost = world.species.filter((s) => s.extinctTick !== null && s.extinctTick > since).map((s) => s.id);
  const arose = world.species.filter((s) => s.originTick > Math.max(0, since)).map((s) => s.id);
  const diet: [number, number, number] = [0, 0, 0];
  const species: DaySpecies[] = [];
  for (const s of stats.species) {
    if (s.population === 0 && !lost.includes(s.id)) continue;
    const d = dietClass(s.genes[Gene.Diet]);
    diet[d] += s.population;
    species.push({
      id: s.id,
      name: s.name,
      kind: s.kind,
      pop: s.population,
      juv: s.juveniles,
      births: census.births.get(s.id) ?? 0,
      deaths: diedOf.get(s.id) ?? 0,
      x: s.x,
      y: s.y,
      range: seen.get(s.id)?.size ?? 0,
      energy: s.meanEnergy,
      age: s.meanAgeDays,
      gen: s.maxGeneration,
      drift: s.drift,
      forage: s.forageSkill,
      hunt: s.huntSkill,
      diet: d,
      genes: s.genes,
      parent: info.get(s.id)?.parent ?? null,
      hybridOf: s.hybridOf,
    });
  }

  let bare = 0;
  let lush = 0;
  let carrion = 0;
  const land = world.stat.land;
  for (let k = 0; k < land.length; k++) {
    const v = world.vegetation[land[k]];
    if (v === 0) bare++;
    else if (v >= 160) lush++;
    carrion += world.carrion[land[k]];
  }
  let freshwater = 0;
  const water = world.stat.water;
  for (let i = 0; i < water.length; i++) if (water[i] === Water.Lake || water[i] === Water.River) freshwater++;

  return {
    day: Math.floor(world.tick / TICKS_PER_DAY),
    tick: world.tick,
    at: Math.round(at),
    size: world.size,
    span: 1,
    pop: stats.population,
    kinds: species.filter((s) => s.pop > 0).length,
    births,
    deaths,
    causes,
    kills: census.kills,
    mutations: census.mutations,
    hybrids: census.hybrids,
    ...(census.arrived ? { arrived: census.arrived } : {}),
    arose,
    lost,
    species,
    diet,
    diversity: shannon(species.map((s) => s.pop)),
    veg: { cover: stats.vegCover, biomass: stats.meanBiomass, bare, lush },
    res: { moisture: stats.meanMoisture, soil: stats.meanSoil, freshwater, carrion },
    climate: { temp: stats.meanTemp, season: worldDate(Math.max(0, world.tick - 1)).seasonIndex, drought: stats.drought, storms: stats.activeStorms, fires: stats.activeFires, burning: stats.burningCells },
    land: { cells: stats.landCells, biomes: BIOMES.map((b) => stats.biomes[b] ?? 0), pressure: +world.volcano.pressure.toFixed(1), eruptions: world.volcano.eruptions, reshaped: world.heightDelta.size },
    events: pickEvents(events),
  };
}
