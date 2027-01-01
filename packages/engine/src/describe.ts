/** Read-only views of the world: biomes, statistics, place names, cell inspection. */
import { worldDate } from './core.ts';
import { SEA_LEVEL, Water } from './worldgen.ts';
import { seasonalOffset, temperatureAt } from './environment.ts';
import { climateOffset } from './upheaval.ts';
import { visibleAct } from './life.ts';
import { capacity, type World } from './world.ts';
import { ACT_NAMES, GENES, Gene, describeGenome, geneticDistance } from './organisms.ts';

export const BIOMES = [
  'Ocean',
  'Lake',
  'River',
  'Beach',
  'Desert',
  'Scrubland',
  'Grassland',
  'Forest',
  'Taiga',
  'Rainforest',
  'Wetland',
  'Tundra',
  'Bare rock',
  'Snow and ice',
  'Savanna',
  'Mangrove',
  'Volcanic',
  'Coral reef',
  'Alpine meadow',
  'Badlands',
  'Moorland',
] as const;
export type BiomeName = (typeof BIOMES)[number];

/** Biome index (into BIOMES) of a cell, derived from its current state. */
export function biomeAt(world: World, i: number): number {
  const { stat } = world;
  const w = stat.water[i];
  const t = stat.baseTemp[i];
  const h = stat.height[i];
  if (w === Water.Ocean) return h > SEA_LEVEL - 0.03 && t > 17 ? 17 : 0;
  if (w === Water.Lake) return 1;
  if (w === Water.River) return 2;
  const v = world.vegetation[i];
  const m = world.moisture[i];
  const rain = stat.rainBase[i];
  if (t < -7) return 13;
  if (stat.volcanic[i] > 150 && v < 90) return 16;
  if (h < SEA_LEVEL + 0.006) return mangroveShore(stat, i) && v >= 45 ? 15 : 3;
  if (v >= 120) return t < 5 ? 8 : t > 19 && m > 140 ? 9 : 7;
  if (m > 160 && stat.slope[i] < 0.15 && stat.waterProx[i] > 40) return t > 21 && stat.waterProx[i] > 60 && h < SEA_LEVEL + 0.02 ? 15 : 10;
  if (v >= 45) {
    if (h > 0.66 && t < 9) return 18;
    if (t < 1) return 11;
    if (t > 19 && rain < 0.55) return 14;
    if (t < 10 && m > 120) return 20;
    return 6;
  }
  if (stat.slope[i] > 0.6 || h > 0.8) return 12;
  if (t < 1) return 11;
  if (rain < 0.2) return stat.slope[i] > 0.2 && t > 12 ? 19 : 4;
  return 5;
}

/** Warm, wet, sheltered shore where salt-tolerant forest can grow. */
export function mangroveShore(stat: World['stat'], i: number): boolean {
  return stat.baseTemp[i] > 20 && stat.rainBase[i] > 0.35;
}

export interface WorldStats {
  tick: number;
  landCells: number;
  /** Share of land carrying meaningful vegetation (biomass ≥ 40). */
  vegCover: number;
  meanBiomass: number;
  meanMoisture: number;
  meanSoil: number;
  meanTemp: number;
  burningCells: number;
  activeFires: number;
  activeStorms: number;
  drought: boolean;
  biomes: Record<string, number>;
  /** Living creatures, and a census of each kind. */
  population: number;
  species: SpeciesStats[];
}

export interface SpeciesStats {
  id: number;
  name: string;
  kind: string;
  population: number;
  juveniles: number;
  extinct: boolean;
  /** Mean of each gene across the living population (0..255). */
  genes: number[];
  meanEnergy: number;
  meanAgeDays: number;
  maxGeneration: number;
  /** Where most of them are. */
  x: number;
  y: number;
  /** Lineage: the kind it arose from, and for hybrids the two it was crossed from. */
  parent: number | null;
  hybridOf: [number, number] | null;
  originTick: number;
  /** Learned skill (0..1 of the maximum), averaged over the living. */
  forageSkill: number;
  huntSkill: number;
  /** How far the living have drifted from the kind's founding genome (mean per gene, 0..255). */
  drift: number;
}

/** Census of every kind of creature, living or extinct. */
export function speciesStats(world: World): SpeciesStats[] {
  if (world.digest) return world.digest;
  const L = world.life;
  const acc = new Map<number, { n: number; juv: number; genes: Float64Array; e: number; age: number; gen: number; x: number; y: number; fo: number; hu: number }>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    let a = acc.get(L.species[s]);
    if (!a) acc.set(L.species[s], (a = { n: 0, juv: 0, genes: new Float64Array(GENES), e: 0, age: 0, gen: 0, x: 0, y: 0, fo: 0, hu: 0 }));
    a.n++;
    a.fo += L.forage[s];
    a.hu += L.hunt[s];
    if (L.age[s] < L.maturity[s]) a.juv++;
    const o = s * GENES;
    for (let g = 0; g < GENES; g++) a.genes[g] += L.genome[o + g];
    a.e += L.energy[s] / L.emax[s];
    a.age += L.age[s];
    if (L.gen[s] > a.gen) a.gen = L.gen[s];
    a.x += L.x[s];
    a.y += L.y[s];
  }
  return world.species.map((sp) => {
    const a = acc.get(sp.id);
    const genes = a ? Array.from(a.genes, (v) => Math.round(v / a.n)) : sp.founder.slice();
    return {
      id: sp.id,
      name: sp.name,
      kind: describeGenome(genes),
      population: a?.n ?? 0,
      juveniles: a?.juv ?? 0,
      extinct: sp.extinctTick !== null,
      genes,
      meanEnergy: a ? +(a.e / a.n).toFixed(3) : 0,
      meanAgeDays: a ? Math.round(a.age / a.n / 144) : 0,
      maxGeneration: a?.gen ?? 0,
      x: a ? Math.round(a.x / a.n) : 0,
      y: a ? Math.round(a.y / a.n) : 0,
      parent: sp.parent,
      hybridOf: sp.hybridOf ?? null,
      originTick: sp.originTick,
      forageSkill: a ? +(a.fo / a.n / 255).toFixed(3) : 0,
      huntSkill: a ? +(a.hu / a.n / 255).toFixed(3) : 0,
      drift: +geneticDistance(genes, 0, sp.founder, 0).toFixed(1),
    };
  });
}

export function computeStats(world: World): WorldStats {
  const { stat } = world;
  const land = stat.land;
  let veg = 0;
  let bio = 0;
  let moist = 0;
  let soil = 0;
  let temp = 0;
  const counts = new Array<number>(BIOMES.length).fill(0);
  const n = world.size * world.size;
  for (let i = 0; i < n; i++) counts[biomeAt(world, i)]++;
  const off = seasonalOffset(worldDate(world.tick).yearPhase) + climateOffset(world);
  for (let k = 0; k < land.length; k++) {
    const i = land[k];
    if (world.vegetation[i] >= 40) veg++;
    bio += world.vegetation[i];
    moist += world.moisture[i];
    soil += world.soil[i];
    temp += stat.baseTemp[i] + off;
  }
  const L = Math.max(1, land.length);
  const biomes: Record<string, number> = {};
  BIOMES.forEach((b, k) => (biomes[b] = counts[k]));
  return {
    tick: world.tick,
    landCells: land.length,
    vegCover: +(veg / L).toFixed(4),
    meanBiomass: +(bio / L).toFixed(2),
    meanMoisture: +(moist / L).toFixed(2),
    meanSoil: +(soil / L).toFixed(2),
    meanTemp: +(temp / L).toFixed(2),
    burningCells: world.burnCells.length,
    activeFires: world.fires.length,
    activeStorms: world.storms.length,
    drought: world.drought.active,
    biomes,
    population: world.life.alive,
    species: speciesStats(world),
  };
}

export interface OrganismInfo {
  slot: number;
  id: number;
  speciesId: number;
  speciesName: string;
  kind: string;
  sex: 'female' | 'male';
  ageDays: number;
  lifespanDays: number;
  adult: boolean;
  generation: number;
  activity: string;
  energy: number;
  water: number;
  health: number;
  pregnant: boolean;
  parasites: number;
  mass: number;
  speed: number;
  senseRange: number;
  x: number;
  y: number;
  motherId: number;
  fatherId: number;
  genes: number[];
  /** Learned in life, 0..100. */
  forageSkill: number;
  huntSkill: number;
  wariness: number;
  remembersWater: boolean;
  hybrid: boolean;
}

/** Everything known about one living creature, for the inspector. */
export function describeOrganism(world: World, slot: number): OrganismInfo | null {
  const L = world.life;
  if (slot < 0 || slot >= L.count || L.id[slot] === 0) return null;
  const sp = world.species.find((x) => x.id === L.species[slot]);
  const genes = Array.from(L.genome.subarray(slot * GENES, slot * GENES + GENES));
  return {
    slot,
    id: L.id[slot],
    speciesId: L.species[slot],
    speciesName: sp?.name ?? 'Unknown',
    kind: describeGenome(genes),
    sex: L.sex[slot] === 0 ? 'female' : 'male',
    ageDays: Math.round(L.age[slot] / 144),
    lifespanDays: Math.round(L.lifespan[slot] / 144),
    adult: L.age[slot] >= L.maturity[slot],
    generation: L.gen[slot],
    activity: ACT_NAMES[visibleAct(world, slot)] ?? 'Idle',
    forageSkill: Math.round((L.forage[slot] / 255) * 100),
    huntSkill: Math.round((L.hunt[slot] / 255) * 100),
    wariness: Math.round((L.wary[slot] / 255) * 100),
    remembersWater: L.memX[slot] !== 0,
    hybrid: !!sp?.hybridOf,
    energy: Math.round((L.energy[slot] / L.emax[slot]) * 100),
    water: Math.round(L.water[slot]),
    health: Math.round(L.health[slot]),
    pregnant: L.gest[slot] > 0,
    parasites: Math.round((L.parasites[slot] / 255) * 100),
    mass: +L.mass[slot].toFixed(2),
    speed: +L.speed[slot].toFixed(2),
    senseRange: +L.sense[slot].toFixed(1),
    x: Math.floor(L.x[slot]),
    y: Math.floor(L.y[slot]),
    motherId: L.motherId[slot],
    fatherId: L.fatherId[slot],
    genes,
  };
}

/** Diet as a word, from the Diet gene. */
export function dietWord(dietGene: number): string {
  const d = dietGene / 255;
  return d < 0.25 ? 'Plants' : d < 0.6 ? 'Plants and meat' : d < 0.78 ? 'Mostly meat' : 'Meat';
}
export { Gene };

/** A human-readable name for where a cell is, e.g. "north-western highlands". */
export function regionName(world: World, x: number, y: number): string {
  const s = world.size;
  const ns = y < s / 3 ? 'north' : y >= (2 * s) / 3 ? 'south' : '';
  const ew = x < s / 3 ? 'west' : x >= (2 * s) / 3 ? 'east' : '';
  const dir = ns && ew ? `${ns}-${ew}ern` : ns || ew ? `${ns || ew}ern` : 'central';
  const i = y * s + x;
  const h = world.stat.height[i];
  const b = biomeAt(world, i);
  let terrain = 'lands';
  if (b === 0) terrain = 'seas';
  else if (h > 0.74) terrain = 'mountains';
  else if (h > 0.58) terrain = 'highlands';
  else if (b === 16) terrain = 'volcanic slopes';
  else if (b === 17) terrain = 'reefs';
  else if (b === 15) terrain = 'mangroves';
  else if (b === 7 || b === 8 || b === 9) terrain = 'forests';
  else if (b === 4) terrain = 'desert';
  else if (b === 19) terrain = 'badlands';
  else if (b === 14) terrain = 'savanna';
  else if (b === 20) terrain = 'moors';
  else if (b === 18) terrain = 'meadows';
  else if (b === 10) terrain = 'wetlands';
  else if (b === 6 || b === 5) terrain = 'plains';
  else if (b === 3) terrain = 'coast';
  else if (b === 11 || b === 13) terrain = 'tundra';
  return `${dir} ${terrain}`;
}

export interface CellInfo {
  x: number;
  y: number;
  biome: BiomeName;
  region: string;
  /** Metres above sea level on a nominal 6 km relief scale. */
  elevationM: number;
  temperatureC: number;
  moisture: number;
  vegetation: number;
  soil: number;
  capacity: number;
  burning: boolean;
  water: 'land' | 'ocean' | 'lake' | 'river';
}

export function describeCell(world: World, x: number, y: number): CellInfo {
  const i = y * world.size + x;
  const { stat } = world;
  return {
    x,
    y,
    biome: BIOMES[biomeAt(world, i)],
    region: regionName(world, x, y),
    elevationM: Math.round((stat.height[i] - SEA_LEVEL) * 6000),
    temperatureC: +temperatureAt(world, i).toFixed(1),
    moisture: world.moisture[i],
    vegetation: world.vegetation[i],
    soil: world.soil[i],
    capacity: Math.round(capacity(stat, i, world.moisture[i], world.soil[i])),
    burning: world.burnFlag[i] === 1,
    water: (['land', 'ocean', 'lake', 'river'] as const)[stat.water[i]],
  };
}
