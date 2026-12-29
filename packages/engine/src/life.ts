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
 *  - parasites spread in crowds and from carrion, hitting dense populations hardest;
 *  - fins, wings and long necks each open a food supply others cannot reach (sea plants, far
 *    shores, the canopy), and each is paid for in energy, speed or strength.
 */
import { TICKS_PER_DAY, worldDate } from './core.ts';
import { SEA_LEVEL, SHALLOW_DEPTH, Water } from './worldgen.ts';
import { lakeBeds, seasonalOffset } from './environment.ts';
import { NO_WAYS, Way, habit, habits, invent } from './customs.ts';
import { breedsAt, drawInstincts, giveInstincts, inheritInstincts, Goal, Tech, apt, bond, bondOf, choose, contrast, discover, dread, favour, fear, keepCompany, mindsDaily, newMind, reinforce, shift, skill, tries, watchOther } from './mind.ts';
import { LifeNote, note } from './annals.ts';
import { tallyBirths, tallyDeath, tallyKill } from './observatory.ts';
import { climateOffset, freakOdds, insightAt, spellTemp, thermalSpells } from './upheaval.ts';
import { regionName } from './describe.ts';
import { Act, BODY_PLANS, CAN_FLY, CUSTOMS, INSTINCTS, Instinct, lean, LOG, PLACES, TECHS, COMPARED, NOVELTIES, NOVELTY_AT, Death, FUNCTIONAL_GENES, GENES, Gene, Life, bodyPlan, describeGenome, geneticDistance, inventName, massReach, type BodyPlan, type SpeciesInfo } from './organisms.ts';
import { capacity, type World } from './world.ts';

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
  /** Castaways that came ashore from beyond the map. */
  arrived?: number;
}

export interface LifeCache {
  nb: number;
  head: Int32Array;
  blocks: number;
  /** Mean vegetation per coarse block: the "greener pastures" animals can sense from afar. */
  foodMap: Float32Array;
  /** The same, counting only low growth a small grazer can reach. */
  lowFoodMap: Float32Array;
  /** Mean water-plant growth per coarse block (shallow sea and lakes), for animals that can swim to it. */
  seaMap: Float32Array;
  /** Plant-eater biomass per coarse block: where a hunter expects prey. */
  preyMap: Float32Array;
  /** Adult males per coarse block, by species: the calls and scent a female follows to find a mate. */
  maleMap: Map<number, Uint16Array>;
  /** How well small grazers and flyers have been carrying pollen and seed about, per coarse block (0..1). */
  pollen: Float32Array;
  tOffset: number;
}

export function newCensus(): Census {
  return { births: new Map(), deaths: new Map(), kills: 0, mutations: 0, hybrids: 0 };
}

export function newLifeCache(size: number): LifeCache {
  const nb = Math.ceil(size / BUCKET);
  const blocks = Math.ceil(size / BLOCK);
  return { nb, head: new Int32Array(nb * nb), blocks, foodMap: new Float32Array(blocks * blocks), lowFoodMap: new Float32Array(blocks * blocks), seaMap: new Float32Array(blocks * blocks), preyMap: new Float32Array(blocks * blocks), maleMap: new Map(), pollen: new Float32Array(blocks * blocks).fill(0.5), tOffset: 0 };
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

    const mind = drawInstincts(world, 24);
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
        const s = life.alloc();
        const o = s * GENES;
        for (let g = 0; g < GENES; g++) {
          // Founders are not clones: each varies a little around its kind.
          const v = base[g] === 0 && g > Gene.Crest ? 0 : base[g] + Math.round(rng.range(-9, 9));
          life.genome[o + g] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
        giveInstincts(world, s, mind);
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
  L.sireInstinct.fill(0, s * INSTINCTS, s * INSTINCTS + INSTINCTS);
  newMind(world, s);
  L.logK.fill(0, s * LOG, s * LOG + LOG);
  world.ledger.add(L.id[s], motherId, fatherId, species, world.tick);
  note(world, s, LifeNote.Born, motherId);
}

// -------------------------------------------------------------- helpers ---

function walkable(world: World, x: number, y: number): boolean {
  const size = world.size;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const w = world.stat.water[(y | 0) * size + (x | 0)];
  return w === Water.Land || w === Water.River;
}

/** Whether this animal can stand, wade or float at a point: anywhere on land, and in water as deep as its swimming allows. */
function canRest(world: World, s: number, x: number, y: number): boolean {
  const size = world.size;
  if (x < 0 || y < 0 || x >= size || y >= size) return false;
  const stat = world.stat;
  const i = (y | 0) * size + (x | 0);
  const w = stat.water[i];
  if (w === Water.Land || w === Water.River) return true;
  const depth = world.life.depth[s];
  return depth >= 0 && stat.waterLevel[i] - stat.height[i] <= depth;
}

/** Whether it can go there at all: flyers pass over any water, but cannot settle on it. */
export function canEnter(world: World, s: number, x: number, y: number): boolean {
  return world.life.lift[s] >= CAN_FLY ? x >= 0 && y >= 0 && x < world.size && y < world.size : canRest(world, s, x, y);
}

const isSea = (world: World, i: number) => world.stat.water[i] === Water.Ocean;
/** Open water of either kind, as against land and wadeable rivers. */
const isDeep = (world: World, i: number) => world.stat.water[i] === Water.Ocean || world.stat.water[i] === Water.Lake;

/** What a creature is seen doing: its activity, or swimming or flying while that takes it through water or air. */
export function visibleAct(world: World, s: number): Act {
  const L = world.life;
  const act = L.act[s] as Act;
  const i = (L.y[s] | 0) * world.size + (L.x[s] | 0);
  const w = world.stat.water[i];
  const wet = w === Water.Ocean || w === Water.Lake;
  if (L.lift[s] >= CAN_FLY && (wet ? !canRest(world, s, L.x[s], L.y[s]) : act === Act.Flee || act === Act.Hunt || act === Act.SeekFood || act === Act.Wander || act === Act.SeekWater)) return Act.Fly;
  return wet && act !== Act.Graze && act !== Act.Scavenge && act !== Act.Hunt && act !== Act.Drink ? Act.Swim : act;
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

/** Kill one animal by some upheaval, leaving its body where it fell. */
export function strike(world: World, s: number, cause: Death): void {
  kill(world, s, cause, cause !== Death.Fire);
}

function kill(world: World, s: number, cause: Death, leaveCarcass: boolean): void {
  const L = world.life;
  world.ledger.die(L.id[s], world.tick, cause);
  tallyDeath(world, L.species[s], cause);
  census(world, L.species[s])[cause]++;
  if (leaveCarcass) {
    const i = (L.y[s] | 0) * world.size + (L.x[s] | 0);
    const units = Math.round((60 * L.mass[s] + L.energy[s] * 0.3) / CARRION_ENERGY);
    leaveCarrion(world, i, units);
  }
  L.release(s);
}

/** A carcass lies where it fell, unless it sinks in deep water. */
function leaveCarrion(world: World, i: number, units: number): void {
  const w = world.stat.water[i];
  if (w === Water.Lake || (w === Water.Ocean && world.stat.height[i] <= SEA_LEVEL - SHALLOW_DEPTH)) return;
  const c = world.carrion[i] + units;
  world.carrion[i] = c > 255 ? 255 : c;
}

const inWorld = (world: World, _s: number, x: number, y: number) => x >= 0 && y >= 0 && x < world.size && y < world.size;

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
  const w = stat.water[i];
  const swim = L.swim[s];
  // Flyers take wing over water and for anything but a short hop; everything else goes by land or swims.
  const flying = L.lift[s] >= CAN_FLY && (d > 2.5 || w === Water.Ocean || w === Water.Lake);
  // Slopes and river crossings slow everything down, less so for leapers and swimmers.
  let v = speed;
  let effort = 1 + 0.6 * swim * swim;
  if (flying) {
    v *= 1.2 + 0.6 * L.lift[s];
    effort = 1.15;
  } else if (w === Water.Land) v /= 1 + stat.slope[i] * 2.5 * (1 - 0.4 * L.glide[s]);
  else if (w === Water.River) v *= 0.6 + 0.7 * swim;
  else {
    v *= 0.35 + 1.2 * swim;
    effort = 1.6 - swim;
  }
  const stepLen = d < v ? d : v;
  dx /= d;
  dy /= d;
  let nx = x + dx * stepLen;
  let ny = y + dy * stepLen;
  // Out of its depth (the land it stood on is gone): it struggles on in any direction.
  const pass = canRest(world, s, x, y) || flying ? canEnter : inWorld;
  if (!pass(world, s, nx, ny)) {
    // Try to slip round the obstacle either side.
    const c = 0.5;
    const sn = 0.866;
    const lx = x + (dx * c - dy * sn) * stepLen;
    const ly = y + (dx * sn + dy * c) * stepLen;
    const rx = x + (dx * c + dy * sn) * stepLen;
    const ry = y + (-dx * sn + dy * c) * stepLen;
    const leftFirst = ((s + world.tick) & 1) === 0;
    if (leftFirst && pass(world, s, lx, ly)) {
      nx = lx;
      ny = ly;
    } else if (pass(world, s, rx, ry)) {
      nx = rx;
      ny = ry;
    } else if (!leftFirst && pass(world, s, lx, ly)) {
      nx = lx;
      ny = ly;
    } else return -1;
  }
  const frac = speed / L.speed[s];
  L.energy[s] -= effort * stepLen * 0.02 * L.basal[s] * 22 * (0.5 + 1.5 * frac * frac);
  if (L.energy[s] < 0) L.energy[s] = 0; // the last step can cost no more than is left
  // Plant-eaters carry seeds onto bare ground, and leave dung behind.
  const ni = (ny | 0) * size + (nx | 0);
  if (ni !== i && L.seeds[s] > 0) {
    if (world.vegetation[ni] === 0 && stat.water[ni] === Water.Land && world.rng.next() < 0.04 && capacity(stat, ni, world.moisture[ni], world.soil[ni]) > 30) {
      world.vegetation[ni] = 3;
    } else if (!isDeep(world, ni) && world.rng.next() < 0.01 && world.soil[ni] < 255) world.soil[ni]++;
  }
  L.x[s] = nx;
  L.y[s] = ny;
  return stepLen >= d ? 1 : 0;
}

/** Vegetation units a body of this mass can crop per tick from a sward of density v. Big bodies need taller growth. */
export function grazeRate(mass: number, v: number, reach = massReach(mass)): number {
  const u = usableVeg(reach, v);
  const big = massReach(mass);
  const half = GRAZE_HALF + 70 * big * big;
  return GRAZE_RATE * Math.pow(mass, 0.75) * ((u * u) / (u * u + half * half));
}

/**
 * How much of a cell's vegetation an animal can actually get at. Small animals
 * feed on low growth, which thins out under a closed canopy; large, long-necked
 * and climbing animals (reach → 1) can browse the canopy itself. This is what lets small grazers
 * and large browsers share a landscape instead of one starving out the other.
 */
function usableVeg(reach: number, v: number): number {
  const under = v <= 110 ? v : v >= 165 ? 0 : 110 - (v - 110) * 2;
  return under + (v - under) * reach;
}

/** How much this animal could crop per tick from a cell: plants on land by reach, water plants by how well it swims. */
function cropRate(world: World, s: number, j: number): number {
  const L = world.life;
  const v = world.vegetation[j];
  const mass = L.mass[s];
  const swim = L.swim[s];
  if (isDeep(world, j)) return GRAZE_RATE * Math.pow(mass, 0.75) * ((v * v) / (v * v + GRAZE_HALF * GRAZE_HALF)) * (swim >= 0.45 ? 1 : 0.4 + 1.33 * swim);
  // Built for the canopy or the water, a body crops short turf less well.
  const neck = L.genome[s * GENES + Gene.Neck] / 255;
  // Webbed feet pay on marshy ground and river banks, long before they are good enough for the sea.
  const m = world.moisture[j];
  const marsh = m > 140 ? 1 + (0.22 * (swim > 0.5 ? 0.5 : swim) * (m - 140)) / 58 : 1;
  return grazeRate(mass, v, L.reach[s]) * (1 - 0.3 * swim * swim) * marsh * (v < 110 ? 1 - 0.3 * neck : 1);
}

function wanderTarget(world: World, s: number, reach: number): void {
  const L = world.life;
  if (L.lift[s] >= CAN_FLY) reach *= 2.5; // wings make the world smaller
  // Swimmers drift down rivers, which is how they come to the lakes and in the end to the sea.
  if (L.swim[s] > 0.2 && world.stat.waterDist[(L.y[s] | 0) * world.size + (L.x[s] | 0)] <= 2 && world.rng.next() < 0.35 && downstream(world, s)) return;
  for (let k = 0; k < 4; k++) {
    const a = world.rng.next() * TAU;
    const r = reach * (0.4 + 0.6 * world.rng.next());
    const tx = L.x[s] + Math.cos(a) * r;
    const ty = L.y[s] + Math.sin(a) * r;
    if (canRest(world, s, tx, ty)) {
      L.tx[s] = tx;
      L.ty[s] = ty;
      L.act[s] = Act.Wander;
      return;
    }
  }
  L.act[s] = Act.Rest;
}

/** Head for the block, within a few days' walk at most, that promises a hunter the most prey for the distance. */
function towardPrey(world: World, s: number): boolean {
  const L = world.life;
  const { cache, size } = world;
  const { blocks, preyMap } = cache;
  const bbx = L.x[s] >> 4;
  const bby = L.y[s] >> 4;
  let bestB = -1;
  let best = 0.4;
  for (let dy = -5; dy <= 5; dy++) {
    const yy = bby + dy;
    if (yy < 0 || yy >= blocks) continue;
    for (let dx = -5; dx <= 5; dx++) {
      const xx = bbx + dx;
      if (xx < 0 || xx >= blocks || (dx === 0 && dy === 0)) continue;
      const v = preyMap[yy * blocks + xx] / (1 + Math.abs(dx) + Math.abs(dy));
      if (v > best) {
        best = v;
        bestB = yy * blocks + xx;
      }
    }
  }
  if (bestB < 0) return false;
  const tx = Math.min(size - 1, (bestB % blocks) * BLOCK + 2 + world.rng.next() * 12);
  const ty = Math.min(size - 1, ((bestB / blocks) | 0) * BLOCK + 2 + world.rng.next() * 12);
  if (!canRest(world, s, tx, ty)) return false;
  L.tx[s] = tx;
  L.ty[s] = ty;
  L.act[s] = Act.SeekFood;
  return true;
}

/** Set out for a point some way down the river it stands beside. */
function downstream(world: World, s: number): boolean {
  const L = world.life;
  const { stat, size } = world;
  let i = (L.y[s] | 0) * size + (L.x[s] | 0);
  let from = -1;
  let target = -1;
  for (let k = 0; k < 50; k++) {
    const x = i % size;
    const y = (i / size) | 0;
    let next = -1;
    let low = 9;
    for (let d = 0; d < 8; d++) {
      const xx = x + Math.round(DIRX[d]);
      const yy = y + Math.round(DIRY[d]);
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const j = yy * size + xx;
      if (j === from || stat.water[j] === Water.Land || stat.waterLevel[j] >= low) continue;
      low = stat.waterLevel[j];
      next = j;
    }
    if (next < 0) break;
    from = i;
    i = next;
    if (canRest(world, s, i % size, (i / size) | 0)) target = i;
    if (stat.water[i] === Water.Ocean) break;
  }
  if (target < 0) return false;
  L.tx[s] = (target % size) + 0.5;
  L.ty[s] = ((target / size) | 0) + 0.5;
  L.act[s] = Act.Wander;
  return true;
}

/** Caught over water it cannot settle on: make for the nearest land in sight, else for the last known drinking place, else on ahead. */
function headAshore(world: World, s: number): void {
  const L = world.life;
  const x = L.x[s];
  const y = L.y[s];
  L.act[s] = Act.Wander;
  for (let d = 2; d <= 32; d += 3) {
    for (let k = 0; k < 8; k++) {
      const tx = x + DIRX[k] * d;
      const ty = y + DIRY[k] * d;
      if (!canRest(world, s, tx, ty)) continue;
      L.tx[s] = tx;
      L.ty[s] = ty;
      return;
    }
  }
  if (L.memX[s] !== 0) {
    L.tx[s] = L.memX[s] - 0.5;
    L.ty[s] = L.memY[s] - 0.5;
  } else L.tx[s] = L.ty[s] = world.size / 2;
}

/** Half its body length in cells, with a little room to spare. */
const halfBody = (L: Life, s: number) => (0.45 + 0.5 * Math.sqrt(L.mass[s])) * (L.age[s] < L.maturity[s] ? 0.55 : 1);

/**
 * Personal space: bodies at ease that overlap shuffle apart. Looks only at the first few animals in its own
 * corner of the spatial hash, and never leaves ground it can stand on, water it is drinking or plants it is eating.
 */
function makeRoom(world: World, s: number, act: Act): void {
  const L = world.life;
  const { cache, size } = world;
  const x = L.x[s];
  const y = L.y[s];
  const half = halfBody(L, s);
  let px = 0;
  let py = 0;
  let looked = 0;
  for (let t = cache.head[((y | 0) >> 2) * cache.nb + ((x | 0) >> 2)]; t >= 0 && looked < 12; t = L.next[t], looked++) {
    if (t === s || L.id[t] === 0) continue;
    const gap = half + halfBody(L, t);
    let dx = x - L.x[t];
    let dy = y - L.y[t];
    let d2 = dx * dx + dy * dy;
    if (d2 >= gap * gap) continue;
    if (d2 < 0.0025) {
      // Exactly on top of one another: each leaves in a direction of its own.
      dx = 0.05 * DIRX[L.id[s] & 7];
      dy = 0.05 * DIRY[L.id[s] & 7];
      d2 = 0.0025;
    }
    const d = Math.sqrt(d2);
    const push = (gap - d) / d;
    px += dx * push;
    py += dy * push;
  }
  const p = Math.sqrt(px * px + py * py);
  if (p < 0.04) return;
  const step = p < 0.3 ? 1 : 0.3 / p;
  const nx = x + px * step;
  const ny = y + py * step;
  if (!canRest(world, s, nx, ny)) return;
  const i = (y | 0) * size + (x | 0);
  const j = (ny | 0) * size + (nx | 0);
  if (j !== i) {
    if (act === Act.Drink && drinkRate(world, s, j) < drinkRate(world, s, i)) return;
    if (act === Act.Graze && world.vegetation[j] < world.vegetation[i] * 0.5) return;
  }
  L.x[s] = nx;
  L.y[s] = ny;
  if (act === Act.Graze) {
    L.tx[s] = nx;
    L.ty[s] = ny;
  }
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
    sum.fill(0);
    cnt.fill(0);
    for (const beds of [stat.shallow, lakeBeds(stat)]) {
      for (let k = 0; k < beds.length; k++) {
        const i = beds[k];
        const b = (((i / size) | 0) >> 4) * blocks + ((i % size) >> 4);
        sum[b] += world.vegetation[i];
        cnt[b]++;
      }
    }
    for (let b = 0; b < sum.length; b++) cache.seaMap[b] = cnt[b] > 5 ? sum[b] / cnt[b] : 0;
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
  const gift = 0.5 * (1 + 0.6 * lean(L.instinct[m * INSTINCTS + Instinct.Give]));
  let each = (emax * gift) / Math.pow(n, 0.85);
  while (n > 0 && (n * each) / 0.85 > L.energy[m] - emax * 0.15) {
    n--;
    if (n > 0) each = (emax * gift) / Math.pow(n, 0.85);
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
  const odds = freakOdds(world);
  for (let c = 0; c < n; c++) {
    // Mismatched genomes often fail to develop: hybrids are born in smaller numbers.
    if (crossed && rng.next() < 0.4) continue;
    const s = L.alloc();
    // `alloc` may have grown the arrays, so index them afresh.
    const G = L.genome;
    const M = L.mate;
    const so = s * GENES;
    const mo = m * GENES;
    // Each gene comes from one parent or the other…
    for (let g = 0; g < GENES; g++) G[so + g] = rng.next() < 0.5 ? G[mo + g] : M[mo + g];
    // …copied with occasional errors. Most are small; now and then one is large.
    const rate = 0.008 + 0.07 * (G[so + Gene.Mutability] / 255);
    for (let g = 0; g < GENES; g++) {
      // Limbs hang on a few master genes, which slip more often and in larger steps, either way.
      const limb = g >= Gene.Swim;
      if (rng.next() >= (limb ? rate * 2 : rate)) continue;
      const delta = rng.next() < (limb ? 0.35 : 0.07) ? (rng.next() - 0.5) * (limb ? 190 : 110) : (rng.next() + rng.next() + rng.next() - 1.5) * 16;
      const v = Math.round(G[so + g] + delta);
      G[so + g] = v < 0 ? 0 : v > 255 ? 255 : v;
      world.census.mutations++;
    }
    if (rng.next() < FREAK_RATE * odds) freak(world, s, species);
    inheritInstincts(world, s, m, odds);
    L.derive(s);
    initOrganism(world, s, species, L.x[m] + rng.range(-0.6, 0.6), L.y[m] + rng.range(-0.6, 0.6), L.gen[m] + 1, m, L.id[m], L.sireId[m]);
    if (!canRest(world, s, L.x[s], L.y[s])) {
      L.x[s] = L.x[m];
      L.y[s] = L.y[m];
      if (!canRest(world, s, L.x[s], L.y[s])) {
        L.release(s); // born at sea without the limbs for it
        continue;
      }
    }
    // It is born knowing nothing: what its mother knows it must see her do.
    L.energy[s] = Math.min(L.emax[s], each);
    born++;
  }
  if (born) {
    L.young[m] = Math.min(65535, L.young[m] + born);
    note(world, m, LifeNote.Young, born);
    tallyBirths(world, species, born);
  }
  if (crossed) world.census.hybrids += born;
  world.census.births.set(species, (world.census.births.get(species) ?? 0) + born);
}

/** Share of births in which development goes somewhere new altogether. */
const FREAK_RATE = 1 / 300;
/** A freak birth: not a small slip but a leap. One to three features take on values its line has never tried. */
function freak(world: World, s: number, species: number): void {
  const { rng, life: L } = world;
  const o = s * GENES;
  const leaps = 1 + (rng.next() < 0.45 ? 1 : 0) + (rng.next() < 0.2 ? 1 : 0);
  let news = '';
  for (let k = 0; k < leaps; k++) {
    const g = rng.next() < 0.55 ? Gene.Horn + rng.int(4) : LEAPS[rng.int(LEAPS.length)];
    const was = L.genome[o + g];
    L.genome[o + g] = g >= Gene.Swim ? 70 + rng.int(186) : rng.int(256);
    const word = NOVELTIES.find((n) => n.gene === g)?.noun ?? ({ [Gene.Swim]: 'fins', [Gene.Wing]: 'wings', [Gene.Neck]: 'a long neck', [Gene.Armor]: 'armour plates' } as Record<number, string>)[g];
    if (word && was < 60 && L.genome[o + g] >= 120) news = word;
    world.census.mutations++;
  }
  L.genome[o + Gene.Hue] = rng.int(256); // and it looks the part
  L.genome[o + Gene.Pattern] = rng.int(256);
  const kind = news && world.species.find((sp) => sp.id === species);
  if (kind) world.events.push({ tick: world.tick, type: 'freak', significance: 2, title: `A freak is born among the ${kind.name}: a young one with ${news}`, detail: { species, feature: news }, refKind: 'species', refId: species });
}
const LEAPS = [Gene.Size, Gene.Diet, Gene.Speed, Gene.Armor, Gene.Swim, Gene.Wing, Gene.Neck, Gene.Thermal, Gene.Fertility, Gene.Aggression, Gene.Tail, Gene.Crest, Gene.Build] as const;

/** Put a party of castaways of an unknown kind ashore. */
export function arrive(world: World, genome: number[], cx: number, cy: number, n: number): void {
  const { life: L, rng } = world;
  const info = newSpecies(world, inventName(() => rng.next()), genome, null);
  info.origin = 'sea';
  const mind = drawInstincts(world, 90); // raised under other skies, it wants other things
  let put = 0;
  for (let k = 0; k < n * 8 && put < n; k++) {
    const x = cx + rng.range(-7, 7);
    const y = cy + rng.range(-7, 7);
    if (!walkable(world, x, y)) continue;
    const s = L.alloc();
    for (let g = 0; g < GENES; g++) {
      const v = genome[g] === 0 ? 0 : genome[g] + Math.round(rng.range(-8, 8));
      L.genome[s * GENES + g] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    giveInstincts(world, s, mind);
    L.derive(s);
    initOrganism(world, s, info.id, x, y, 0, -1, 0, 0);
    L.sex[s] = put & 1;
    L.age[s] = Math.round(L.maturity[s] * (1 + rng.next()));
    L.energy[s] = L.emax[s] * 0.85;
    note(world, s, LifeNote.Washed);
    put++;
  }
  world.census.arrived = (world.census.arrived ?? 0) + put;
  const plan = bodyPlan(genome);
  if (plan !== 'walker') info.plan = plan;
  info.marks = NOVELTIES.filter((m) => genome[m.gene] >= NOVELTY_AT).map((m) => m.gene);
  info.peak = info.markPop = put;
  const kind = describeGenome(genome);
  world.events.push({ tick: world.tick, type: 'strangers', significance: 5, title: `Strangers wash ashore: ${put} ${info.name}, ${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind} never seen before`, detail: { species: info.id, kind, members: put, centre: regionName(world, cx, cy) }, refKind: 'species', refId: info.id, x: cx, y: cy });
}

/** Swim gene (0..1) from which a mother can bear her young at sea. */
const SEA_BIRTH = 0.5;

/** Parents at least this far apart (geneticDistance) found a hybrid kind; closer crosses merge back. */
export const HYBRID_DISTINCT = 22;

/** The hybrid kind for a cross of two species, created the first time such young are born. */
function hybridSpecies(world: World, a: number, b: number, mother: number): number {
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const existing = world.species.find((sp) => sp.hybridOf && sp.hybridOf[0] === lo && sp.hybridOf[1] === hi && sp.extinctTick === null);
  if (existing) return existing.id;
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
    significance: 2,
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
  const plan = world.species.find((sp) => sp.id === parent)?.plan;
  if (plan) info.plan = plan;
  const marks = world.species.find((sp) => sp.id === parent)?.marks;
  if (marks) info.marks = [...marks];
  world.species.push(info);
  return info;
}

/** How far a population's average genome must move from its kind's founding genome to count as a new kind. */
export const SPECIATION_MEAN = 7;
/** …or how far any single trait must move. */
export const SPECIATION_TRAIT = 36;
/**
 * How much a change in each trait says about being a different kind of animal: a shift in temperament
 * alone is weak grounds for a new name. Limb genes move in larger steps, so they are held to a longer one.
 */
const KIND_WEIGHT: Record<number, number> = {
  [Gene.Aggression]: 0.6, [Gene.Social]: 0.6, [Gene.Caution]: 0.6, [Gene.Mutability]: 0.5, [Gene.Learning]: 0.6, [Gene.Choosiness]: 0.5,
  [Gene.Swim]: 0.6, [Gene.Wing]: 0.6, [Gene.Neck]: 0.6, [Gene.Horn]: 0.5, [Gene.Venom]: 0.5, [Gene.Glow]: 0.5, [Gene.Sail]: 0.5,
};
/** Two groups closer than this (geneticDistance between their averages) with the same body plan are one kind. */
const SAME_KIND = 9;
/** A handful of stragglers this close to a thriving kind breed into it and lose their own name. */
const ABSORB = 13;
/** Regions per side used to find isolated populations: about 128 cells each. */
const REGION_CELLS = 128;
/** The least land that counts as an island of its own. */
const ISLE_CELLS = 24;

/** How far an average genome has moved from a founder: mean over functional genes, and the largest single move. */
function divergence(mean: ArrayLike<number>, mo: number, founder: number[]): { avg: number; max: number; gene: number } {
  let sum = 0;
  let max = -1;
  let gene: number = FUNCTIONAL_GENES[0];
  for (const g of FUNCTIONAL_GENES) {
    const d = Math.abs(mean[mo + g] - (founder[g] ?? 0)) * (KIND_WEIGHT[g] ?? 1);
    sum += d;
    if (d > max) {
      max = d;
      gene = g;
    }
  }
  return { avg: sum / COMPARED, max, gene };
}
const diverged = (d: { avg: number; max: number }) => d.avg >= SPECIATION_MEAN || d.max >= SPECIATION_TRAIT;

interface Isles {
  /** 1..count on every island but the largest, 0 elsewhere. */
  map: Uint16Array;
  count: number;
}
const islesOf = new WeakMap<World['stat'], Isles>();
/** Label every island but the largest; worked out once per terrain. */
function isles(world: World): Isles {
  const { stat, size } = world;
  const known = islesOf.get(stat);
  if (known) return known;
  const map = new Uint16Array(size * size);
  const label = new Int32Array(size * size);
  const found: { id: number; cells: number }[] = [];
  const stack: number[] = [];
  for (let k = 0; k < stat.land.length; k++) {
    const start = stat.land[k];
    if (label[start]) continue;
    const id = found.length + 1;
    let cells = 0;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      cells++;
      const x = i % size;
      for (const j of [x > 0 ? i - 1 : -1, x < size - 1 ? i + 1 : -1, i - size, i + size]) {
        if (j < 0 || j >= label.length || label[j] || stat.water[j] === Water.Ocean) continue;
        label[j] = id;
        stack.push(j);
      }
    }
    found.push({ id, cells });
  }
  found.sort((a, b) => b.cells - a.cells || a.id - b.id);
  const rank = new Uint16Array(found.length + 1);
  let count = 0;
  for (let r = 1; r < found.length && found[r].cells >= ISLE_CELLS; r++) rank[found[r].id] = ++count;
  if (count) for (let i = 0; i < label.length; i++) if (label[i]) map[i] = rank[label[i]];
  const out = { map, count };
  islesOf.set(stat, out);
  return out;
}

const planOf = (L: Life, s: number) => BODY_PLANS.indexOf(bodyPlan(L.genome.subarray(s * GENES, s * GENES + GENES)));

/**
 * Speciation, from populations rather than individuals, so it reflects real change and not noise:
 *  - if a whole kind has moved far from its founding genome, it has evolved into a new kind;
 *  - otherwise, if part of it has moved far on its own, that population splits off as a new kind:
 *    the animals of one region, those cut off on a small island, or those that have taken to a
 *    different way of life (swimming, flying, browsing high) among relatives that have not.
 */
function speciate(world: World, pops: Map<number, number>): void {
  const L = world.life;
  const size = world.size;
  const index = new Map<number, number>();
  // Only established kinds split: a sizeable population, half a year or more old.
  const candidates = world.species.filter((sp) => sp.extinctTick === null && (pops.get(sp.id) ?? 0) >= 100 && world.tick - sp.originTick >= TICKS_PER_DAY * 50);
  if (!candidates.length) return;
  candidates.forEach((sp, k) => index.set(sp.id, k));
  const { map: isle, count: isleCount } = isles(world);
  const side = Math.max(6, Math.ceil(size / REGION_CELLS));
  const RR = side * side;
  // Groups per kind: mainland regions, then small islands, then body plans, then the whole kind.
  const PLANS = RR + isleCount + 1;
  const ALL = PLANS + BODY_PLANS.length;
  const slots = ALL + 1;
  const sums = new Float64Array(candidates.length * slots * GENES);
  const counts = new Uint32Array(candidates.length * slots);
  const placeOf = (s: number) => {
    const k = isle[(L.y[s] | 0) * size + (L.x[s] | 0)];
    if (k > 0) return RR + k;
    return Math.min(side - 1, ((L.y[s] * side) / size) | 0) * side + Math.min(side - 1, ((L.x[s] * side) / size) | 0);
  };
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const k = index.get(L.species[s]);
    if (k === undefined) continue;
    const go = s * GENES;
    for (const slot of [k * slots + placeOf(s), k * slots + PLANS + planOf(L, s), k * slots + ALL]) {
      counts[slot]++;
      const so = slot * GENES;
      for (let g = 0; g < GENES; g++) sums[so + g] += L.genome[go + g];
    }
  }
  const meanOf = (slot: number) => {
    const m = new Array<number>(GENES);
    for (let g = 0; g < GENES; g++) m[g] = Math.round(sums[slot * GENES + g] / counts[slot]);
    return m;
  };

  const means = kindMeans(world);
  for (const sp of candidates) {
    const k = index.get(sp.id)!;
    const pop = counts[k * slots + ALL];
    // ---- The whole kind has changed ----
    const whole = meanOf(k * slots + ALL);
    const dWhole = divergence(whole, 0, sp.founder);
    // ---- Part of it has changed ----
    let best = -1;
    let bestScore = 0;
    let bestD = dWhole;
    const wholePlan = BODY_PLANS.indexOf(bodyPlan(whole));
    for (let r = 0; r < ALL; r++) {
      const slot = k * slots + r;
      // A few castaways can found a kind; on the mainland it takes more.
      const least = r > RR ? 25 : 40;
      if (counts[slot] < least || counts[slot] > pop * 0.85 || r === PLANS + wholePlan) continue;
      const d = divergence(sums.subarray(slot * GENES, slot * GENES + GENES).map((v) => v / counts[slot]), 0, sp.founder);
      // A new way of life is the plainest difference of all.
      const score = (d.avg / SPECIATION_MEAN + d.max / SPECIATION_TRAIT) * (r >= PLANS ? 3 : 1);
      if (diverged(d) && score > bestScore) {
        bestScore = score;
        best = r;
        bestD = d;
      }
    }
    if (diverged(dWhole) && best < PLANS) {
      const info = newSpecies(world, inventName(() => world.rng.next()), whole, sp.id);
      for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.species[s] === sp.id) L.species[s] = info.id;
      info.peak = info.markPop = pop;
      pops.set(info.id, pop);
      pops.set(sp.id, 0);
      announce(world, 'evolution', `The ${sp.name} have evolved into a new kind: the ${info.name}`, sp, info, whole, dWhole, pop, sp.founder);
      // The old name ends here, but not the line: that is no extinction.
      sp.extinctTick = world.tick;
      world.events.push({ tick: world.tick, type: 'extinction', significance: 1, title: `The ${sp.name} live on as the ${info.name}`, detail: { species: sp.id, into: info.id, peak: sp.peak }, refKind: 'species', refId: sp.id });
      continue;
    }
    if (best < 0) continue;
    const local = meanOf(k * slots + best);
    // Its members: all that share the way of life, or those of the place that are nearer the local type than the founding one.
    const group: number[] = [];
    for (let s = 0; s < L.count; s++) {
      if (L.id[s] === 0 || L.species[s] !== sp.id) continue;
      if (best >= PLANS ? planOf(L, s) === best - PLANS : placeOf(s) === best && geneticDistance(L.genome, s * GENES, local, 0) <= geneticDistance(L.genome, s * GENES, sp.founder, 0)) group.push(s);
    }
    if (group.length < (best > RR ? 25 : 40)) continue;
    // If relatives have already made the same change, this is more of the same kind, not another one.
    const same = nearestKind(means, local, sp.id);
    if (same >= 0) {
      for (const s of group) L.species[s] = same;
      pops.set(same, (pops.get(same) ?? 0) + group.length);
      pops.set(sp.id, pop - group.length);
      continue;
    }
    const info = newSpecies(world, inventName(() => world.rng.next()), local, sp.id);
    for (const s of group) L.species[s] = info.id;
    info.peak = info.markPop = group.length;
    pops.set(info.id, group.length);
    pops.set(sp.id, pop - group.length);
    announce(world, 'speciation', `A new kind has arisen from the ${sp.name}: the ${info.name}`, sp, info, local, bestD, group.length, sp.founder);
    return; // one split at a time; others can follow at the next check
  }
}

/** Average genome, head count and centre (sums of x and y) of every living kind. */
interface KindMean {
  genome: number[];
  n: number;
  x: number;
  y: number;
}

function kindMeans(world: World): Map<number, KindMean> {
  const L = world.life;
  const out = new Map<number, KindMean>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    let a = out.get(L.species[s]);
    if (!a) out.set(L.species[s], (a = { genome: new Array<number>(GENES).fill(0), n: 0, x: 0, y: 0 }));
    for (let g = 0; g < GENES; g++) a.genome[g] += L.genome[s * GENES + g];
    a.n++;
    a.x += L.x[s];
    a.y += L.y[s];
  }
  for (const a of out.values()) {
    a.genome = a.genome.map((v) => Math.round(v / a.n));
    a.x /= a.n;
    a.y /= a.n;
  }
  return out;
}

/** The living kind, other than its own, that a group is indistinguishable from in build and habits, or -1. */
function nearestKind(means: Map<number, KindMean>, genome: number[], own: number, within = SAME_KIND): number {
  const plan = bodyPlan(genome);
  let best = -1;
  let bestD = within;
  for (const [id, m] of means) {
    if (id === own || m.n < 10 || bodyPlan(m.genome) !== plan) continue;
    const d = geneticDistance(m.genome, 0, genome, 0);
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return best;
}

/** The last few of a dwindling line that have relatives all around them are taken into the nearest thriving kind. */
function absorbStragglers(world: World, pops: Map<number, number>): void {
  const L = world.life;
  const means = kindMeans(world);
  for (const sp of world.species) {
    const m = means.get(sp.id);
    if (!m || m.n > 5 || world.tick - sp.originTick < TICKS_PER_DAY * 30) continue;
    const into = nearestKind(means, m.genome, sp.id, ABSORB);
    if (into < 0) continue;
    for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.species[s] === sp.id) L.species[s] = into;
    pops.set(into, (pops.get(into) ?? 0) + m.n);
    pops.set(sp.id, 0);
    sp.extinctTick = world.tick;
    const name = world.species.find((o) => o.id === into)!.name;
    world.events.push({ tick: world.tick, type: 'extinction', significance: 1, title: `The last of the ${sp.name} have bred into the ${name}`, detail: { species: sp.id, into, peak: sp.peak }, refKind: 'species', refId: sp.id });
  }
}

const PLAN_NEWS: Record<Exclude<BodyPlan, 'walker'>, [string, string]> = {
  swimmer: ['have taken to the water', 'the first animals of the island at home in the sea'],
  flyer: ['have taken to the air', 'the first animals of the island to fly'],
  'long-necked': ['can now browse the treetops', 'the first long-necked animals of the island'],
};

/** Record the moment a kind as a whole has come to have horns, venom, light or a sail. */
function noteNovelties(world: World, sp: SpeciesInfo, a: KindMean): void {
  for (const { gene, noun } of NOVELTIES) {
    if (a.genome[gene] < NOVELTY_AT || sp.marks?.includes(gene)) continue;
    const first = !world.species.some((o) => o.marks?.includes(gene) && o.origin !== 'sea');
    (sp.marks ??= []).push(gene);
    const x = Math.min(world.size - 1, Math.round(a.x));
    const y = Math.min(world.size - 1, Math.round(a.y));
    world.events.push({ tick: world.tick, type: 'novelty', significance: first ? 5 : 4, title: `The ${sp.name} have evolved ${noun}${first ? ': the first on the island to do so' : ''}`, detail: { species: sp.id, feature: noun, first, kind: describeGenome(a.genome), members: a.n, centre: regionName(world, x, y) }, refKind: 'species', refId: sp.id, x, y });
  }
}

/** Record the moment the typical member of a kind first has a new body plan. A kind that inherits one from its parent is not news. */
function noteAdaptations(world: World): void {
  const means = kindMeans(world);
  for (const sp of world.species) {
    const a = means.get(sp.id);
    if (!a || a.n < 20) continue;
    noteNovelties(world, sp, a);
    const plan = bodyPlan(a.genome);
    if (plan === 'walker' || plan === sp.plan) continue;
    const first = !world.species.some((o) => o.plan === plan);
    // Old news while others already live that way; big news when the way of life had died out.
    const back = !world.species.some((o) => o.plan === plan && o.extinctTick === null);
    sp.plan = plan;
    const x = Math.min(world.size - 1, Math.round(a.x));
    const y = Math.min(world.size - 1, Math.round(a.y));
    world.events.push({
      tick: world.tick,
      type: 'adaptation',
      significance: first ? 5 : back ? 4 : 3,
      title: `The ${sp.name} ${PLAN_NEWS[plan][0]}${first ? `: ${PLAN_NEWS[plan][1]}` : ''}`,
      detail: { species: sp.id, plan, first, kind: describeGenome(a.genome), members: a.n, centre: regionName(world, x, y) },
      refKind: 'species',
      refId: sp.id,
      x,
      y,
    });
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
    significance: type === 'evolution' ? 4 : 3,
    title: `${title}, ${/^[aeiou]/.test(describeGenome(genome)) ? 'an' : 'a'} ${describeGenome(genome)}`,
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
  [Gene.Swim]: 'fitness for water',
  [Gene.Wing]: 'wing',
  [Gene.Neck]: 'length of neck',
  [Gene.Horn]: 'horn',
  [Gene.Venom]: 'venom',
  [Gene.Glow]: 'light of its own',
  [Gene.Sail]: 'sail',
};

// ---------------------------------------------------------------- think ---

/** The nearest male of her kind within earshot (two and a half times as far as she sees), looking outwards ring by ring. -1 if there is none. */
function callFor(world: World, s: number, sense: number): number {
  const L = world.life;
  const { nb, head } = world.cache;
  const x = L.x[s];
  const y = L.y[s];
  const bx = (x | 0) >> 2;
  const by = (y | 0) >> 2;
  const sp = L.species[s];
  let best = -1;
  let bestD = sense * sense * 6.25;
  const far = Math.ceil((sense * 2.5) / BUCKET);
  for (let ring = 0; ring <= far; ring++) {
    // Everything in this ring is at least this far off.
    if (best >= 0 && ((ring - 1) * BUCKET) ** 2 > bestD) break;
    for (let yy = Math.max(0, by - ring); yy <= Math.min(nb - 1, by + ring); yy++) {
      const edge = yy === by - ring || yy === by + ring;
      for (let xx = bx - ring; xx <= bx + ring; xx += edge || ring === 0 ? 1 : 2 * ring) {
        if (xx < 0 || xx >= nb) continue;
        for (let t = head[yy * nb + xx]; t >= 0; t = L.next[t]) {
          if (L.species[t] !== sp || L.sex[t] !== 1) continue;
          const d2 = (L.x[t] - x) ** 2 + (L.y[t] - y) ** 2;
          if (d2 >= bestD || L.age[t] < L.maturity[t] || L.cool[t] !== 0 || L.energy[t] <= L.emax[t] * 0.4 || !suits(L, s, t) || !canEnter(world, s, L.x[t], L.y[t])) continue;
          best = t;
          bestD = d2;
        }
      }
    }
  }
  return best;
}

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
  const lift = L.lift[s];
  const swim = L.swim[s];
  const atSea = isSea(world, i);
  const afloat = isDeep(world, i);
  if (afloat && L.act[s] !== Act.Flee && !canRest(world, s, x, y)) {
    // Over water it cannot settle on: carry on to where it was going, or turn for land.
    if (!canRest(world, s, L.tx[s], L.ty[s]) || (L.act[s] !== Act.Wander && L.act[s] !== Act.SeekFood)) headAshore(world, s);
    return;
  }
  const sense = L.sense[s] * (1 + 0.35 * lift); // a bird's-eye view
  const sense2 = sense * sense;
  const sp = L.species[s];
  const mass = L.mass[s];
  const aggr = g[o + Gene.Aggression] / 255;
  const adult = L.age[s] >= L.maturity[s];
  const meat = L.meatEff[s];
  const plant = L.plantEff[s];
  const teamed = L.know[s * TECHS + Tech.Pack] > 0;
  const wantPrey = L.hunts[s] === 1 && L.rest[s] === 0 && ef < (plant < 0.3 ? 0.7 : 0.5);
  // A team takes on what none of them could alone.
  const preyLimit = mass * (0.6 + 1.2 * aggr) * (teamed ? 1.7 : 1);
  const cold = stat.baseTemp[i] + cache.tOffset < -2;
  const pref = L.prefer[s];
  const female = L.sex[s] === 0;
  const fertile = adult && female && L.gest[s] === 0 && L.cool[s] === 0 && ef > breedsAt(L, s) && L.health[s] > 50;

  // ---- Look around ----
  let threat = -1;
  let threatD = 1e9;
  let prey = -1;
  let preyD = 1e9;
  let mate = -1;
  let mateD = 1e9;
  let kin = 0;
  let kinAdults = 0;
  let pal = -1;
  let palD = 1e9;
  let model = -1;
  let rival = -1;
  let kx = 0;
  let ky = 0;
  let scanned = 0;
  const nb = cache.nb;
  const r = Math.ceil(sense / BUCKET);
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
        if (d2 > sense2) continue;
        if (L.doing[t] !== 0 && L.doing[t] <= TECHS && d2 < 40 && (model < 0 || rng.next() < 0.5)) model = t;
        if (d2 < 5 && L.ill[t] !== 0 && L.ill[s] === 0 && L.strain[s] !== L.strain[t] && rng.next() < 0.05) infect(world, s, L.strain[t], t);
        if (L.species[t] === sp) {
          kin++;
          if (d2 < palD) {
            pal = t;
            palD = d2;
          }
          if (L.age[t] >= L.maturity[t]) kinAdults++;
          kx += dx;
          ky += dy;
          if (fertile && L.sex[t] === 1 && d2 < mateD && suits(L, s, t) && canEnter(world, s, L.x[t], L.y[t]) && L.age[t] >= L.maturity[t] && L.cool[t] === 0 && L.energy[t] > L.emax[t] * 0.4) {
            mate = t;
            mateD = d2 * (1 - habit(world, t, Way.Charm, i)) * (1 - 0.4 * (L.genome[t * GENES + Gene.Glow] / 255)) * (1.3 - 0.35 * (L.genome[t * GENES + Gene.Crest] / 255) - 0.5 * (L.rank[t] / 255)); // a shining, crested or winning suitor seems nearer
          }
          // Parasites pass between close neighbours.
          if (d2 < 2.25 && L.parasites[t] > L.parasites[s] + 20 && rng.next() < 0.03) L.parasites[s] += 5;
        } else {
          // A different kind, but perhaps close enough to breed with: how close depends on her choosiness.
          if (fertile && L.sex[t] === 1 && d2 < mateD && suits(L, s, t) && canEnter(world, s, L.x[t], L.y[t]) && L.age[t] >= L.maturity[t] && L.cool[t] === 0 && L.energy[t] > L.emax[t] * 0.4) {
            const tolerance = 4 + 26 * (1 - g[o + Gene.Choosiness] / 255);
            if (geneticDistance(g, o, L.genome, t * GENES) < tolerance) {
              mate = t;
              mateD = d2 * 1.5; // her own kind is still preferred when one is about
            }
          }
          // A hunter on the chase is alarming from afar; one merely passing by only when close.
          if (L.hunts[t] && L.mass[t] * (0.6 + 1.2 * (L.genome[t * GENES + Gene.Aggression] / 255)) >= mass) {
            const alarm = L.act[t] === Act.Hunt ? d2 : d2 * 4;
            // Hunters that cannot follow it into the water are no threat there.
            if (alarm < threatD && (!afloat || canEnter(world, t, x, y))) {
              threat = t;
              threatD = alarm;
            }
          }
          if (wantPrey && L.mass[t] <= preyLimit && L.genome[t * GENES + Gene.Diet] < g[o + Gene.Diet] + 64 && canEnter(world, s, L.x[t], L.y[t])) {
            // A hunter singles out the young and the weak rather than simply the nearest.
            const easy = L.age[t] < L.maturity[t] || L.health[t] < 60 || L.energy[t] < L.emax[t] * 0.3;
            let cost = (easy ? d2 * 0.35 : d2) * (1.5 - contrast(world, t, (L.y[t] | 0) * size + (L.x[t] | 0), cold)); // what blends in is passed by
            // …and looks first for the kind it has learned to catch, so rarer prey are often passed over.
            if (pref !== 0 && L.species[t] !== pref) cost *= 3;
            if (cost < preyD) {
              prey = t;
              preyD = cost;
            }
          }
        }
        if (++scanned >= 40) break scan;
      }
    }
  }
  // Calls and scent carry further than sight: a female ready to breed who sees no male can find a distant one.
  if (fertile && mate < 0) mate = callFor(world, s, sense);
  // Crowding breeds parasites.
  if (kin > 8 && L.parasites[s] < 10 && rng.next() < 0.004) L.parasites[s] = 10;

  // ---- Decide ----
  // Desperate animals take risks: thirst and hunger shrink the distance at which they bolt.
  const desperate = L.water[s] < 22 || ef < 0.25;
  // A creature that has survived an attack keeps its distance for a long time afterwards.
  const caution = sense * (0.35 + 0.65 * (g[o + Gene.Caution] / 255)) * (1.3 - 0.6 * (L.bold[s] / 255)) * (1 + 0.7 * (L.wary[s] / 255)) * (desperate ? 0.35 : 1) * Math.exp((L.instinct[s * INSTINCTS + Instinct.Flee] - 128) / 100);
  if (threat >= 0 && threatD < caution * caution) {
    const ddx = L.x[threat] - x;
    const ddy = L.y[threat] - y;
    const d = Math.sqrt(ddx * ddx + ddy * ddy) || 1;
    if (L.act[s] !== Act.Flee) fear(L, s, x, y, 30);
    if (kinAdults >= 3 && adult && threatD < 60 && tries(world, s, Tech.Mob)) {
      L.target[s] = threat;
      L.targetId[s] = L.id[threat];
      L.timer[s] = 0;
      L.act[s] = Act.Mob;
      return;
    }
    if (L.act[s] !== Act.Flee && tries(world, s, Tech.Refuge) && toRefuge(world, s, ddx / d, ddy / d)) return;
    let fx = x - ((L.x[threat] - x) / d) * 8;
    let fy = y - ((L.y[threat] - y) / d) * 8;
    if (!canEnter(world, s, fx, fy)) {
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
  if ((act === Act.Hunt || act === Act.Stalk) && ef > 0.08) return; // committed to the chase
  if (act === Act.Fight || act === Act.Mob) return; // until it is settled
  if (model >= 0) watchOther(world, s, model);
  if (pal >= 0) keepCompany(world, s, pal, palD, ef);
  if (act === Act.Drink && L.water[s] < 95 && !(ef < 0.25 && L.water[s] > 40)) return;

  const water = L.water[s];
  if ((act === Act.Craft || act === Act.Trek || act === Act.Bond) && water > 25) return; // busy
  // Somebody on its ground? Only those who hold ground care, and never about a friend.
  if (pal >= 0 && adult && L.homeX[s] !== 0 && palD < 90 && L.age[pal] >= L.maturity[pal] && (x - L.homeX[s]) ** 2 + (y - L.homeY[s]) ** 2 < 500 && bondOf(L, s, L.id[pal]) < 135) rival = pal;
  const grown = L.age[s] >= L.maturity[s] * 0.7;
  const child = !grown && L.motherId[s] !== 0 && L.motherSlot[s] >= 0 && L.id[L.motherSlot[s]] === L.motherId[s];
  const comfort = Math.abs(stat.baseTemp[i] + cache.tOffset - (-5 + 40 * (g[o + Gene.Thermal] / 255)));
  // Hunters hold territories: where too many adults already share the ground, none breed.
  const courting = mate >= 0 && !(meat > 0.5 && kinAdults > 2 + Math.round((g[o + Gene.Social] / 255) * 6));
  const goal = choose(world, s, { ef, water: water / 100, grazer: plant > 0.3, strain: comfort, mate: courting, pal: pal >= 0 && palD < 60, rival: rival >= 0, young: child, dark: world.tick % 144 < 30 || world.tick % 144 > 118 });

  if (goal === Goal.Drink) {
    if (drinkRate(world, s, i) > 0) {
      L.act[s] = Act.Drink;
      return;
    }
    if (L.act[s] !== Act.SeekWater && atSea) headAshore(world, s); // fresh water is on land
    L.act[s] = Act.SeekWater;
    return;
  }

  if (goal === Goal.Eat) {
    let poorPatch = -1;
    if (L.hoard[s] > 60 && ef < 0.6 && canRest(world, s, L.hoardX[s], L.hoardY[s]) && (L.hoardX[s] - x) ** 2 + (L.hoardY[s] - y) ** 2 < 3600 && tries(world, s, Tech.Cache)) {
      begin(L, s, Tech.Cache, L.hoardX[s] + 0.5, L.hoardY[s] + 0.5);
      return;
    }
    // Carrion close by?
    if (meat > 0.04) {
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
      if (best >= 0 && canRest(world, s, best % size, (best / size) | 0)) {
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
      // In thick cover, one that knows how lets the prey come to it.
      L.act[s] = world.vegetation[i] > 80 && preyD > 6 && preyD < 90 && tries(world, s, Tech.Ambush) ? Act.Stalk : Act.Hunt;
      return;
    }
    if (plant > 0.15) {
      // Already feeding on a patch that pays: stay on it rather than chasing slightly greener grass.
      if (act === Act.Graze && cropRate(world, s, i) * VEG_ENERGY * plant > L.basal[s] * 1.15) {
        const ddx = L.tx[s] - x;
        const ddy = L.ty[s] - y;
        if (ddx * ddx + ddy * ddy < 0.3) return;
      }
      const reach = L.reach[s];
      let best = -1;
      let bestScore = 30;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = cy + dy;
        if (yy < 0 || yy >= size) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = cx + dx;
          if (xx < 0 || xx >= size) continue;
          const j = yy * size + xx;
          const w = stat.water[j];
          if (w !== Water.Land && (w === Water.River || world.vegetation[j] <= GRAZE_FLOOR || !canRest(world, s, xx, yy))) continue;
          const score = (w === Water.Land ? usableVeg(reach, world.vegetation[j]) : world.vegetation[j] * (0.5 + 0.5 * swim)) - (dx * dx + dy * dy) * 3;
          if (score > bestScore) {
            bestScore = score;
            best = j;
          }
        }
      }
      // Graze only where it pays; otherwise remember the best poor patch and look further afield first.
      // Two at one patch when there is little to go round: the hot-tempered do not share.
      if (pal >= 0 && palD < 3 && adult && ef < 0.6 && L.age[pal] >= L.maturity[pal] && bondOf(L, s, L.id[pal]) < 165 && rng.next() < 0.035 * (L.temper[s] / 255) ** 2) {
        challenge(world, s, pal);
        return;
      }
      if (best >= 0 && cropRate(world, s, best) * VEG_ENERGY * plant > L.basal[s] * 1.15) {
        // Each to its own corner of the patch, so a herd does not end up on one point.
        L.tx[s] = (best % size) + 0.15 + 0.7 * ((L.id[s] * 0.618034) % 1);
        L.ty[s] = ((best / size) | 0) + 0.15 + 0.7 * ((L.id[s] * 0.754878) % 1);
        L.act[s] = Act.Graze;
        return;
      }
      poorPatch = best;
    }
    // Easy food is not to be had: whatever else it knows how to do comes into its own.
    if (ef < 0.7 && livelihood(world, s, i, ef, poorPatch)) return;
    // Nothing in reach: head for the most promising neighbouring region.
    if (act === Act.SeekFood) return;
    if (ef < 0.55 && rng.next() < 0.25 && setOut(world, s, false)) return;
    if (plant < 0.2) {
      // A hunter with nothing in sight follows tracks and scent toward herds further off, or else ranges widely.
      if (rng.next() < 0.6 && towardPrey(world, s)) return;
      wanderTarget(world, s, 14);
      if (L.act[s] === Act.Wander) L.act[s] = Act.SeekFood;
      return;
    }
    if (swim > 0.2 && stat.waterDist[i] <= 2 && rng.next() < 0.2 && downstream(world, s)) return;
    const blocks = cache.blocks;
    const bbx = cx >> 4;
    const bby = cy >> 4;
    const opt = -5 + 40 * (g[o + Gene.Thermal] / 255);
    const foodReach = L.reach[s];
    // Animals at home in the shallows weigh them against the land; flyers survey further around.
    const far = lift >= CAN_FLY ? 2 : 1;
    let bestSea = false;
    let bestB = -1;
    let bestV = -1e9;
    for (let dy = -far; dy <= far; dy++) {
      const yy = bby + dy;
      if (yy < 0 || yy >= blocks) continue;
      for (let dx = -far; dx <= far; dx++) {
        const xx = bbx + dx;
        if (xx < 0 || xx >= blocks) continue;
        const b = yy * blocks + xx;
        const centre = Math.min(size - 1, yy * BLOCK + 8) * size + Math.min(size - 1, xx * BLOCK + 8);
        const onLand = cache.lowFoodMap[b] + (cache.foodMap[b] - cache.lowFoodMap[b]) * foodReach;
        const inSea = swim >= 0.1 ? cache.seaMap[b] * (0.3 + 0.9 * swim) : 0;
        if (isSea(world, centre) && inSea === 0 && (far === 1 || onLand === 0)) continue;
        const v = plant * (inSea > onLand ? inSea : onLand) - Math.abs(stat.baseTemp[centre] + cache.tOffset - opt) * 1.5 - dread(L, s, xx * BLOCK + 8, yy * BLOCK + 8) * 0.35 + rng.next() * 12;
        if (v > bestV) {
          bestV = v;
          bestB = b;
          bestSea = inSea > onLand;
        }
      }
    }
    if (poorPatch >= 0 && (bestB < 0 || bestB === bby * blocks + bbx)) {
      // Nowhere better within reach: make do with what is here.
      L.tx[s] = (poorPatch % size) + 0.15 + 0.7 * ((L.id[s] * 0.618034) % 1);
      L.ty[s] = ((poorPatch / size) | 0) + 0.15 + 0.7 * ((L.id[s] * 0.754878) % 1);
      L.act[s] = Act.Graze;
      return;
    }
    if (bestB >= 0) {
      // The shallows are a narrow strip: it takes a few looks to pick a spot in them.
      for (let k = bestSea ? 6 : 1; k > 0; k--) {
        const tx = (bestB % blocks) * BLOCK + 3 + rng.next() * 10;
        const ty = ((bestB / blocks) | 0) * BLOCK + 3 + rng.next() * 10;
        if (!canRest(world, s, tx, ty) || (bestSea && k > 1 && !isDeep(world, (ty | 0) * size + (tx | 0)))) continue;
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
    if (goal === Goal.Comfort && rng.next() < 0.3 && setOut(world, s, true)) return;
    if (here > 12 && act !== Act.Wander) {
      let bestD = here - 1;
      let bx = -1;
      let by = -1;
      for (let k = 0; k < 8; k++) {
        const tx = x + DIRX[k] * 7;
        const ty = y + DIRY[k] * 7;
        if (!canRest(world, s, tx, ty)) continue;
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

  // ---- Doing well here: worth remembering, and for those who hold ground, worth keeping ----
  if (ef > 0.8 && comfort < 9 && rng.next() < 0.02) {
    favour(L, s, x, y, 25);
    if (adult && L.homeX[s] === 0 && L.leaderId[s] === 0 && (meat > 0.5 || L.temper[s] > 170) && rng.next() < 0.3) {
      L.homeX[s] = cx;
      L.homeY[s] = cy;
      note(world, s, LifeNote.Settled, cx * 65536 + cy);
    }
  }
  if (goal === Goal.Ground && rival >= 0) {
    challenge(world, s, rival);
    return;
  }
  if (goal === Goal.Company && pal >= 0) {
    L.target[s] = pal;
    L.targetId[s] = L.id[pal];
    L.timer[s] = 0;
    L.act[s] = Act.Bond;
    return;
  }
  if (goal === Goal.Lead && L.leaderId[s] !== 0) {
    const l = L.leaderSlot[s];
    if (l >= 0 && L.id[l] === L.leaderId[s]) {
      // Where the one in front goes on a journey, the others go too, and so come to know the way.
      const on = L.act[l] === Act.Trek;
      const tx = (on ? L.tx[l] : L.x[l]) + rng.range(-4, 4);
      const ty = (on ? L.ty[l] : L.y[l]) + rng.range(-4, 4);
      if ((tx - x) ** 2 + (ty - y) ** 2 > 20 && canRest(world, s, tx, ty)) {
        L.tx[s] = tx;
        L.ty[s] = ty;
        L.timer[s] = 0;
        L.act[s] = on ? Act.Trek : Act.Wander;
        return;
      }
    }
  }
  if (goal === Goal.Explore && adult && rng.next() < 0.04 && setOut(world, s, false)) return;

  // ---- Comfortable: family, courtship, company ----
  if (!adult && L.motherId[s] !== 0) {
    const m = L.motherSlot[s];
    if (m >= 0 && L.id[m] === L.motherId[s] && g[o + Gene.Care] > 50 && L.age[s] < L.maturity[s] * 0.7) {
      L.act[s] = Act.Follow;
      return;
    }
  }
  if (courting) {
    L.target[s] = mate;
    L.targetId[s] = L.id[mate];
    L.act[s] = Act.SeekMate;
    return;
  }
  if (ef < 0.92 && plant > 0.3 && cropRate(world, s, i) * VEG_ENERGY * plant > L.basal[s]) {
    L.tx[s] = x;
    L.ty[s] = y;
    L.act[s] = Act.Graze;
    return;
  }
  if (kin > 0 && L.warmth[s] > 90) {
    const hx = kx / kin;
    const hy = ky / kin;
    if (hx * hx + hy * hy > 9 && canRest(world, s, x + hx * 0.7, y + hy * 0.7)) {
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
      // Hunters live far apart, and call and scent-mark across whole territories.
      const span = meat > 0.5 ? 16 : 4;
      for (let dy = -span; dy <= span; dy++) {
        const yy = bby + dy;
        if (yy < 0 || yy >= blocks) continue;
        for (let dx = -span; dx <= span; dx++) {
          const xx = bbx + dx;
          if (xx < 0 || xx >= blocks) continue;
          const score = males[yy * blocks + xx] / (1 + Math.abs(dx) + Math.abs(dy));
          if (score > bestN) {
            bestN = score;
            bestB = yy * blocks + xx;
          }
        }
      }
      if (bestB >= 0 && (span === 4 || rng.next() < 0.7)) {
        const tx = (bestB % blocks) * BLOCK + 4 + rng.next() * 8;
        const ty = ((bestB / blocks) | 0) * BLOCK + 4 + rng.next() * 8;
        if (canRest(world, s, tx, ty)) {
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

/** Settle down to a technique at a spot. */
function begin(L: Life, s: number, k: Tech, x: number, y: number): void {
  L.tx[s] = x;
  L.ty[s] = y;
  L.target[s] = -10 - k;
  L.timer[s] = 0;
  L.act[s] = Act.Craft;
}

/** The sea or lake cell with the most growing in it within two steps, or -1. */
function weedBeside(world: World, i: number): number {
  const { size, vegetation } = world;
  let best = -1;
  for (const j of [i - 1, i + 1, i - size, i + size, i - 2, i + 2, i - 2 * size, i + 2 * size]) if (j >= 0 && j < vegetation.length && isDeep(world, j) && vegetation[j] > 25 && (best < 0 || vegetation[j] > vegetation[best])) best = j;
  return best;
}

/** Turn to a learned way of getting food, or, now and then, stumble on one. */
function livelihood(world: World, s: number, i: number, ef: number, patch: number): boolean {
  const L = world.life;
  const { rng } = world;
  const x = L.x[s];
  const y = L.y[s];
  const land = !isDeep(world, i);
  const roots = land && world.soil[i] > 70 && world.stat.water[i] === Water.Land;
  const shore = land && world.stat.waterDist[i] !== 255 && weedBeside(world, i) >= 0;
  const tree = patch >= 0 && world.vegetation[patch] > 118 && L.reach[s] < 0.7;
  if (tree && tries(world, s, Tech.Bark)) return begin(L, s, Tech.Bark, (patch % world.size) + 0.5, ((patch / world.size) | 0) + 0.5), true;
  if (shore && tries(world, s, Tech.Shore)) return begin(L, s, Tech.Shore, x, y), true;
  if (roots && tries(world, s, Tech.Roots)) return begin(L, s, Tech.Roots, x, y), true;
  // Hunger makes experimenters, the curious and quick far more than the rest.
  if (rng.next() < 1.4e-5 * (0.2 + (1.6 * L.curious[s]) / 255) * (0.5 + L.genome[s * GENES + Gene.Learning] / 255) * (ef < 0.35 ? 2 : 1)) {
    if (tree && rng.next() < 0.5) discover(world, s, Tech.Bark);
    else if (shore) discover(world, s, Tech.Shore);
    else if (roots) discover(world, s, Tech.Roots);
  }
  return false;
}

/** Set out on a long journey: to the best place it remembers that is not here, or, for the bold, into the unknown. */
function setOut(world: World, s: number, climate: boolean): boolean {
  const L = world.life;
  const { rng, size, stat, cache } = world;
  const x = L.x[s];
  const y = L.y[s];
  const opt = -5 + 40 * (L.genome[s * GENES + Gene.Thermal] / 255);
  let bx = -1;
  let by = -1;
  let most = 30;
  for (let k = s * PLACES; k < (s + 1) * PLACES; k++) {
    if (!L.goodV[k] || (L.goodX[k] - x) ** 2 + (L.goodY[k] - y) ** 2 < 900) continue;
    const off = Math.abs(stat.baseTemp[L.goodY[k] * size + L.goodX[k]] + cache.tOffset - opt);
    const v = L.goodV[k] - dread(L, s, L.goodX[k], L.goodY[k]) - (climate ? off * 12 : off * 3);
    if (v > most && canRest(world, s, L.goodX[k], L.goodY[k])) most = v, bx = L.goodX[k], by = L.goodY[k];
  }
  if (bx < 0) {
    if (rng.next() > (L.bold[s] / 255) * (0.3 + (0.7 * L.curious[s]) / 255)) return false;
    for (let k = 0; k < 6 && bx < 0; k++) {
      const a = rng.next() * TAU;
      const d = rng.range(35, 110) * (L.lift[s] >= CAN_FLY ? 2 : 1);
      const tx = x + Math.cos(a) * d;
      const ty = y + Math.sin(a) * d;
      if (!canRest(world, s, tx, ty) || dread(L, s, tx, ty) > 60) continue;
      if (climate && Math.abs(stat.baseTemp[(ty | 0) * size + (tx | 0)] + cache.tOffset - opt) > 9) continue;
      bx = tx;
      by = ty;
    }
    if (bx < 0) return false;
  }
  L.tx[s] = bx;
  L.ty[s] = by;
  L.timer[s] = 0;
  L.act[s] = Act.Trek;
  return true;
}

/** Make for deep water or the thickest cover on the far side from danger. */
function toRefuge(world: World, s: number, dx: number, dy: number): boolean {
  const L = world.life;
  const { size } = world;
  let best = 105;
  let bx = -1;
  let by = -1;
  for (let k = 0; k < 8; k++) {
    if (DIRX[k] * dx + DIRY[k] * dy > 0.35) continue;
    for (const d of [4, 9]) {
      const tx = L.x[s] + DIRX[k] * d;
      const ty = L.y[s] + DIRY[k] * d;
      if (!canRest(world, s, tx, ty)) continue;
      const j = (ty | 0) * size + (tx | 0);
      const v = isDeep(world, j) ? 235 : world.vegetation[j];
      if (v > best) best = v, bx = tx, by = ty;
    }
  }
  if (bx < 0) return false;
  L.tx[s] = bx;
  L.ty[s] = by;
  L.act[s] = Act.Flee;
  L.timer[s] = 1; // it is using what it knows
  return true;
}

function challenge(world: World, s: number, t: number): void {
  const L = world.life;
  L.target[s] = t;
  L.targetId[s] = L.id[t];
  L.timer[s] = 0;
  L.act[s] = Act.Fight;
}

/** How a contest between two of a kind goes: size, standing, condition, horns, nerve and luck. */
function might(world: World, s: number): number {
  const L = world.life;
  return L.mass[s] * (0.5 + L.rank[s] / 200) * (0.5 + L.health[s] / 200) * (1 + (0.5 * L.genome[s * GENES + Gene.Horn]) / 255) * (0.8 + (0.4 * L.bold[s]) / 255) * (0.55 + 0.9 * world.rng.next());
}
function settleFight(world: World, a: number, b: number): void {
  const L = world.life;
  const [w, l] = might(world, a) >= might(world, b) ? [a, b] : [b, a];
  world.watch.society.fights++;
  L.health[l] -= 3 + 9 * world.rng.next() * (1 + L.genome[w * GENES + Gene.Horn] / 255);
  L.health[w] -= 2 * world.rng.next();
  L.energy[a] *= 0.985;
  L.energy[b] *= 0.985;
  shift(L.rank, w, 12);
  shift(L.rank, l, -12);
  shift(L.bold, w, 3);
  shift(L.temper, w, 2);
  shift(L.bold, l, -5);
  bond(world, w, l, -14);
  bond(world, l, w, -26);
  if (world.rng.next() < 0.25) note(world, w, LifeNote.Won, L.id[l]);
  if (world.rng.next() < 0.25) note(world, l, LifeNote.Lost, L.id[w]);
  // The loser gives ground, and if it was fighting for its home, it has lost that too.
  if (L.homeX[l] !== 0 && (L.x[l] - L.homeX[l]) ** 2 + (L.y[l] - L.homeY[l]) ** 2 < 500) L.homeX[l] = L.homeY[l] = 0;
  const dx = L.x[l] - L.x[w] || 0.1;
  const dy = L.y[l] - L.y[w] || 0.1;
  const d = Math.hypot(dx, dy);
  const [tx, ty] = [L.x[l] + (dx / d) * 9, L.y[l] + (dy / d) * 9];
  if (canRest(world, l, tx, ty)) {
    L.tx[l] = tx;
    L.ty[l] = ty;
    L.act[l] = Act.Flee;
    L.timer[l] = 0;
  } else L.act[l] = Act.Idle;
  L.act[w] = Act.Idle;
}

/** Fall sick with a strain, caught from `from` (-1: from nobody), if it takes to this blood at all. */
export function infect(world: World, s: number, strain: number, from = -1): boolean {
  const L = world.life;
  const spell = world.spells.find((p) => p.kind === 'plague' && (p.id % 255) + 1 === strain);
  if (!spell?.host || L.strain[s] === strain || L.ill[s]) return false;
  if (geneticDistance(L.genome, s * GENES, spell.host, 0) > 9 + 7 * spell.power) return false;
  L.ill[s] = 90 + world.rng.int(120);
  L.strain[s] = strain;
  note(world, s, LifeNote.Sick, strain);
  if (from >= 0) spell.species ??= L.species[from];
  return true;
}

/** Water taken in per tick of drinking here: freely at fresh water, a little from dew where there is none, and salt water only by true sea animals. */
function drinkRate(world: World, s: number, i: number): number {
  const m = world.moisture[i];
  if (isSea(world, i)) {
    const salt = (world.life.swim[s] - 0.35) * 3;
    return salt <= 0 ? 0 : salt >= 1 ? 15 : 15 * salt;
  }
  const d = world.stat.waterDist[i];
  if (d <= 1 || m > 215) return 15;
  // No river or lake on this ground at all (a small island): dew and rain pools have to do.
  return d === 255 && m > 80 ? (15 * (m - 80)) / 135 : 0;
}

/** Whether a male's build is close enough to hers: animals with very different limbs do not court, and how different depends on her choosiness. */
function suits(L: Life, s: number, t: number): boolean {
  const a = s * GENES;
  const b = t * GENES;
  const most = 130 - 90 * (L.genome[a + Gene.Choosiness] / 255);
  for (let g = Gene.Swim; g <= Gene.Neck; g++) {
    const d = L.genome[a + g] - L.genome[b + g];
    if (d > most || d < -most) return false;
  }
  return true;
}

// ----------------------------------------------------------------- tick ---

/** One tick of life for every creature. */
export function lifeStep(world: World): void {
  const L = world.life;
  if (L.alive === 0) return;
  const { stat, size, cache, rng } = world;
  const tick = world.tick;
  const date = worldDate(tick);
  const tSeason = seasonalOffset(date.yearPhase) + climateOffset(world);
  const spells = thermalSpells(world);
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

  if (L.mindless) awaken(world);
  if (L.tame) loosen(world);
  const hourly = tick % 6 === 0;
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
    const local = spells.length ? spellTemp(spells, L.x[s], L.y[s]) : 0;
    const temp = stat.baseTemp[i] + tOff + local;
    // Comfort is judged on the day's average temperature; nights and noons are ridden out.
    const kept = L.custom[s * CUSTOMS] !== 0 || L.custom[s * CUSTOMS + 1] !== 0;
    if (kept) habits(world, s, i, KEPT);
    const ways = kept ? KEPT : NO_WAYS;
    const off = Math.abs(stat.baseTemp[i] + tSeason + local - (-5 + 40 * (g[o + Gene.Thermal] / 255))) - 10 - 3 * L.genome[o + Gene.Wing] / 255 - (8 * L.genome[o + Gene.Sail]) / 255 - 20 * ways[Way.Weather]; // …and feathers keep the warmth in
    let burn = L.basal[s] * (young ? 0.6 : 1) * (1 + L.parasites[s] * 0.003) * (L.act[s] === Act.Rest ? 0.75 : 1);
    if (off > 0) burn += L.basal[s] * off * 0.1; // shivering or panting
    burn *= 1 - ways[Way.Spare];
    L.energy[s] -= burn;
    L.water[s] -= 0.25 * (1 - ways[Way.Water]) * (1.3 - 0.8 * (g[o + Gene.Thrift] / 255)) * (temp > 20 ? 1 + (temp - 20) * 0.04 : 1);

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
      hp -= L.lift[s] >= CAN_FLY ? 1 : 8; // flyers mostly rise above it
      cause = Death.Fire;
    }
    if (isDeep(world, i) && !canRest(world, s, L.x[s], L.y[s])) {
      // Staying aloft over water is hard work; without wings it is drowning.
      if (L.lift[s] >= CAN_FLY) L.energy[s] = Math.max(0, L.energy[s] - L.basal[s] * 0.8);
      else {
        hp -= 0.6;
        if (cause < 0) cause = Death.Exposure;
      }
    }
    if (L.ill[s] !== 0) {
      L.energy[s] -= burn * 0.35;
      if (hourly) {
        const spell = world.spells.find((p) => p.kind === 'plague' && (p.id % 255) + 1 === L.strain[s]);
        if (rng.next() < 0.0035 * (0.4 + 1.6 * (spell?.power ?? 0.3)) * (L.health[s] < 60 ? 2 : 1) * (L.energy[s] < emax * 0.3 ? 2 : 1)) {
          hp = 0;
          cause = Death.Disease;
          if (spell) spell.killed++;
        } else if (--L.ill[s] === 0) {
          note(world, s, LifeNote.Recovered, L.strain[s]);
          shift(L.bold, s, 4);
        }
      }
    }
    if (L.parasites[s] > 200) {
      hp -= 0.05;
      if (cause < 0) cause = Death.Disease;
    }
    if (cause < 0 && hp < 100 && L.energy[s] > emax * 0.5 && L.water[s] > 30) hp += 0.05 * (1 + 2 * ways[Way.Heal]);
    if (hp <= 0) {
      kill(world, s, cause < 0 ? Death.Disease : (cause as Death), true);
      continue;
    }
    L.health[s] = hp > 100 ? 100 : hp;

    if (L.cool[s] > 0) L.cool[s]--;
    if (L.rest[s] > 0) L.rest[s]--;
    if (L.seeds[s] > 0) L.seeds[s]--;
    // Young cannot be born over water unless the mother truly lives in it: others wait until they are ashore.
    if (L.gest[s] > 0 && (L.gest[s] > 1 || !isSea(world, i) || L.swim[s] >= SEA_BIRTH) && --L.gest[s] === 0) giveBirth(world, s);

    // Slow processes, once a day per creature.
    if ((L.age[s] + s) % TICKS_PER_DAY === 0 && L.parasites[s] > 0) {
      const p = L.parasites[s];
      L.energy[s] = Math.max(0, L.energy[s] - (p / 255) * 0.06 * emax);
      if (ways[Way.Clean] !== 0) L.parasites[s] = Math.max(1, Math.min(255, Math.round(p - 20 * ways[Way.Clean])));
      else if (L.health[s] > 80 && L.energy[s] > emax * 0.7) L.parasites[s] = p > 3 ? p - 3 : 0; // a well-fed body fights them off
      else if (p < 255 && rng.next() < 0.4) L.parasites[s] = p + 1;
    }
    if (L.age[s] === L.maturity[s]) note(world, s, LifeNote.Grown);
    if (cause === Death.Starvation && rng.next() < 0.004) {
      note(world, s, LifeNote.Starving);
      L.goodV.fill(0, s * PLACES, s * PLACES + PLACES); // this country has failed it
    }
    if ((L.age[s] + s) % TICKS_PER_DAY === 0 && L.wary[s] > 0) L.wary[s] = L.wary[s] > 4 ? L.wary[s] - 4 : 0; // fear fades
    // Once a day a curious mind, or a needy one, may do something its own way for the first time.
    if ((L.age[s] + s) % TICKS_PER_DAY === 0 && rng.next() < 7e-6 * (0.2 + L.curious[s] / 100) * (L.energy[s] < emax * 0.45 ? 3 : 1) * (world.spells.length ? insightAt(world, L.x[s], L.y[s]) : 1)) invent(world, s);

    // ---- Mind ----
    // Attention goes where it is needed: those in danger or in pursuit look about every other tick, those feeding or resting less often.
    const busy = L.act[s];
    const every = busy === Act.Flee || busy === Act.Hunt || busy === Act.Mob || busy === Act.Stalk ? 2 : busy === Act.Rest || busy === Act.Bond ? 6 : busy === Act.Graze || busy === Act.Craft ? 4 : 3;
    if (busy === Act.Idle || (tick + s) % every === 0) think(world, s);

    // ---- Action ----
    const pace = L.speed[s] * 0.45;
    switch (L.act[s]) {
      case Act.Flee: {
        const r = moveToward(world, s, L.tx[s], L.ty[s], L.speed[s] * (1 + 0.35 * L.glide[s])); // leaps and glides
        if (r !== 0) {
          // It got away: what it did is worth doing again.
          if (r === 1 && L.wary[s] > 0) {
            if (L.timer[s] === 1) reinforce(world, s, Tech.Refuge, true);
            else if (rng.next() < 0.0006 * (0.3 + L.curious[s] / 255)) discover(world, s, Tech.Refuge);
          }
          L.timer[s] = 0;
          L.act[s] = Act.Idle;
        }
        break;
      }
      case Act.Trek: {
        const r = moveToward(world, s, L.tx[s], L.ty[s], pace * 1.35);
        if (r === 0 && ++L.timer[s] < 900 && L.water[s] > 18) break;
        L.act[s] = Act.Idle;
        world.watch.society.treks++;
        if (r === 1) {
          const v = world.vegetation[(L.y[s] | 0) * size + (L.x[s] | 0)];
          const good = L.hunts[s] ? cache.preyMap[((L.y[s] | 0) >> 4) * cache.blocks + ((L.x[s] | 0) >> 4)] > 1 : v > 60;
          if (good) {
            favour(L, s, L.x[s], L.y[s], 60);
            shift(L.bold, s, 4);
            shift(L.curious, s, 3);
          } else {
            forget(L, s, L.x[s], L.y[s]);
            shift(L.curious, s, -3);
          }
          if (L.timer[s] > 60) note(world, s, LifeNote.Trek, L.timer[s]);
        } else forget(L, s, L.tx[s], L.ty[s]);
        L.timer[s] = 0;
        break;
      }
      case Act.Bond: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || ++L.timer[s] > 14) {
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[t] - L.x[s];
        const dy = L.y[t] - L.y[s];
        if (dx * dx + dy * dy > 2.2) {
          if (moveToward(world, s, L.x[t], L.y[t], pace) === -1) L.act[s] = Act.Idle;
        } else if (L.timer[s] % 5 === 0) {
          bond(world, s, t, 3);
          if (L.health[s] < 100) L.health[s] += 0.1;
          if (L.parasites[t] > 2) L.parasites[t] -= 2; // grooming
          // Play and company are also school.
          if (L.forage[s] < L.forage[t]) L.forage[s]++;
          if (L.hunt[s] < L.hunt[t]) L.hunt[s]++;
        }
        break;
      }
      case Act.Fight: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || ++L.timer[s] > 26) {
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[t] - L.x[s];
        const dy = L.y[t] - L.y[s];
        if (dx * dx + dy * dy > 1.4) {
          if (moveToward(world, s, L.x[t], L.y[t], pace * 1.5) === -1) L.act[s] = Act.Idle;
        } else if (L.act[t] !== Act.Fight) {
          // The other stands or yields.
          if (rng.next() < 0.25 + 0.5 * (L.bold[t] / 255) && L.act[t] !== Act.Flee) {
            L.target[t] = s;
            L.targetId[t] = L.id[s];
            L.timer[t] = 0;
            L.act[t] = Act.Fight;
          } else {
            shift(L.rank, s, 3);
            shift(L.rank, t, -3);
            bond(world, t, s, -6);
            L.act[s] = Act.Idle;
          }
        } else if (L.timer[s] > 8) settleFight(world, s, t);
        break;
      }
      case Act.Mob: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || ++L.timer[s] > 20) {
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[t] - L.x[s];
        const dy = L.y[t] - L.y[s];
        const d2 = dx * dx + dy * dy;
        if (d2 > 200) {
          reinforce(world, s, Tech.Mob, true);
          L.act[s] = Act.Idle;
        } else if (d2 > 1.5) {
          if (moveToward(world, s, L.x[t], L.y[t], L.speed[s] * 0.9) === -1) L.act[s] = Act.Idle;
        } else {
          const n = allies(world, s, Act.Mob);
          if (rng.next() < Math.min(0.8, 0.12 * (n + 1) * skill(L, s, Tech.Mob) * (0.5 + L.mass[s] / L.mass[t]))) {
            // Driven off, and it will think twice about this place.
            L.health[t] -= 4 + 8 * rng.next();
            fear(L, t, L.x[t], L.y[t], 70);
            shift(L.bold, t, -6);
            L.rest[t] = 60;
            L.act[t] = Act.Idle;
            reinforce(world, s, Tech.Mob, true);
            shift(L.bold, s, 4);
          } else {
            L.health[s] -= 5 * rng.next();
            reinforce(world, s, Tech.Mob, false);
          }
          L.act[s] = Act.Idle;
        }
        break;
      }
      case Act.Stalk: {
        const t = L.target[s];
        if (t < 0 || L.id[t] !== L.targetId[s] || ++L.timer[s] > 40) {
          reinforce(world, s, Tech.Ambush, false);
          L.act[s] = Act.Idle;
          L.rest[s] = 5;
          break;
        }
        const d2 = (L.x[t] - L.x[s]) ** 2 + (L.y[t] - L.y[s]) ** 2;
        if (d2 > 160) L.act[s] = Act.Idle;
        else if (d2 < 7) {
          L.timer[s] = 0;
          L.doing[s] = SPRUNG;
          L.act[s] = Act.Hunt;
        }
        break;
      }
      case Act.Craft: {
        craft(world, s, pace);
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
          let bite = Math.floor(cropRate(world, s, j) + rng.next());
          if (bite > v - GRAZE_FLOOR) bite = v - GRAZE_FLOOR;
          if (bite <= 0) break;
          world.vegetation[j] = v - bite;
          // Practice makes a better forager: picking the best shoots, wasting less.
          // Grubs, eggs and insects turn up among the plants, most of all on rich soil, for those able to digest them.
          const grubs = isDeep(world, j) ? 0 : (0.8 * L.meatEff[s] * world.soil[j]) / 255;
          L.energy[s] += bite * VEG_ENERGY * (L.plantEff[s] + grubs) * (0.85 + 0.3 * (L.forage[s] / 255)) * (1 + ways[Way.Feed]);
          if (L.forage[s] < 255 && rng.next() < 0.004 + 0.03 * (g[o + Gene.Learning] / 255)) L.forage[s]++;
          if (L.energy[s] > emax) L.energy[s] = emax;
          // Fresh greens carry water.
          const drunk = L.water[s] + bite * 0.5 * (world.moisture[j] / 255);
          L.water[s] = drunk > 100 ? 100 : drunk;
          if (!isDeep(world, j)) {
            L.seeds[s] = 40;
            // Small feeders and flyers dust themselves with pollen and carry it from plant to plant.
            if (L.mass[s] < 0.7 || L.lift[s] >= CAN_FLY) {
              const b = ((L.y[s] | 0) >> 4) * cache.blocks + ((L.x[s] | 0) >> 4);
              if (cache.pollen[b] < 1) cache.pollen[b] += 0.0015;
            }
            // Plenty: one that knows how puts some by.
            if (L.energy[s] > emax * 0.88 && v > 70) {
              if (L.know[s * TECHS + Tech.Cache] && L.hoard[s] < 250) {
                if (L.hoard[s] === 0) {
                  L.hoardX[s] = L.x[s] | 0;
                  L.hoardY[s] = L.y[s] | 0;
                }
                if ((L.hoardX[s] - L.x[s]) ** 2 + (L.hoardY[s] - L.y[s]) ** 2 < 100) {
                  L.hoard[s] += 1 + Math.round(skill(L, s, Tech.Cache));
                  world.vegetation[j] = Math.max(0, world.vegetation[j] - 1);
                }
              } else if (rng.next() < 1.2e-7 * (L.curious[s] / 40)) discover(world, s, Tech.Cache);
            }
          }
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
        const fang = g[o + Gene.Venom] / 255; // a venomous bite makes up for size
        const horned = L.genome[t * GENES + Gene.Horn] / 255;
        const toxic = L.genome[t * GENES + Gene.Venom] / 255;
        // Others of the hunt close in beside it.
        const sprung = L.doing[s] === SPRUNG;
        L.doing[s] = 0;
        const pack = L.know[s * TECHS + Tech.Pack] ? Math.min(4, allies(world, s, Act.Hunt)) : 0;
        let p = 0.25 + 0.35 * ((L.mass[s] * (1 + 0.6 * fang) * (1 + 0.3 * pack * skill(L, s, Tech.Pack))) / L.mass[t] - 0.6);
        p = p < 0.08 ? 0.08 : p > 0.75 ? 0.75 : p;
        p *= sprung ? 1.15 + 0.35 * skill(L, s, Tech.Ambush) : 1 - 0.6 * (world.vegetation[ti] / 255);
        p *= 1 - habit(world, t, Way.Hide, ti);
        p *= 0.75 + 0.5 * contrast(world, t, ti, stat.baseTemp[ti] + tSeason < -2);
        // Hunters mostly take the young, the old, the weak and the sick; a fit adult usually gets away.
        if (L.age[t] < L.maturity[t]) p *= 1.2;
        else if (L.health[t] < 60 || L.energy[t] < L.emax[t] * 0.3 || L.parasites[t] > 120) p *= 1.5;
        else if (L.age[t] > L.lifespan[t] * 0.8) p *= 1.3;
        else p *= 0.36;
        // Teeth and claws: a body built for meat kills far better than one that merely likes some.
        p *= 0.5 + 0.8 * (g[o + Gene.Diet] / 255) + 0.25 * (g[o + Gene.Horn] / 255);
        p *= (1 - 0.35 * horned) * (1 - 0.45 * toxic) * (1 - 0.6 * (L.genome[t * GENES + Gene.Diet] / 255) ** 2) * (1 + 0.25 * (L.genome[t * GENES + Gene.Glow] / 255));
        // Experience makes a better hunter; horns and plates make a harder kill.
        p *= (0.7 + 0.6 * (L.hunt[s] / 255)) * (1 - 0.55 * (L.genome[t * GENES + Gene.Armor] / 255));
        // Glides and take-offs foil a hunter without wings of its own; a tall neck is easily seen and seized.
        p *= 1 - 0.55 * Math.max(0, L.glide[t] - L.lift[s]);
        p *= 1 + 0.4 * (L.genome[t * GENES + Gene.Neck] / 255);
        // In the water the better swimmer has the edge.
        if (isDeep(world, ti)) p *= Math.max(0.3, Math.min(1.4, 1 + L.swim[s] - L.swim[t]));
        const learnH = g[o + Gene.Learning] / 255;
        const success = rng.next() < p;
        if (sprung) reinforce(world, s, Tech.Ambush, success);
        if (pack) reinforce(world, s, Tech.Pack, success);
        if (success && !sprung && world.vegetation[ti] > 90 && rng.next() < 0.004 * (L.curious[s] / 128)) discover(world, s, Tech.Ambush);
        if (rng.next() < 0.006 * (L.curious[s] / 128) && !pack && allies(world, s, Act.Hunt) > 0) discover(world, s, Tech.Pack);
        const gain = Math.floor((success ? 7 : 2.5) * learnH + rng.next());
        L.hunt[s] = L.hunt[s] + gain > 255 ? 255 : L.hunt[s] + gain;
        if (success) {
          const carcass = 100 * L.mass[t] + L.energy[t] * 0.5;
          const room = (emax - L.energy[s]) / L.meatEff[s];
          const eaten = carcass < room ? carcass : room;
          L.energy[s] += eaten * L.meatEff[s];
          const left = Math.round((carcass - eaten) / CARRION_ENERGY);
          if (left > 0) leaveCarrion(world, ti, left);
          world.census.kills++;
          tallyKill(world, L.species[s], L.species[t]);
          favour(L, s, L.x[s], L.y[s], 20);
          if (rng.next() < 0.1) note(world, s, LifeNote.Kill, L.species[t]);
          else shift(L.bold, s, 1);
          L.prefer[s] = toxic > 0.35 ? 0 : L.species[t];
          L.health[s] -= 40 * toxic; // a meal it will regret
          kill(world, t, Death.Predation, false);
          L.rest[s] = 30;
        } else {
          L.health[s] -= 22 * horned + 18 * (L.genome[t * GENES + Gene.Diet] / 255) ** 2; // gored, or bitten back
          L.health[t] -= 6 + rng.next() * 10;
          // The prey that got away remembers.
          const w = L.wary[t] + 40 + Math.round(90 * (L.genome[t * GENES + Gene.Learning] / 255));
          L.wary[t] = w > 255 ? 255 : w;
          fear(L, t, L.x[t], L.y[t], 110);
          shift(L.bold, t, -4);
          note(world, t, L.health[t] < 70 ? LifeNote.Hurt : LifeNote.Escaped, L.species[s]);
          if (L.species[s] !== L.species[t] && rng.next() < 0.0012 * (L.bold[t] / 100) && allies(world, t, -1) >= 3) discover(world, t, Tech.Mob);
          L.rest[s] = 25;
        }
        L.act[s] = Act.Idle;
        break;
      }
      case Act.SeekWater: {
        const x = L.x[s] | 0;
        const y = L.y[s] | 0;
        let best = stat.waterDist[i];
        if (drinkRate(world, s, i) > 0) {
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
        const drunk = L.water[s] + drinkRate(world, s, i);
        L.water[s] = drunk > 100 ? 100 : drunk;
        if (drunk >= 100) L.act[s] = Act.Idle;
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
        L.gest[s] = Math.min(65535, Math.max(Math.round(L.maturity[s] * 0.5), Math.round(L.lifespan[s] * 0.08)));
        L.mate.set(L.genome.subarray(t * GENES, t * GENES + GENES), o);
        L.sireInstinct.set(L.instinct.subarray(t * INSTINCTS, t * INSTINCTS + INSTINCTS), s * INSTINCTS);
        L.sireId[s] = L.id[t];
        L.sireSp[s] = L.species[t];
        bond(world, s, t, 30);
        bond(world, t, s, 20);
        if (rng.next() < 0.3) note(world, s, LifeNote.Mated, L.id[t]);
        L.cool[t] = 120;
        L.energy[t] -= L.emax[t] * 0.03;
        L.act[s] = Act.Idle;
        break;
      }
      case Act.Follow: {
        const m = L.motherSlot[s];
        if (m < 0 || L.id[m] !== L.motherId[s]) {
          if (L.motherId[s] && L.age[s] < L.maturity[s] * 0.6) {
            note(world, s, LifeNote.Orphaned, L.motherId[s]);
            shift(L.bold, s, rng.next() < 0.5 ? -25 : 20); // it breaks some and hardens others
            shift(L.warmth, s, -15);
          }
          L.motherId[s] = 0;
          L.act[s] = Act.Idle;
          break;
        }
        const dx = L.x[m] - L.x[s];
        const dy = L.y[m] - L.y[s];
        const d2 = dx * dx + dy * dy;
        if (d2 > 3.2) moveToward(world, s, L.x[m], L.y[m], L.speed[s] * 0.8);
        else if (rng.next() < 0.05 * (g[o + Gene.Learning] / 255)) {
          // Watching its mother: the young pick up her skills.
          if (L.forage[s] < L.forage[m]) L.forage[s]++;
          if (L.hunt[s] < L.hunt[m]) L.hunt[s]++;
          if (L.memX[s] === 0) {
            L.memX[s] = L.memX[m];
            L.memY[s] = L.memY[m];
          }
          if (L.goodV[m * PLACES] > 80 && rng.next() < 0.1) favour(L, s, L.x[m], L.y[m], 15);
          bond(world, s, m, 4);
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
    if (((tick + s) & 1) === 0 && atEase(L, s)) makeRoom(world, s, L.act[s]);
  }
}

/** `doing` while an ambush is being sprung. */
const SPRUNG = 101;

/** How many of its own kind stand close by it, doing the same (act -1: doing anything). */
function allies(world: World, s: number, act: number): number {
  const L = world.life;
  const { cache } = world;
  const bx = (L.x[s] | 0) >> 2;
  const by = (L.y[s] | 0) >> 2;
  let n = 0;
  for (let yy = Math.max(0, by - 1); yy <= Math.min(cache.nb - 1, by + 1); yy++) {
    for (let xx = Math.max(0, bx - 1); xx <= Math.min(cache.nb - 1, bx + 1); xx++) {
      for (let t = cache.head[yy * cache.nb + xx], k = 0; t >= 0 && k < 20; t = L.next[t], k++) {
        if (t !== s && L.id[t] !== 0 && L.species[t] === L.species[s] && (act < 0 || L.act[t] === act)) n++;
      }
    }
  }
  return n;
}

/** A place that did not live up to its memory. */
function forget(L: Life, s: number, x: number, y: number): void {
  for (let k = s * PLACES; k < (s + 1) * PLACES; k++) if (L.goodV[k] && (L.goodX[k] - x) ** 2 + (L.goodY[k] - y) ** 2 < 600) L.goodV[k] >>= 1;
}

/** One tick of working for food by a learned technique. Each takes something from the land. */
function craft(world: World, s: number, pace: number): void {
  const L = world.life;
  const { rng, vegetation, soil } = world;
  const k = (-10 - L.target[s]) as Tech;
  const emax = L.emax[s];
  if (k < 0 || k >= TECHS || ++L.timer[s] > 72 || L.energy[s] >= emax * 0.95) {
    L.act[s] = Act.Idle;
    return;
  }
  const r = moveToward(world, s, L.tx[s], L.ty[s], pace * 1.2);
  if (r === 0) return;
  if (r === -1) {
    L.act[s] = Act.Idle;
    return;
  }
  const i = (L.y[s] | 0) * world.size + (L.x[s] | 0);
  const m = Math.pow(L.mass[s], 0.75);
  const good = skill(L, s, k);
  let gain = 0;
  if (k === Tech.Roots) {
    gain = soil[i] > 40 ? 0.26 * m * (soil[i] / 255) * good * Math.max(0.4, L.plantEff[s]) : 0;
    if (gain && rng.next() < 0.05) soil[i]--; // the ground is left torn up
    if (gain && vegetation[i] > 0 && rng.next() < 0.1) vegetation[i]--;
  } else if (k === Tech.Shore) {
    const j = weedBeside(world, i);
    if (j >= 0) {
      gain = 0.24 * m * good * (vegetation[j] / 215) * Math.max(0.45, L.plantEff[s], L.meatEff[s]);
      if (rng.next() < 0.3 * m) vegetation[j]--;
    }
  } else if (k === Tech.Bark) {
    if (vegetation[i] > 100) {
      gain = 0.27 * m * good * L.plantEff[s];
      if (rng.next() < 0.45 * m) vegetation[i] -= 2; // which kills the tree in the end
    }
  } else if (k === Tech.Cache) {
    const take = Math.min(L.hoard[s], 2);
    L.hoard[s] -= take;
    gain = take * 0.6 * m;
  }
  L.energy[s] = Math.min(emax, L.energy[s] + gain);
  const pays = gain > L.basal[s] * 1.05;
  if (L.timer[s] % 12 === 0) reinforce(world, s, k, pays);
  if (!pays && (k === Tech.Cache || L.timer[s] > 12)) L.act[s] = Act.Idle;
}

/** Animals from a world saved before minds: each is given its character, and the ledger opens with them. */
const KEPT = new Float32Array(8);

/** Animals from before instincts were inherited: each kind sets out from somewhere near neutral, in its own direction. */
function loosen(world: World): void {
  const L = world.life;
  const kinds = new Map<number, number[]>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    let mind = kinds.get(L.species[s]);
    if (!mind) kinds.set(L.species[s], (mind = drawInstincts(world, 40)));
    giveInstincts(world, s, mind);
    if (L.gest[s] > 0) L.sireInstinct.set(L.instinct.subarray(s * INSTINCTS, (s + 1) * INSTINCTS), s * INSTINCTS);
    L.derive(s);
  }
  L.tame = false;
}

/**
 * House-keeping between runs: neighbours on the ground become neighbours in memory, which makes looking around a
 * crowded island far quicker, and the places of the dead are closed up. Changes nothing about any animal.
 */
export function gather(world: World): void {
  const L = world.life;
  const nb = world.cache.nb;
  const key = new Float64Array(L.alive);
  let n = 0;
  for (let s = 0; s < L.count; s++) if (L.id[s]) key[n++] = (((L.y[s] | 0) >> 2) * nb + ((L.x[s] | 0) >> 2)) * 0x1000000 + s;
  key.sort();
  const to = L.arrange(Int32Array.from(key, (v) => v % 0x1000000));
  if (world.legend) world.legend.slot = to[world.legend.slot] ?? -1;
}

function awaken(world: World): void {
  const L = world.life;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    newMind(world, s);
    world.ledger.add(L.id[s], L.motherId[s], L.fatherId[s], L.species[s], Math.max(0, world.tick - L.age[s]));
  }
  L.mindless = false;
}

/** Standing, resting, drinking, feeding where it has arrived, or waiting beside its mother. */
function atEase(L: Life, s: number): boolean {
  const act = L.act[s];
  if (act === Act.Graze) return Math.abs(L.tx[s] - L.x[s]) + Math.abs(L.ty[s] - L.y[s]) < 0.1;
  return act === Act.Idle || act === Act.Rest || act === Act.Drink || act === Act.Follow;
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
  for (let k = 0; k < stat.shallow.length; k++) {
    const i = stat.shallow[k];
    if (carrion[i] > 0) carrion[i] = carrion[i] > 3 ? Math.floor(carrion[i] * 0.6) : 0; // currents and small fry
  }
  refreshMaps(world, true);
  if (!world.lifeSeeded) return;
  for (let b = 0; b < world.cache.pollen.length; b++) world.cache.pollen[b] *= 0.9;
  if (!L.mindless) mindsDaily(world);

  const pops = new Map<number, number>();
  for (let s = 0; s < L.count; s++) if (L.id[s] !== 0) pops.set(L.species[s], (pops.get(L.species[s]) ?? 0) + 1);
  const date = worldDate(world.tick);
  if (date.day % 5 === 0) {
    absorbStragglers(world, pops);
    speciate(world, pops);
    noteAdaptations(world);
  }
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
        significance: sp.peak >= 3000 ? 5 : sp.peak >= 600 ? 4 : sp.peak >= 60 ? 2 : 1, // the loss of a short-lived cross is a footnote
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
        significance: 1, // the observatory tells the ones that matter, with their causes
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
