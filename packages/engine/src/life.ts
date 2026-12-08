/**
 * The living ecosystem: what every creature does on every tick.
 *
 * Nothing here is scripted. A creature loses energy and water by existing and
 * moving, and must find plants, prey, carrion and fresh water to stay alive.
 * It flees what can kill it, seeks a mate when it can afford young, and its
 * young inherit a mix of both parents' genes. Populations rise and fall only
 * through these individual lives.
 *
 * Ecological links that follow from the rules:
 *  - grazing removes real vegetation, so herds can strip land bare;
 *  - predators and scavengers depend on prey and carcasses;
 *  - carcasses and dung feed the soil; plant-eaters carry seeds onto bare ground;
 *  - parasites spread in crowds and from carrion, hitting dense populations hardest.
 */
import { TICKS_PER_DAY, worldDate } from './core.ts';
import { Water } from './worldgen.ts';
import { seasonalOffset } from './environment.ts';
import { regionName } from './describe.ts';
import { Act, Death, FUNCTIONAL_GENES, GENES, Gene, Life, describeGenome, geneticDistance, inventName, type SpeciesInfo } from './organisms.ts';
import { capacity, type World } from './world.ts';

export const MAX_ORGANISMS = 40_000;
/** Energy from one unit of vegetation, before digestion efficiency. */
const VEG_ENERGY = 2;
/** Energy held by one unit of carrion. */
const CARRION_ENERGY = 4;
/** Plants cannot be grazed below this: the part of a sward animals cannot reach. */
const GRAZE_FLOOR = 14;
/** Peak cropping rate (vegetation units per tick for a body mass of 1), and the sward density giving half of it. */
const GRAZE_RATE = 0.16;
const GRAZE_HALF = 85;
const BUCKET = 4;
export const BLOCK = 16;
const TAU = Math.PI * 2;
const DIRX = [1, 0.707, 0, -0.707, -1, -0.707, 0, 0.707];
const DIRY = [0, 0.707, 1, 0.707, 0, -0.707, -1, -0.707];

export interface Census {
  births: Map<number, number>;
  /** species id → deaths by cause (indexed by Death). */
  deaths: Map<number, number[]>;
  kills: number;
  /** Genes changed by copying errors in newborns. */
  mutations: number;
  /** Young born to parents of two different kinds. */
  hybrids: number;
}

export interface LifeCache {
  nb: number;
  head: Int32Array;
  blocks: number;
  /** Mean vegetation per coarse block: the "greener pastures" animals can sense from afar. */
  foodMap: Float32Array;
  /** The same, counting only low growth a small grazer can reach. */
  lowFoodMap: Float32Array;
  /** Plant-eater biomass per coarse block: where a hunter expects prey. */
  preyMap: Float32Array;
  /** Adult males per coarse block, by species: the calls and scent a female follows to find a mate. */
  maleMap: Map<number, Uint16Array>;
  tOffset: number;
}

export function newCensus(): Census {
  return { births: new Map(), deaths: new Map(), kills: 0, mutations: 0, hybrids: 0 };
}

export function newLifeCache(size: number): LifeCache {
  const nb = Math.ceil(size / BUCKET);
  const blocks = Math.ceil(size / BLOCK);
  return { nb, head: new Int32Array(nb * nb), blocks, foodMap: new Float32Array(blocks * blocks), lowFoodMap: new Float32Array(blocks * blocks), preyMap: new Float32Array(blocks * blocks), maleMap: new Map(), tOffset: 0 };
}

// ------------------------------------------------------------- founding ---

interface Founder {
  genes: Partial<Record<number, number>>;
  /** Individuals per 150 000 land cells. */
  density: number;
  herd: number;
}

// The starter ecosystem: a few simple animals, described only by their genes.
const u8 = (v: number) => Math.round(v * 255);
const FOUNDERS: Founder[] = [
  // Small, fast-breeding herd grazer.
  { density: 2600, herd: 24, genes: { [Gene.Size]: u8(0.22), [Gene.Speed]: u8(0.6), [Gene.Sense]: u8(0.45), [Gene.Diet]: u8(0.05), [Gene.Fertility]: u8(0.4), [Gene.Care]: u8(0.2), [Gene.Thermal]: u8(0.6), [Gene.Aggression]: u8(0.05), [Gene.Social]: u8(0.7), [Gene.Lifespan]: u8(0.2), [Gene.Thrift]: u8(0.4), [Gene.Caution]: u8(0.7), [Gene.Hue]: u8(0.12), [Gene.Pattern]: u8(0.6), [Gene.Build]: u8(0.4), [Gene.Mutability]: u8(0.35), [Gene.Learning]: u8(0.3), [Gene.Choosiness]: u8(0.6), [Gene.Armor]: u8(0.05), [Gene.Tail]: u8(0.25), [Gene.Crest]: u8(0.7) } },
  // Cold-country grazer.
  { density: 700, herd: 16, genes: { [Gene.Size]: u8(0.42), [Gene.Speed]: u8(0.62), [Gene.Sense]: u8(0.5), [Gene.Diet]: u8(0.04), [Gene.Fertility]: u8(0.4), [Gene.Care]: u8(0.5), [Gene.Thermal]: u8(0.3), [Gene.Aggression]: u8(0.1), [Gene.Social]: u8(0.75), [Gene.Lifespan]: u8(0.35), [Gene.Thrift]: u8(0.3), [Gene.Caution]: u8(0.6), [Gene.Hue]: u8(0.58), [Gene.Pattern]: u8(0.8), [Gene.Build]: u8(0.7), [Gene.Mutability]: u8(0.3), [Gene.Learning]: u8(0.35), [Gene.Choosiness]: u8(0.65), [Gene.Armor]: u8(0.35), [Gene.Tail]: u8(0.2), [Gene.Crest]: u8(0.45) } },
  // Large, slow-breeding browser that guards its young.
  { density: 420, herd: 10, genes: { [Gene.Size]: u8(0.74), [Gene.Speed]: u8(0.45), [Gene.Sense]: u8(0.5), [Gene.Diet]: u8(0.08), [Gene.Fertility]: u8(0.05), [Gene.Care]: u8(0.85), [Gene.Thermal]: u8(0.55), [Gene.Aggression]: u8(0.25), [Gene.Social]: u8(0.8), [Gene.Lifespan]: u8(0.55), [Gene.Thrift]: u8(0.5), [Gene.Caution]: u8(0.4), [Gene.Hue]: u8(0.07), [Gene.Pattern]: u8(0.3), [Gene.Build]: u8(0.85), [Gene.Mutability]: u8(0.25), [Gene.Learning]: u8(0.5), [Gene.Choosiness]: u8(0.75), [Gene.Armor]: u8(0.6), [Gene.Tail]: u8(0.45), [Gene.Crest]: u8(0.2) } },
  // Opportunist: plants, carrion and small prey.
  { density: 200, herd: 5, genes: { [Gene.Size]: u8(0.34), [Gene.Speed]: u8(0.7), [Gene.Sense]: u8(0.7), [Gene.Diet]: u8(0.45), [Gene.Fertility]: u8(0.5), [Gene.Care]: u8(0.45), [Gene.Thermal]: u8(0.5), [Gene.Aggression]: u8(0.45), [Gene.Social]: u8(0.3), [Gene.Lifespan]: u8(0.35), [Gene.Thrift]: u8(0.5), [Gene.Caution]: u8(0.5), [Gene.Hue]: u8(0.83), [Gene.Pattern]: u8(0.45), [Gene.Build]: u8(0.5), [Gene.Mutability]: u8(0.4), [Gene.Learning]: u8(0.7), [Gene.Choosiness]: u8(0.45), [Gene.Armor]: u8(0.1), [Gene.Tail]: u8(0.8), [Gene.Crest]: u8(0.55) } },
  // Fast solitary hunter.
  { density: 60, herd: 4, genes: { [Gene.Size]: u8(0.5), [Gene.Speed]: u8(0.8), [Gene.Sense]: u8(0.8), [Gene.Diet]: u8(0.93), [Gene.Fertility]: u8(0.2), [Gene.Care]: u8(0.65), [Gene.Thermal]: u8(0.5), [Gene.Aggression]: u8(0.8), [Gene.Social]: u8(0.2), [Gene.Lifespan]: u8(0.4), [Gene.Thrift]: u8(0.5), [Gene.Caution]: u8(0.15), [Gene.Hue]: u8(0.98), [Gene.Pattern]: u8(0.2), [Gene.Build]: u8(0.2), [Gene.Mutability]: u8(0.3), [Gene.Learning]: u8(0.75), [Gene.Choosiness]: u8(0.7), [Gene.Armor]: u8(0.05), [Gene.Tail]: u8(0.9), [Gene.Crest]: u8(0.3) } },
];

/** Populate a lifeless planet with the founding animals. */
export function seedLife(world: World): void {
  const { stat, rng, size } = world;
  const life = world.life;
  const landScale = stat.land.length / 150_000;
  const names = new Set<string>();
  let total = 0;

  FOUNDERS.forEach((f, k) => {
    const base = new Array<number>(GENES).fill(0);
    for (const [g, v] of Object.entries(f.genes)) base[Number(g)] = v as number;
    let name = inventName(() => rng.next());
    while (names.has(name)) name = inventName(() => rng.next());
    names.add(name);
    const info: SpeciesInfo = { id: k + 1, name, founder: base, originTick: world.tick, parent: null, extinctTick: null, peak: 0, markPop: 0, markTick: world.tick };
    world.species.push(info);

    const opt = -5 + 40 * (base[Gene.Thermal] / 255);
    const want = Math.max(8, Math.round(f.density * landScale));
    let placed = 0;
    let guard = 0;
    while (placed < want && guard++ < want * 40) {
      // Pick a herd site: living land, near fresh water, in a climate the animal tolerates.
      const i = stat.land[rng.int(stat.land.length)];
      if (stat.water[i] !== Water.Land || world.vegetation[i] < 50 || stat.waterDist[i] > 25) continue;
      if (Math.abs(stat.baseTemp[i] - opt) > 9) continue;
      const cx = i % size;
      const cy = (i - cx) / size;
      const herd = Math.min(want - placed, Math.max(2, Math.round(f.herd * (0.5 + rng.next()))));
      for (let h = 0; h < herd; h++) {
        const x = cx + rng.range(-5, 5);
        const y = cy + rng.range(-5, 5);
        if (!walkable(world, x, y)) continue;
        const s = life.alloc(MAX_ORGANISMS);
        if (s < 0) break;
        const o = s * GENES;
        for (let g = 0; g < GENES; g++) {
          // Founders are not clones: each varies a little around its kind.
          const v = base[g] === 0 && g > Gene.Crest ? 0 : base[g] + Math.round(rng.range(-9, 9));
          life.genome[o + g] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
        life.derive(s);
        initOrganism(world, s, info.id, x, y, 0, -1, 0, 0);
        life.age[s] = Math.round(life.maturity[s] * (0.6 + rng.next() * 2.5));
        life.energy[s] = life.emax[s] * rng.range(0.55, 0.85);
        placed++;
      }
    }
    info.markPop = placed;
    info.peak = placed;
    total += placed;
  });

  world.lifeSeeded = true;
  refreshMaps(world, true);
  world.events.push({
    tick: world.tick,
    type: 'life_begins',
    significance: 5,
    title: `Life appears: ${total.toLocaleString('en')} creatures of ${world.species.length} kinds`,
    detail: { species: world.species.map((s) => ({ id: s.id, name: s.name, kind: describeGenome(s.founder) })), total },
  });
}

function initOrganism(world: World, s: number, species: number, x: number, y: number, gen: number, motherSlot: number, motherId: number, fatherId: number): void {
  const L = world.life;
  L.id[s] = world.nextOrgId++;
  L.species[s] = species;
  L.x[s] = x;
  L.y[s] = y;
  L.tx[s] = x;
  L.ty[s] = y;
  L.energy[s] = L.emax[s] * 0.5;
  L.water[s] = 80;
  L.health[s] = 100;
  L.age[s] = 0;
  L.sex[s] = world.rng.next() < 0.5 ? 0 : 1;
  L.act[s] = Act.Idle;
  L.target[s] = -1;
  L.targetId[s] = 0;
  L.motherSlot[s] = motherSlot;
  L.motherId[s] = motherId;
  L.fatherId[s] = fatherId;
  L.gen[s] = gen;
  L.sireId[s] = 0;
  L.gest[s] = 0;
  L.cool[s] = 0;
  L.rest[s] = 0;
  L.prefer[s] = 0;
  L.timer[s] = 0;
  L.parasites[s] = 0;
  L.seeds[s] = 0;
  L.forage[s] = 0;
  L.hunt[s] = 0;
  L.wary[s] = 0;
  L.memX[s] = 0;
  L.memY[s] = 0;
  L.sireSp[s] = 0;
  L.mate.fill(0, s * GENES, s * GENES + GENES);
}

// -------------------------------------------------------------- helpers ---

function walkable(world: World, x: number, y: number): boolean {
  const size = world.size;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const w = world.stat.water[(y | 0) * size + (x | 0)];
  return w === Water.Land || w === Water.River;
}

function census(world: World, species: number): number[] {
  let d = world.census.deaths.get(species);
  if (!d) world.census.deaths.set(species, (d = [0, 0, 0, 0, 0, 0, 0]));
  return d;
}

/** Everything within `r` cells of (cx, cy) dies in the lava. Returns how many died. */
export function lavaKill(world: World, cx: number, cy: number, r: number): number {
  const L = world.life;
  let n = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const dx = L.x[s] - cx;
    const dy = L.y[s] - cy;
    if (dx * dx + dy * dy <= r * r) {
      kill(world, s, Death.Fire, false);
      n++;
    }
  }
  return n;
}

function kill(world: World, s: number, cause: Death, leaveCarcass: boolean): void {
  const L = world.life;
  census(world, L.species[s])[cause]++;
  if (leaveCarcass) {
    const i = (L.y[s] | 0) * world.size + (L.x[s] | 0);
    const units = Math.round((60 * L.mass[s] + L.energy[s] * 0.3) / CARRION_ENERGY);
    const c = world.carrion[i] + units;
    world.carrion[i] = c > 255 ? 255 : c;
  }
  L.release(s);
}

/** Step toward a point. Returns 1 on arrival, -1 if blocked by water, else 0. */
function moveToward(world: World, s: number, tx: number, ty: number, speed: number): number {
  const L = world.life;
  const x = L.x[s];
  const y = L.y[s];
  let dx = tx - x;
  let dy = ty - y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d < 0.05) return 1;
  const size = world.size;
  const i = (y | 0) * size + (x | 0);
  const stat = world.stat;
  // Slopes and river crossings slow everything down.
  let v = speed / (1 + stat.slope[i] * 2.5);
  if (stat.water[i] === Water.River) v *= 0.6;
  const stepLen = d < v ? d : v;
  dx /= d;
  dy /= d;
  let nx = x + dx * stepLen;
  let ny = y + dy * stepLen;
  if (!walkable(world, nx, ny)) {
    // Try to slip round the obstacle either side.
    const c = 0.5;
    const sn = 0.866;
    const lx = x + (dx * c - dy * sn) * stepLen;
    const ly = y + (dx * sn + dy * c) * stepLen;
    const rx = x + (dx * c + dy * sn) * stepLen;
    const ry = y + (-dx * sn + dy * c) * stepLen;
    const leftFirst = ((s + world.tick) & 1) === 0;
    if (leftFirst && walkable(world, lx, ly)) {
      nx = lx;
      ny = ly;
    } else if (walkable(world, rx, ry)) {
      nx = rx;
      ny = ry;
    } else if (!leftFirst && walkable(world, lx, ly)) {
      nx = lx;
      ny = ly;
    } else return -1;
  }
  const frac = speed / L.speed[s];
  L.energy[s] -= stepLen * 0.02 * L.basal[s] * 22 * (0.5 + 1.5 * frac * frac);
  // Plant-eaters carry seeds onto bare ground, and leave dung behind.
  const ni = (ny | 0) * size + (nx | 0);
  if (ni !== i && L.seeds[s] > 0) {
    if (world.vegetation[ni] === 0 && stat.water[ni] === Water.Land && world.rng.next() < 0.04 && capacity(stat, ni, world.moisture[ni], world.soil[ni]) > 30) {
      world.vegetation[ni] = 3;
    } else if (world.rng.next() < 0.01 && world.soil[ni] < 255) world.soil[ni]++;
  }
  L.x[s] = nx;
  L.y[s] = ny;
  return stepLen >= d ? 1 : 0;
}

/** Vegetation units a body of this mass can crop per tick from a sward of density v. Big bodies need taller growth. */
export function grazeRate(mass: number, v: number): number {
  const reach = mass <= 0.5 ? 0 : mass >= 1.5 ? 1 : mass - 0.5;
  const u = usableVeg(reach, v);
  const half = GRAZE_HALF + 70 * reach * reach;
  return GRAZE_RATE * Math.pow(mass, 0.75) * ((u * u) / (u * u + half * half));
}

/**
 * How much of a cell's vegetation an animal can actually get at. Small animals
 * feed on low growth, which thins out under a closed canopy; tall animals
 * (reach → 1) can browse the canopy itself. This is what lets small grazers
 * and large browsers share a landscape instead of one starving out the other.
 */
function usableVeg(reach: number, v: number): number {
  const under = v <= 110 ? v : v >= 165 ? 0 : 110 - (v - 110) * 2;
  return under + (v - under) * reach;
}

function wanderTarget(world: World, s: number, reach: number): void {
  const L = world.life;
  for (let k = 0; k < 4; k++) {
    const a = world.rng.next() * TAU;
    const r = reach * (0.4 + 0.6 * world.rng.next());
    const tx = L.x[s] + Math.cos(a) * r;
    const ty = L.y[s] + Math.sin(a) * r;
    if (walkable(world, tx, ty)) {
      L.tx[s] = tx;
      L.ty[s] = ty;
      L.act[s] = Act.Wander;
      return;
    }
  }
  L.act[s] = Act.Rest;
}

/** Rebuild the coarse maps animals use to sense distant food and prey. */
export function refreshMaps(world: World, food: boolean): void {
  const { cache, size, stat, life: L } = world;
  const blocks = cache.blocks;
  if (food) {
    const sum = new Float32Array(blocks * blocks);
    const low = new Float32Array(blocks * blocks);
    const cnt = new Uint16Array(blocks * blocks);
    for (let k = 0; k < stat.land.length; k++) {
      const i = stat.land[k];
      const b = (((i / size) | 0) >> 4) * blocks + ((i % size) >> 4);
      const v = world.vegetation[i];
      sum[b] += v;
      low[b] += usableVeg(0, v);
      cnt[b]++;
    }
    for (let b = 0; b < sum.length; b++) {
      cache.foodMap[b] = cnt[b] > 20 ? sum[b] / cnt[b] : 0;
      cache.lowFoodMap[b] = cnt[b] > 20 ? low[b] / cnt[b] : 0;
    }
  }
  cache.preyMap.fill(0);
  for (const m of cache.maleMap.values()) m.fill(0);
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const b = ((L.y[s] | 0) >> 4) * blocks + ((L.x[s] | 0) >> 4);
    if (L.plantEff[s] >= 0.4) cache.preyMap[b] += L.mass[s];
    if (L.sex[s] === 1 && L.age[s] >= L.maturity[s]) {
      let m = cache.maleMap.get(L.species[s]);
      if (!m) cache.maleMap.set(L.species[s], (m = new Uint16Array(blocks * blocks)));
      m[b]++;
    }
  }
}

function giveBirth(world: World, m: number): void {
  const L = world.life;
  const o = m * GENES;
  const emax = L.emax[m];
  let n = 1 + Math.round((L.genome[o + Gene.Fertility] / 255) * 5);
  // Many young means each starts small; the mother can only give what she has.
  let each = (emax * 0.5) / Math.pow(n, 0.85);
  while (n > 0 && (n * each) / 0.85 > L.energy[m] - emax * 0.15) {
    n--;
    if (n > 0) each = (emax * 0.5) / Math.pow(n, 0.85);
  }
  // Devoted parents breed less often.
  L.cool[m] = Math.min(65535, Math.round(L.lifespan[m] * (0.06 + 0.14 * (L.genome[o + Gene.Care] / 255))));
  if (n === 0) return;
  L.energy[m] -= (n * each) / 0.85;
  const rng = world.rng;
  const motherSp = L.species[m];
  const sireSp = L.sireSp[m] || motherSp;
  const crossed = sireSp !== motherSp;
  // Young of two clearly different kinds belong to a hybrid kind of their own; a cross between
  // close sister kinds simply carries genes back into the mother's kind.
  const distinct = crossed && geneticDistance(L.genome, m * GENES, L.mate, m * GENES) >= HYBRID_DISTINCT;
  const species = distinct ? hybridSpecies(world, motherSp, sireSp, m) : motherSp;
  let born = 0;
  for (let c = 0; c < n; c++) {
    // Mismatched genomes often fail to develop: hybrids are born in smaller numbers.
    if (crossed && rng.next() < 0.4) continue;
    const s = L.alloc(MAX_ORGANISMS);
    if (s < 0) break;
    // `alloc` may have grown the arrays, so index them afresh.
    const G = L.genome;
    const M = L.mate;
    const so = s * GENES;
    const mo = m * GENES;
    // Each gene comes from one parent or the other…
    for (let g = 0; g < GENES; g++) G[so + g] = rng.next() < 0.5 ? G[mo + g] : M[mo + g];
    // …copied with occasional errors. Most are small; now and then one is large.
    const rate = 0.008 + 0.07 * (G[so + Gene.Mutability] / 255);
    for (let g = 0; g <= Gene.Crest; g++) {
      if (rng.next() >= rate) continue;
      const delta = rng.next() < 0.07 ? (rng.next() - 0.5) * 110 : (rng.next() + rng.next() + rng.next() - 1.5) * 16;
      const v = Math.round(G[so + g] + delta);
      G[so + g] = v < 0 ? 0 : v > 255 ? 255 : v;
      world.census.mutations++;
    }
    L.derive(s);
    initOrganism(world, s, species, L.x[m] + rng.range(-0.6, 0.6), L.y[m] + rng.range(-0.6, 0.6), L.gen[m] + 1, m, L.id[m], L.sireId[m]);
    if (!walkable(world, L.x[s], L.y[s])) {
      L.x[s] = L.x[m];
      L.y[s] = L.y[m];
    }
    // Young start with a share of what their mother knows, more if they are quick learners.
    const learn = G[so + Gene.Learning] / 255;
    L.forage[s] = Math.round(L.forage[m] * 0.45 * learn);
    L.hunt[s] = Math.round(L.hunt[m] * 0.45 * learn);
    L.memX[s] = L.memX[m];
    L.memY[s] = L.memY[m];
    L.energy[s] = Math.min(L.emax[s], each);
    born++;
  }
  if (crossed) world.census.hybrids += born;
  world.census.births.set(species, (world.census.births.get(species) ?? 0) + born);
}

/** Parents at least this far apart (geneticDistance) found a hybrid kind; closer crosses merge back. */
export const HYBRID_DISTINCT = 14;

/** The hybrid kind for a cross of two species, created the first time such young are born. */
function hybridSpecies(world: World, a: number, b: number, mother: number): number {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const existing = world.species.find((sp) => sp.hybridOf && sp.hybridOf[0] === lo && sp.hybridOf[1] === hi && sp.extinctTick === null);
  if (existing) return existing.id;
  // No room for another kind: the young are raised as their mother's kind.
  if (world.species.filter((sp) => sp.extinctTick === null).length >= MAX_LIVING_SPECIES) return a;
  const A = world.species.find((sp) => sp.id === a)!;
  const B = world.species.find((sp) => sp.id === b)!;
  const L = world.life;
  const genome = Array.from({ length: GENES }, (_, g) => Math.round((L.genome[mother * GENES + g] + L.mate[mother * GENES + g]) / 2));
  // A portmanteau of the parents' names.
  const name = A.name.slice(0, Math.ceil(A.name.length / 2)) + B.name.slice(Math.floor(B.name.length / 2)).toLowerCase();
  const info = newSpecies(world, name, genome, a);
  info.hybridOf = [lo, hi];
  world.events.push({
    tick: world.tick,
    type: 'hybrid',
    significance: 4,
    title: `A cross between the ${A.name} and the ${B.name} is born: the ${info.name}`,
    detail: { species: info.id, parents: [a, b], kind: describeGenome(genome) },
    refKind: 'species',
    refId: info.id,
    x: Math.round(L.x[mother]),
    y: Math.round(L.y[mother]),
  });
  return info.id;
}

/** Register a new kind of creature. */
function newSpecies(world: World, name: string, founder: number[], parent: number | null): SpeciesInfo {
  const names = new Set(world.species.map((sp) => sp.name));
  while (names.has(name)) name = inventName(() => world.rng.next());
  const id = world.species.reduce((m, sp) => Math.max(m, sp.id), 0) + 1;
  const info: SpeciesInfo = { id, name, founder, originTick: world.tick, parent, extinctTick: null, peak: 0, markPop: 0, markTick: world.tick };
  world.species.push(info);
  return info;
}

/** Most kinds alive at once; beyond this, new lineages wait for room. */
export const MAX_LIVING_SPECIES = 48;
/** How far a population's average genome must move from its kind's founding genome to count as a new kind. */
export const SPECIATION_MEAN = 5;
/** …or how far any single trait must move. */
export const SPECIATION_TRAIT = 26;
/** Regions per side used to find isolated populations. */
const REGIONS = 6;

/** How far an average genome has moved from a founder: mean over functional genes, and the largest single move. */
function divergence(mean: ArrayLike<number>, mo: number, founder: number[]): { avg: number; max: number; gene: number } {
  let sum = 0;
  let max = -1;
  let gene: number = FUNCTIONAL_GENES[0];
  for (const g of FUNCTIONAL_GENES) {
    const d = Math.abs(mean[mo + g] - founder[g]);
    sum += d;
    if (d > max) {
      max = d;
      gene = g;
    }
  }
  return { avg: sum / FUNCTIONAL_GENES.length, max, gene };
}
const diverged = (d: { avg: number; max: number }) => d.avg >= SPECIATION_MEAN || d.max >= SPECIATION_TRAIT;

/**
 * Speciation, from populations rather than individuals, so it reflects real change and not noise:
 *  - if a whole kind has moved far from its founding genome, it has evolved into a new kind;
 *  - otherwise, if the kind's population in one region has moved far on its own (isolated by
 *    distance, climate or terrain), that population splits off as a new kind.
 */
function speciate(world: World, pops: Map<number, number>): void {
  const L = world.life;
  const size = world.size;
  let living = 0;
  for (const sp of world.species) if (sp.extinctTick === null && (pops.get(sp.id) ?? 0) > 0) living++;
  const index = new Map<number, number>();
  // Only established kinds split: a sizeable population, half a year or more old.
  const candidates = world.species.filter((sp) => sp.extinctTick === null && (pops.get(sp.id) ?? 0) >= 120 && world.tick - sp.originTick >= TICKS_PER_DAY * 50);
  if (!candidates.length) return;
  candidates.forEach((sp, k) => index.set(sp.id, k));
  const RR = REGIONS * REGIONS;
  const sums = new Float64Array(candidates.length * (RR + 1) * GENES);
  const counts = new Uint32Array(candidates.length * (RR + 1));
  const regionOf = (s: number) => Math.min(REGIONS - 1, ((L.y[s] * REGIONS) / size) | 0) * REGIONS + Math.min(REGIONS - 1, ((L.x[s] * REGIONS) / size) | 0);
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const k = index.get(L.species[s]);
    if (k === undefined) continue;
    const r = regionOf(s);
    for (const slot of [k * (RR + 1) + r, k * (RR + 1) + RR]) {
      counts[slot]++;
      const so = slot * GENES;
      const go = s * GENES;
      for (let g = 0; g < GENES; g++) sums[so + g] += L.genome[go + g];
    }
  }
  const meanOf = (slot: number) => {
    const m = new Array<number>(GENES);
    for (let g = 0; g < GENES; g++) m[g] = Math.round(sums[slot * GENES + g] / counts[slot]);
    return m;
  };

  for (const sp of candidates) {
    if (living >= MAX_LIVING_SPECIES) return;
    const k = index.get(sp.id)!;
    const pop = counts[k * (RR + 1) + RR];
    // ---- The whole kind has changed ----
    const whole = meanOf(k * (RR + 1) + RR);
    const dWhole = divergence(whole, 0, sp.founder);
    if (diverged(dWhole)) {
      const info = newSpecies(world, inventName(() => world.rng.next()), whole, sp.id);
      for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.species[s] === sp.id) L.species[s] = info.id;
      info.peak = info.markPop = pop;
      pops.set(info.id, pop);
      pops.set(sp.id, 0);
      announce(world, 'evolution', `The ${sp.name} have evolved into a new kind: the ${info.name}`, sp, info, whole, dWhole, pop, sp.founder);
      continue; // the old kind is now gone; lifeDaily records its end
    }
    // ---- One isolated population has changed ----
    let best = -1;
    let bestScore = 0;
    let bestD = dWhole;
    for (let r = 0; r < RR; r++) {
      const slot = k * (RR + 1) + r;
      if (counts[slot] < 40 || counts[slot] > pop * 0.85) continue;
      const d = divergence(sums.subarray(slot * GENES, slot * GENES + GENES).map((v) => v / counts[slot]), 0, sp.founder);
      const score = d.avg / SPECIATION_MEAN + d.max / SPECIATION_TRAIT;
      if (diverged(d) && score > bestScore) {
        bestScore = score;
        best = r;
        bestD = d;
      }
    }
    if (best < 0) continue;
    const local = meanOf(k * (RR + 1) + best);
    // Members of that region that are nearer the local type than the founding one.
    const group: number[] = [];
    for (let s = 0; s < L.count; s++) {
      if (L.id[s] === 0 || L.species[s] !== sp.id || regionOf(s) !== best) continue;
      if (geneticDistance(L.genome, s * GENES, local, 0) <= geneticDistance(L.genome, s * GENES, sp.founder, 0)) group.push(s);
    }
    if (group.length < 40) continue;
    const info = newSpecies(world, inventName(() => world.rng.next()), local, sp.id);
    for (const s of group) L.species[s] = info.id;
    info.peak = info.markPop = group.length;
    pops.set(info.id, group.length);
    pops.set(sp.id, pop - group.length);
    living++;
    announce(world, 'speciation', `A new kind has arisen from the ${sp.name}: the ${info.name}`, sp, info, local, bestD, group.length, sp.founder);
    return; // one split at a time; others can follow at the next check
  }
}

function announce(world: World, type: string, title: string, parent: SpeciesInfo, info: SpeciesInfo, genome: number[], d: { avg: number; max: number; gene: number }, members: number, founder: number[]): void {
  const L = world.life;
  let x = 0;
  let y = 0;
  let n = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] !== 0 && L.species[s] === info.id) {
      x += L.x[s];
      y += L.y[s];
      n++;
    }
  }
  x = n ? Math.round(x / n) : 0;
  y = n ? Math.round(y / n) : 0;
  const up = genome[d.gene] > founder[d.gene];
  world.events.push({
    tick: world.tick,
    type,
    significance: 4,
    title,
    detail: {
      species: info.id,
      parent: parent.id,
      kind: describeGenome(genome),
      members,
      trait: `${up ? 'more' : 'less'} ${GENE_LABELS[d.gene] ?? 'different'}`,
      divergence: +d.avg.toFixed(1),
      centre: regionName(world, Math.min(world.size - 1, Math.max(0, x)), Math.min(world.size - 1, Math.max(0, y))),
    },
    refKind: 'species',
    refId: info.id,
    x,
    y,
  });
}

const GENE_LABELS: Record<number, string> = {
  [Gene.Size]: 'size',
  [Gene.Speed]: 'speed',
  [Gene.Sense]: 'keen senses',
  [Gene.Diet]: 'meat in the diet',
  [Gene.Fertility]: 'young per litter',
  [Gene.Care]: 'parental care',
  [Gene.Thermal]: 'love of warmth',
  [Gene.Aggression]: 'aggression',
  [Gene.Social]: 'herding',
  [Gene.Lifespan]: 'longevity',
  [Gene.Thrift]: 'water economy',
  [Gene.Caution]: 'caution',
  [Gene.Mutability]: 'mutability',
  [Gene.Learning]: 'learning',
  [Gene.Choosiness]: 'choosiness',
  [Gene.Armor]: 'armour',
};

// ---------------------------------------------------------------- think ---

function think(world: World, s: number): void {
  const L = world.life;
  const { stat, size, cache, rng } = world;
  const x = L.x[s];
  const y = L.y[s];
  const cx = x | 0;
  const cy = y | 0;
  const i = cy * size + cx;
  const o = s * GENES;
  const g = L.genome;
  const emax = L.emax[s];
  const ef = L.energy[s] / emax;
  const sense = L.sense[s];
  const sense2 = sense * sense;
  const sp = L.species[s];
  const mass = L.mass[s];
  const aggr = g[o + Gene.Aggression] / 255;
  const adult = L.age[s] >= L.maturity[s];
  const meat = L.meatEff[s];
  const plant = L.plantEff[s];
  const wantPrey = meat > 0.3 && L.rest[s] === 0 && ef < (plant < 0.3 ? 0.6 : 0.4);
  const preyLimit = mass * (0.6 + 1.2 * aggr);
  const pref = L.prefer[s];
  const female = L.sex[s] === 0;
  const fertile = adult && female && L.gest[s] === 0 && L.cool[s] === 0 && ef > 0.72 && L.health[s] > 50;

  // ---- Look around ----
  let threat = -1;
  let threatD = 1e9;
  let prey = -1;
  let preyD = 1e9;
  let mate = -1;
  let mateD = 1e9;
  let kin = 0;
  let kinAdults = 0;
  let kx = 0;
  let ky = 0;
  let scanned = 0;
  const nb = cache.nb;
  const r = Math.ceil((fertile ? sense * 2.5 : sense) / BUCKET);
  const bx = cx >> 2;
  const by = cy >> 2;
  const y0 = by - r < 0 ? 0 : by - r;
  const y1 = by + r >= nb ? nb - 1 : by + r;
  const x0 = bx - r < 0 ? 0 : bx - r;
  const x1 = bx + r >= nb ? nb - 1 : bx + r;
  scan: for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      for (let t = cache.head[yy * nb + xx]; t >= 0; t = L.next[t]) {
        if (t === s) continue;
        const dx = L.x[t] - x;
        const dy = L.y[t] - y;
        const d2 = dx * dx + dy * dy;
        if (d2 > sense2) {
          // Calls and scent carry further than sight: a female ready to breed can find a distant male.
          if (fertile && d2 < mateD && d2 <= sense2 * 6.25 && L.species[t] === sp && L.sex[t] === 1 && L.age[t] >= L.maturity[t] && L.cool[t] === 0 && L.energy[t] > L.emax[t] * 0.4) {
            mate = t;
            mateD = d2;
          }
          continue;
        }
        if (L.species[t] === sp) {
          kin++;
          if (L.age[t] >= L.maturity[t]) kinAdults++;
          kx += dx;
          ky += dy;
          if (fertile && L.sex[t] === 1 && d2 < mateD && L.age[t] >= L.maturity[t] && L.cool[t] === 0 && L.energy[t] > L.emax[t] * 0.4) {
            mate = t;
            mateD = d2;
          }
          // Parasites pass between close neighbours.
          if (d2 < 2.25 && L.parasites[t] > L.parasites[s] + 20 && rng.next() < 0.03) L.parasites[s] += 5;
        } else {
          // A different kind, but perhaps close enough to breed with: how close depends on her choosiness.
          if (fertile && L.sex[t] === 1 && d2 < mateD && L.age[t] >= L.maturity[t] && L.cool[t] === 0 && L.energy[t] > L.emax[t] * 0.4) {
            const tolerance = 4 + 26 * (1 - g[o + Gene.Choosiness] / 255);
            if (geneticDistance(g, o, L.genome, t * GENES) < tolerance) {
              mate = t;
              mateD = d2 * 1.5; // her own kind is still preferred when one is about
            }
          }
          // A hunter on the chase is alarming from afar; one merely passing by only when close.
          if (L.meatEff[t] > 0.3 && L.mass[t] * (0.6 + 1.2 * (L.genome[t * GENES + Gene.Aggression] / 255)) >= mass) {
            const alarm = L.act[t] === Act.Hunt ? d2 : d2 * 4;
            if (alarm < threatD) {
              threat = t;
              threatD = alarm;
            }
          }
          if (wantPrey && L.mass[t] <= preyLimit) {
            // A hunter singles out the young and the weak rather than simply the nearest.
            const easy = L.age[t] < L.maturity[t] || L.health[t] < 60 || L.energy[t] < L.emax[t] * 0.3;
            let cost = easy ? d2 * 0.35 : d2;
            // …and looks first for the kind it has learned to catch, so rarer prey are often passed over.
            if (pref !== 0 && L.species[t] !== pref) cost *= 3;
            if (cost < preyD) {
              prey = t;
              preyD = cost;
            }
          }
        }
        if (++scanned >= 48) break scan;
      }
    }
  }
  // Crowding breeds parasites.
  if (kin > 8 && L.parasites[s] < 10 && rng.next() < 0.004) L.parasites[s] = 10;

  // ---- Decide ----
  // Desperate animals take risks: thirst and hunger shrink the distance at which they bolt.
  const desperate = L.water[s] < 22 || ef < 0.25;
  // A creature that has survived an attack keeps its distance for a long time afterwards.
  const caution = sense * (0.35 + 0.65 * (g[o + Gene.Caution] / 255)) * (1 + 0.7 * (L.wary[s] / 255)) * (desperate ? 0.35 : 1);
  if (threat >= 0 && threatD < caution * caution) {
    const ddx = L.x[threat] - x;
    const ddy = L.y[threat] - y;
    const d = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
    let fx = x - ((L.x[threat] - x) / d) * 8;
    let fy = y - ((L.y[threat] - y) / d) * 8;
    if (!walkable(world, fx, fy)) {
      // Cornered: break sideways.
      fx = x - ((L.y[threat] - y) / d) * 6 * (rng.next() < 0.5 ? 1 : -1);
      fy = y + ((L.x[threat] - x) / d) * 6 * (rng.next() < 0.5 ? 1 : -1);
    }
    L.tx[s] = fx;
    L.ty[s] = fy;
    L.act[s] = Act.Flee;
    return;
  }

  const act = L.act[s];
  if (act === Act.Hunt && ef > 0.08) return; // committed to the chase
  if (act === Act.Drink && L.water[s] < 95) return;

  const water = L.water[s];
  const needWater = water < 22 ? 2 : water < 50 ? 1 : 0;
  // Plant-eaters feed most of the day; hunters only bother when hungry.
  const needFood = ef < 0.25 ? 2 : ef < (plant > 0.3 ? 0.8 : 0.6) ? 1 : 0;

  if (needWater === 2 || (needWater === 1 && needFood < 2)) {
    L.act[s] = stat.waterDist[i] <= 1 || world.moisture[i] > 215 ? Act.Drink : Act.SeekWater;
    return;
  }

  if (needFood > 0) {
    let poorPatch = -1;
    // Carrion close by?
    if (meat > 0.15) {
      let best = -1;
      let bestC = 0;
      for (let dy = -4; dy <= 4; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= size) continue;
        for (let dx = -4; dx <= 4; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= size) continue;
          const c = world.carrion[yy * size + xx];
          if (c > bestC) {
            bestC = c;
            best = yy * size + xx;
          }
        }
      }
      if (best >= 0) {
        L.tx[s] = (best % size) + 0.5;
        L.ty[s] = ((best / size) | 0) + 0.5;
        L.act[s] = Act.Scavenge;
        return;
      }
    }
    if (prey >= 0) {
      L.target[s] = prey;
      L.targetId[s] = L.id[prey];
      L.timer[s] = 0;
      L.act[s] = Act.Hunt;
      return;
    }
    if (plant > 0.15) {
      // Already feeding on a patch that pays: stay on it rather than chasing slightly greener grass.
      if (act === Act.Graze && grazeRate(mass, world.vegetation[i]) * VEG_ENERGY * plant > L.basal[s] * 1.15) {
        const ddx = L.tx[s] - x;
        const ddy = L.ty[s] - y;
        if (ddx * ddx + ddy * ddy < 0.3) return;
      }
      const reach = mass <= 0.5 ? 0 : mass >= 1.5 ? 1 : mass - 0.5;
      let best = -1;
      let bestScore = 30;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= size) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= size) continue;
          const j = yy * size + xx;
          if (stat.water[j] !== Water.Land) continue;
          const score = usableVeg(reach, world.vegetation[j]) - (dx * dx + dy * dy) * 3;
          if (score > bestScore) {
            bestScore = score;
            best = j;
          }
        }
      }
      // Graze only where it pays; otherwise remember the best poor patch and look further afield first.
      if (best >= 0 && grazeRate(mass, world.vegetation[best]) * VEG_ENERGY * plant > L.basal[s] * 1.15) {
        L.tx[s] = (best % size) + 0.5;
        L.ty[s] = ((best / size) | 0) + 0.5;
        L.act[s] = Act.Graze;
        return;
      }
      poorPatch = best;
    }
    // Nothing in reach: head for the most promising neighbouring region.
    if (act === Act.SeekFood) return;
    if (plant < 0.2) {
      // A hunter with nothing in sight simply ranges widely; scarce prey is hard to find.
      wanderTarget(world, s, 14);
      if (L.act[s] === Act.Wander) L.act[s] = Act.SeekFood;
      return;
    }
    const blocks = cache.blocks;
    const bbx = cx >> 4;
    const bby = cy >> 4;
    const opt = -5 + 40 * (g[o + Gene.Thermal] / 255);
    const foodReach = mass <= 0.5 ? 0 : mass >= 1.5 ? 1 : mass - 0.5;
    let bestB = -1;
    let bestV = -1e9;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = bby + dy;
      if (yy < 0 || yy >= blocks) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = bbx + dx;
        if (xx < 0 || xx >= blocks) continue;
        const b = yy * blocks + xx;
        const centre = Math.min(size - 1, yy * BLOCK + 8) * size + Math.min(size - 1, xx * BLOCK + 8);
        if (stat.water[centre] === Water.Ocean) continue;
        const v = plant * (cache.lowFoodMap[b] + (cache.foodMap[b] - cache.lowFoodMap[b]) * foodReach) - Math.abs(stat.baseTemp[centre] + cache.tOffset - opt) * 1.5 + rng.next() * 12;
        if (v > bestV) {
          bestV = v;
          bestB = b;
        }
      }
    }
    if (poorPatch >= 0 && (bestB < 0 || bestB === bby * blocks + bbx)) {
      // Nowhere better within reach: make do with what is here.
      L.tx[s] = (poorPatch % size) + 0.5;
      L.ty[s] = ((poorPatch / size) | 0) + 0.5;
      L.act[s] = Act.Graze;
      return;
    }
    if (bestB >= 0) {
      const tx = (bestB % blocks) * BLOCK + 3 + rng.next() * 10;
      const ty = ((bestB / blocks) | 0) * BLOCK + 3 + rng.next() * 10;
      if (walkable(world, tx, ty)) {
        L.tx[s] = tx;
        L.ty[s] = ty;
        L.act[s] = Act.SeekFood;
        return;
      }
    }
    wanderTarget(world, s, 8);
    return;
  }

  // ---- Too hot or too cold here: drift toward a kinder climate (north, south, uphill or down) ----
  {
    const opt = -5 + 40 * (g[o + Gene.Thermal] / 255);
    const here = Math.abs(stat.baseTemp[i] + cache.tOffset - opt);
    if (here > 12 && act !== Act.Wander) {
      let bestD = here - 1;
      let bx = -1;
      let by = -1;
      for (let k = 0; k < 8; k++) {
        const tx = x + DIRX[k] * 7;
        const ty = y + DIRY[k] * 7;
        if (!walkable(world, tx, ty)) continue;
        const d = Math.abs(stat.baseTemp[(ty | 0) * size + (tx | 0)] + cache.tOffset - opt);
        if (d < bestD) {
          bestD = d;
          bx = tx;
          by = ty;
        }
      }
      if (bx >= 0) {
        L.tx[s] = bx;
        L.ty[s] = by;
        L.act[s] = Act.Wander;
        return;
      }
    }
  }

  // ---- Comfortable: family, courtship, company ----
  if (!adult && L.motherId[s] !== 0) {
    const m = L.motherSlot[s];
    if (m >= 0 && L.id[m] === L.motherId[s] && g[o + Gene.Care] > 50 && L.age[s] < L.maturity[s] * 0.7) {
      L.act[s] = Act.Follow;
      return;
    }
  }
  // Hunters hold territories: where too many adults already share the ground, none breed.
  if (mate >= 0 && !(meat > 0.5 && kinAdults > 2 + Math.round((g[o + Gene.Social] / 255) * 6))) {
    L.target[s] = mate;
    L.targetId[s] = L.id[mate];
    L.act[s] = Act.SeekMate;
    return;
  }
  if (ef < 0.92 && plant > 0.3 && grazeRate(mass, world.vegetation[i]) * VEG_ENERGY * plant > L.basal[s]) {
    L.tx[s] = x;
    L.ty[s] = y;
    L.act[s] = Act.Graze;
    return;
  }
  if (kin > 0 && g[o + Gene.Social] > 100) {
    const hx = kx / kin;
    const hy = ky / kin;
    if (hx * hx + hy * hy > 9 && walkable(world, x + hx, y + hy)) {
      L.tx[s] = x + hx * 0.7;
      L.ty[s] = y + hy * 0.7;
      L.act[s] = Act.Wander;
      return;
    }
  }
  if (act === Act.Wander) return;
  // Ready to breed but alone: range further to find a partner.
  if (fertile && mate < 0) {
    const males = cache.maleMap.get(sp);
    if (males) {
      const blocks = cache.blocks;
      const bbx = cx >> 4;
      const bby = cy >> 4;
      let bestB = -1;
      let bestN = 0;
      for (let dy = -4; dy <= 4; dy++) {
        const yy = bby + dy;
        if (yy < 0 || yy >= blocks) continue;
        for (let dx = -4; dx <= 4; dx++) {
          const xx = bbx + dx;
          if (xx < 0 || xx >= blocks) continue;
          const score = males[yy * blocks + xx] / (1 + Math.abs(dx) + Math.abs(dy));
          if (score > bestN) {
            bestN = score;
            bestB = yy * blocks + xx;
          }
        }
      }
      if (bestB >= 0) {
        const tx = (bestB % blocks) * BLOCK + 4 + rng.next() * 8;
        const ty = ((bestB / blocks) | 0) * BLOCK + 4 + rng.next() * 8;
        if (walkable(world, tx, ty)) {
          L.tx[s] = tx;
          L.ty[s] = ty;
          L.act[s] = Act.Wander;
          return;
        }
      }
    }
    wanderTarget(world, s, 14);
    return;
  }
  if (rng.next() < 0.25) wanderTarget(world, s, 5);
  else L.act[s] = Act.Rest;
}

// ----------------------------------------------------------------- tick ---

/** One tick of life for every creature. */
export function lifeStep(world: World): void {
  const L = world.life;
  if (L.alive === 0) return;
  const { stat, size, cache, rng } = world;
  const tick = world.tick;
  const date = worldDate(tick);
  const tSeason = seasonalOffset(date.yearPhase);
  const tOff = tSeason + 4 * Math.sin(TAU * (date.dayPhase - 0.25));
  cache.tOffset = tSeason;

  // Spatial hash.
  const head = cache.head;
  const nb = cache.nb;
  head.fill(-1);
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const b = ((L.y[s] | 0) >> 2) * nb + ((L.x[s] | 0) >> 2);
    L.next[s] = head[b];
    head[b] = s;
  }
  if (tick % 48 === 0) refreshMaps(world, false);

  const count = L.count;
  for (let s = 0; s < count; s++) {
    if (L.id[s] === 0) continue;
    const o = s * GENES;
    const g = L.genome;
    const i = (L.y[s] | 0) * size + (L.x[s] | 0);
    const emax = L.emax[s];
    const young = L.age[s] < L.maturity[s];

    // ---- Body ----
    L.age[s]++;
    const temp = stat.baseTemp[i] + tOff;
    // Comfort is judged on the day's average temperature; nights and noons are ridden out.
    const off = Math.abs(stat.baseTemp[i] + tSeason - (-5 + 40 * (g[o + Gene.Thermal] / 255))) - 10;
    let burn = L.basal[s] * (young ? 0.6 : 1) * (1 + L.parasites[s] * 0.003) * (L.act[s] === Act.Rest ? 0.75 : 1);
    if (off > 0) burn += L.basal[s] * off * 0.1; // shivering or panting
    L.energy[s] -= burn;
    L.water[s] -= 0.25 * (1.3 - 0.8 * (g[o + Gene.Thrift] / 255)) * (temp > 20 ? 1 + (temp - 20) * 0.04 : 1);

    let cause = -1;
    let hp = L.health[s];
    if (L.energy[s] <= 0) {
      L.energy[s] = 0;
      hp -= 0.25;
      cause = Death.Starvation;
    }
    if (L.water[s] <= 0) {
      L.water[s] = 0;
      hp -= 0.5;
      cause = Death.Thirst;
    }
    if (off > 12) {
      hp -= (off - 12) * 0.03;
      if (cause < 0) cause = Death.Exposure;
    }
    if (L.age[s] > L.lifespan[s]) {
      hp -= 0.3;
      if (cause < 0) cause = Death.Age;
    }
    if (world.burnFlag[i]) {
      hp -= 8;
      cause = Death.Fire;
    }
    if (L.parasites[s] > 200) {
      hp -= 0.05;
      if (cause < 0) cause = Death.Disease;
    }
    if (cause < 0 && hp < 100 && L.energy[s] > emax * 0.5 && L.water[s] > 30) hp += 0.05;
    if (hp <= 0) {
      kill(world, s, cause < 0 ? Death.Disease : (cause as Death), true);
      continue;
    }
    L.health[s] = hp > 100 ? 100 : hp;

    if (L.cool[s] > 0) L.cool[s]--;
    if (L.rest[s] > 0) L.rest[s]--;
    if (L.seeds[s] > 0) L.seeds[s]--;
    if (L.gest[s] > 0 && --L.gest[s] === 0) giveBirth(world, s);

    // Slow processes, once a day per creature.
    if ((L.age[s] + s) % TICKS_PER_DAY === 0 && L.parasites[s] > 0) {
      const p = L.parasites[s];
      L.energy[s] -= (p / 255) * 0.06 * emax;
      if (L.health[s] > 80 && L.energy[s] > emax * 0.7) L.parasites[s] = p > 3 ? p - 3 : 0; // a well-fed body fights them off
      else if (p < 255 && rng.next() < 0.4) L.parasites[s] = p + 1;
    }
    if ((L.age[s] + s) % TICKS_PER_DAY === 0 && L.wary[s] > 0) L.wary[s] = L.wary[s] > 4 ? L.wary[s] - 4 : 0; // fear fades

    // ---- Mind ----
    if ((tick + s) % 3 === 0 || L.act[s] === Act.Idle) think(world, s);

    // ---- Action ----
    const pace = L.speed[s] * 0.45;
    switch (L.act[s]) {
      case Act.Flee: {
        const r = moveToward(world, s, L.tx[s], L.ty[s], L.speed[s]);
        if (r !== 0) L.act[s] = Act.Idle;
        break;
      }
      case Act.Graze: {
        const r = moveToward(world, s, L.tx[s], L.ty[s], pace);
        if (r === -1) {
          L.act[s] = Act.Idle;
          break;
        }
        if (r === 1) {
          const j = (L.y[s] | 0) * size + (L.x[s] | 0);
          const v = world.vegetation[j];
          if (v <= GRAZE_FLOOR || L.energy[s] >= emax * 0.97) {
            L.act[s] = Act.Idle;
            break;
          }
          // Sparse growth is slow to crop, and roots and stubble are out of reach.
          // Intake rises steeply with how lush the sward is, so animals feel scarcity
          // (and stop breeding) long before the land is bare.
          let bite = Math.floor(grazeRate(L.mass[s], v) + rng.next());
          if (bite > v - GRAZE_FLOOR) bite = v - GRAZE_FLOOR;
          if (bite <= 0) break;
          world.vegetation[j] = v - bite;
          // Practice makes a better forager: picking the best shoots, wasting less.
          L.energy[s] += bite * VEG_ENERGY * L.plantEff[s] * (0.85 + 0.3 * (L.forage[s] / 255));
          if (L.forage[s] < 255 && rng.next() < 0.004 + 0.03 * (g[o + Gene.Learning] / 255)) L.forage[s]++;
          if (L.energy[s] > emax) L.energy[s] = emax;
          // Fresh greens carry water.
          const w = L.water[s] + bite * 0.5 * (world.moisture[j] / 255);
          L.water[s] = w > 100 ? 100 : w;
          L.seeds[s] = 40;
        }
        break;
      }
      case Act.Scavenge: {
        const r = moveToward(world, s, L.tx[s], L.ty[s], pace * 1.4);
        if (r === -1) {
          L.act[s] = Act.Idle;
          break;
        }
        if (r === 1) {
          const j = (L.y[s] | 0) * size + (L.x[s] | 0);
          const c = world.carrion[j];
          if (c === 0 || L.energy[s] >= emax * 0.97) {
            L.act[s] = Act.Idle;
            break;
          }
          let bite = Math.ceil(Math.pow(L.mass[s], 0.75));
          if (bite > c) bite = c;
          world.carrion[j] = c - bite;
          L.energy[s] += bite * CARRION_ENERGY * L.meatEff[s];
          if (L.energy[s] > emax) L.energy[s] = emax;
          if (rng.next() < 0.02 * bite && L.parasites[s] < 250) L.parasites[s] += 4; // rotting meat is risky
        }
        break;
      }
      case Act.Hunt: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || ++L.timer[s] > 45) {
          L.act[s] = Act.Idle;
          L.rest[s] = 20;
          break;
        }
        const dx = L.x[t] - L.x[s];
        const dy = L.y[t] - L.y[s];
        const d2 = dx * dx + dy * dy;
        if (d2 > L.sense[s] * L.sense[s] * 1.7) {
          L.act[s] = Act.Idle; // lost it
          L.rest[s] = 10;
          break;
        }
        if (d2 > 0.8) {
          if (moveToward(world, s, L.x[t], L.y[t], L.speed[s]) === -1) {
            L.act[s] = Act.Idle;
            L.rest[s] = 10;
          }
          break;
        }
        // Strike. Size, cover and the prey's condition decide it.
        const ti = (L.y[t] | 0) * size + (L.x[t] | 0);
        let p = 0.25 + 0.35 * (L.mass[s] / L.mass[t] - 0.6);
        p = p < 0.08 ? 0.08 : p > 0.75 ? 0.75 : p;
        p *= 1 - 0.6 * (world.vegetation[ti] / 255);
        // Hunters mostly take the young, the old, the weak and the sick; a fit adult usually gets away.
        if (L.age[t] < L.maturity[t]) p *= 1.2;
        else if (L.health[t] < 60 || L.energy[t] < L.emax[t] * 0.3 || L.parasites[t] > 120) p *= 1.5;
        else if (L.age[t] > L.lifespan[t] * 0.8) p *= 1.3;
        else p *= 0.3;
        // Experience makes a better hunter; horns and plates make a harder kill.
        p *= (0.7 + 0.6 * (L.hunt[s] / 255)) * (1 - 0.55 * (L.genome[t * GENES + Gene.Armor] / 255));
        const learnH = g[o + Gene.Learning] / 255;
        const success = rng.next() < p;
        const gain = Math.floor((success ? 7 : 2.5) * learnH + rng.next());
        L.hunt[s] = L.hunt[s] + gain > 255 ? 255 : L.hunt[s] + gain;
        if (success) {
          const carcass = 100 * L.mass[t] + L.energy[t] * 0.5;
          const room = (emax - L.energy[s]) / L.meatEff[s];
          const eaten = carcass < room ? carcass : room;
          L.energy[s] += eaten * L.meatEff[s];
          const left = Math.round((carcass - eaten) / CARRION_ENERGY);
          if (left > 0) world.carrion[ti] = Math.min(255, world.carrion[ti] + left);
          world.census.kills++;
          L.prefer[s] = L.species[t];
          kill(world, t, Death.Predation, false);
          L.rest[s] = 30;
        } else {
          L.health[t] -= 6 + rng.next() * 10;
          // The prey that got away remembers.
          const w = L.wary[t] + 40 + Math.round(90 * (L.genome[t * GENES + Gene.Learning] / 255));
          L.wary[t] = w > 255 ? 255 : w;
          L.rest[s] = 25;
        }
        L.act[s] = Act.Idle;
        break;
      }
      case Act.SeekWater: {
        const x = L.x[s] | 0;
        const y = L.y[s] | 0;
        let best = stat.waterDist[i];
        if (best <= 1 || world.moisture[i] > 215) {
          L.act[s] = Act.Drink;
          break;
        }
        if (best === 255) {
          // No water in sight: head back to the last place it drank, if it remembers one…
          if (L.memX[s] !== 0) {
            const r = moveToward(world, s, L.memX[s] - 0.5, L.memY[s] - 0.5, pace * 1.3);
            if (r === 1 || r === -1) L.memX[s] = L.memY[s] = 0; // arrived (or cannot get there) and still no water: forget it
            break;
          }
          // …otherwise wander and hope.
          if (moveToward(world, s, L.tx[s], L.ty[s], pace) !== 0) wanderTarget(world, s, 10), (L.act[s] = Act.SeekWater);
          break;
        }
        let bx = x;
        let by = y;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
            const d = stat.waterDist[yy * size + xx];
            if (d < best) {
              best = d;
              bx = xx;
              by = yy;
            }
          }
        }
        if (moveToward(world, s, bx + 0.5, by + 0.5, pace * 1.5) === -1) L.act[s] = Act.Idle;
        break;
      }
      case Act.Drink: {
        // Remember where water was found.
        L.memX[s] = (L.x[s] | 0) + 1;
        L.memY[s] = (L.y[s] | 0) + 1;
        const w = L.water[s] + 15;
        L.water[s] = w > 100 ? 100 : w;
        if (w >= 100) L.act[s] = Act.Idle;
        break;
      }
      case Act.SeekMate: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || L.cool[t] > 0) {
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[t] - L.x[s];
        const dy = L.y[t] - L.y[s];
        if (dx * dx + dy * dy > 1) {
          if (moveToward(world, s, L.x[t], L.y[t], pace * 1.6) === -1) L.act[s] = Act.Idle;
          break;
        }
        // Conception: she carries his genes until the birth.
        L.gest[s] = Math.max(60, Math.min(65535, Math.round(L.lifespan[s] * 0.08)));
        L.mate.set(L.genome.subarray(t * GENES, t * GENES + GENES), o);
        L.sireId[s] = L.id[t];
        L.sireSp[s] = L.species[t];
        L.cool[t] = 120;
        L.energy[t] -= L.emax[t] * 0.03;
        L.act[s] = Act.Idle;
        break;
      }
      case Act.Follow: {
        const m = L.motherSlot[s];
        if (m < 0 || L.id[m] !== L.motherId[s]) {
          L.motherId[s] = 0;
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[m] - L.x[s];
        const dy = L.y[m] - L.y[s];
        const d2 = dx * dx + dy * dy;
        if (d2 > 1.5) moveToward(world, s, L.x[m], L.y[m], L.speed[s] * 0.8);
        else if (rng.next() < 0.05 * (g[o + Gene.Learning] / 255)) {
          // Watching its mother: the young pick up her skills.
          if (L.forage[s] < L.forage[m]) L.forage[s]++;
          if (L.hunt[s] < L.hunt[m]) L.hunt[s]++;
        } else if (L.energy[s] < emax * 0.7 && L.energy[m] > L.emax[m] * 0.45) {
          // Nursing: generosity is the mother's Care gene.
          const give = 0.6 * (L.genome[m * GENES + Gene.Care] / 255) * Math.pow(L.mass[m], 0.75);
          L.energy[m] -= give;
          L.energy[s] += give * 0.85;
          L.water[s] = Math.min(100, L.water[s] + give * 2);
        }
        break;
      }
      case Act.Wander:
      case Act.SeekFood: {
        if (moveToward(world, s, L.tx[s], L.ty[s], pace) !== 0) L.act[s] = Act.Idle;
        break;
      }
      default:
        break;
    }
  }
}

/** Once a day: carcasses rot into the soil, and the fate of each kind is checked. */
export function lifeDaily(world: World): void {
  const { stat, life: L } = world;
  const carrion = world.carrion;
  for (let k = 0; k < stat.land.length; k++) {
    const i = stat.land[k];
    const c = carrion[i];
    if (c === 0) continue;
    const left = c > 3 ? Math.floor(c * 0.72) : 0;
    carrion[i] = left;
    if (c - left >= 3 && world.soil[i] < 255) world.soil[i]++;
  }
  refreshMaps(world, true);
  if (!world.lifeSeeded) return;

  const pops = new Map<number, number>();
  for (let s = 0; s < L.count; s++) if (L.id[s] !== 0) pops.set(L.species[s], (pops.get(L.species[s]) ?? 0) + 1);
  const date = worldDate(world.tick);
  if (date.day % 5 === 0) speciate(world, pops);
  if (date.day === 1 && date.year > 1) {
    const living = world.species.filter((sp) => (pops.get(sp.id) ?? 0) > 0);
    world.events.push({
      tick: world.tick,
      type: 'census',
      significance: 2,
      title: `Year ${date.year} census: ${L.alive.toLocaleString('en')} creatures of ${living.length} ${living.length === 1 ? 'kind' : 'kinds'}`,
      detail: { species: living.map((sp) => ({ id: sp.id, name: sp.name, population: pops.get(sp.id) })) },
    });
  }
  for (const sp of world.species) {
    if (sp.extinctTick !== null) continue;
    const pop = pops.get(sp.id) ?? 0;
    if (pop > sp.peak) sp.peak = pop;
    if (pop === 0) {
      sp.extinctTick = world.tick;
      const years = (world.tick - sp.originTick) / (TICKS_PER_DAY * 100);
      world.events.push({
        tick: world.tick,
        type: 'extinction',
        significance: 5,
        title: `The ${sp.name} have gone extinct`,
        detail: { species: sp.id, kind: describeGenome(sp.founder), lastedYears: +years.toFixed(2), peak: sp.peak },
        refKind: 'species',
        refId: sp.id,
      });
      continue;
    }
    if (world.tick - sp.markTick < TICKS_PER_DAY * 10 || sp.markPop === 0) continue;
    const ratio = pop / sp.markPop;
    if (ratio >= 2 || ratio <= 0.5) {
      // Report where most of them are.
      let sx = 0;
      let sy = 0;
      for (let s = 0; s < L.count; s++) {
        if (L.id[s] !== 0 && L.species[s] === sp.id) {
          sx += L.x[s];
          sy += L.y[s];
        }
      }
      const x = Math.round(sx / pop);
      const y = Math.round(sy / pop);
      world.events.push({
        tick: world.tick,
        type: ratio >= 2 ? 'population_boom' : 'population_decline',
        significance: ratio >= 2 ? 2 : pop < 40 ? 4 : 3,
        title: ratio >= 2 ? `The ${sp.name} have doubled to ${pop.toLocaleString('en')}` : `The ${sp.name} have fallen to ${pop.toLocaleString('en')}`,
        detail: { species: sp.id, from: sp.markPop, to: pop, centre: regionName(world, Math.min(world.size - 1, x), Math.min(world.size - 1, y)) },
        refKind: 'species',
        refId: sp.id,
        x,
        y,
      });
      sp.markPop = pop;
      sp.markTick = world.tick;
    }
  }
}
