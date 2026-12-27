/** What the experiments do to a world. Everything here happens to a copy in the lab, never to the live island. */
import {
  Act, GENES, Gene, Rng, Water, createWorld, expandWorld, newClimate, seedLife, stir, type World,
} from '../../../packages/engine/src/index.ts';
import { LIFE_FIELDS, LOG, TECHS } from '../../../packages/engine/src/organisms.ts';
import { LifeNote } from '../../../packages/engine/src/annals.ts';
import { MEAT } from './measure.ts';
import type { Job, Sample } from './plan.ts';

/** Share of the map the founding island takes, as for the live world (apps/runner/src/github.ts). */
const FOUNDING_SHARE = 0.75;
export const COLDER = 8;
const FAMINE = 0.12;
const PARTY = 120;
const PUPILS = 30;

export function found(seed: number, size: number): World {
  const world = expandWorld(createWorld(seed, Math.round(size * FOUNDING_SHARE)), size);
  seedLife(world);
  return world;
}

const dice = (n: number) => [Math.imul(n, 0x9e3779b1), Math.imul(n, 0x85ebca77), Math.imul(n, 0xc2b2ae3d), Math.imul(n, 0x27d4eb2f)].map((v) => v >>> 0);
export const shake = (world: World, n: number): void => stir(world, dice(n));

/** State of an experiment beyond the world itself; saved with every checkpoint. */
export interface Lab {
  startTick: number;
  /** C: the chosen kind, and how much colder this land is. */
  kind: number;
  colder: number;
  /** D: daily loss of plants. */
  famine: number;
  /** E: technique followed; holder (low 24 bits of its id) → [came from the group, steps of learning away, 1 learned / 2 found / 0 group / 3 unknown]. */
  tech: number;
  known: [number, [number, number, number]][];
  groupAreas: number;
  done: Record<string, number | string>;
}

const living = (world: World) => {
  const out: number[] = [];
  for (let s = 0; s < world.life.count; s++) if (world.life.id[s] !== 0) out.push(s);
  return out;
};
const grown = (world: World, s: number) => world.life.age[s] >= world.life.maturity[s];
const dietOf = (world: World, s: number) => world.life.genome[s * GENES + Gene.Diet];

/** Taken off the island: no carcass, no cause of death. */
function remove(world: World, slots: number[]): void {
  for (const s of slots) {
    world.ledger.die(world.life.id[s], world.tick, 3);
    world.life.release(s);
  }
}
function draw(rng: Rng, from: number[], n: number): number[] {
  const pool = [...from];
  for (let k = 0; k < Math.min(n, pool.length); k++) {
    const j = k + rng.int(pool.length - k);
    [pool[k], pool[j]] = [pool[j], pool[k]];
  }
  return pool.slice(0, n).sort((a, b) => a - b);
}

function commonest(world: World, pool: number[]): { kind: number; members: number[] } {
  const by = new Map<number, number[]>();
  for (const s of pool) by.set(world.life.species[s], [...(by.get(world.life.species[s]) ?? []), s]);
  const [kind, members] = [...by].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0] ?? [0, []];
  return { kind, members };
}

/** A party of the commonest plant-eating kind on an empty island: the same island and the same landing place whatever its climate. */
function exile(source: World, job: Job, colder: number, lab: Lab): World {
  const { life: S } = source;
  const { kind, members } = commonest(source, living(source).filter((s) => dietOf(source, s) < 0.25 * 255));
  const party = draw(Rng.fromSeed(job.seed * 7919 + 11), members, PARTY);
  const w = createWorld(job.seed + 5000, job.size);
  chill(w, colder);
  w.events = [];
  w.tick = source.tick;
  w.climate = { ...newClimate(), ...structuredClone(source.climate) };
  w.lifeSeeded = true;
  w.nextOrgId = source.nextOrgId;
  w.species = structuredClone(source.species.filter((sp) => sp.id === kind));
  for (const sp of w.species) sp.parent = null, sp.markPop = sp.peak = party.length, sp.markTick = w.tick;
  // One place for them all, the same in the cold land as in the other: good growing land near water.
  const rng = Rng.fromSeed(job.seed * 104729 + 3);
  const { stat, size } = w;
  let site = -1;
  let best = -1;
  for (let k = 0; k < 4000; k++) {
    const i = stat.land[rng.int(stat.land.length)];
    if (stat.water[i] !== Water.Land || stat.waterDist[i] > 8) continue;
    let ok = 0;
    for (let d = 0; d < 24; d++) {
      const j = i + (rng.int(17) - 8) + (rng.int(17) - 8) * size;
      if (j >= 0 && j < size * size && stat.water[j] === Water.Land) ok += w.vegetation[j];
    }
    if (ok > best) best = ok, site = i;
  }
  const L = w.life;
  for (const from of party) {
    const s = L.alloc();
    for (const f of LIFE_FIELDS) {
      const src = S[f] as Uint8Array;
      const per = src.length / S.cap;
      (L[f] as Uint8Array).set(src.subarray(from * per, (from + 1) * per), s * per);
    }
    let x = 0, y = 0;
    for (let k = 0; k < 200; k++) {
      x = (site % size) + rng.range(-8, 8);
      y = Math.floor(site / size) + rng.range(-8, 8);
      const i = Math.floor(y) * size + Math.floor(x);
      if (x >= 0 && y >= 0 && x < size && y < size && stat.water[i] === Water.Land) break;
      x = (site % size) + 0.5;
      y = Math.floor(site / size) + 0.5;
    }
    L.x[s] = L.tx[s] = x;
    L.y[s] = L.ty[s] = y;
    // Bodies, minds and memories of one another come along; memories of places, and those left behind, do not.
    L.act[s] = Act.Idle;
    L.target[s] = L.motherSlot[s] = L.leaderSlot[s] = -1;
    L.targetId[s] = L.motherId[s] = L.leaderId[s] = L.hoard[s] = 0;
    for (const f of ['memX', 'memY', 'homeX', 'homeY', 'hoardX', 'hoardY'] as const) L[f][s] = 0;
    for (const f of ['dangerX', 'dangerY', 'dangerV', 'goodX', 'goodY', 'goodV'] as const) {
      const per = L[f].length / L.cap;
      L[f].fill(0, s * per, (s + 1) * per);
    }
    w.ledger.add(L.id[s], 0, 0, L.species[s], w.tick - L.age[s]);
    L.derive(s);
  }
  lab.kind = kind;
  lab.colder = colder;
  lab.done.sent = party.length;
  return w;
}

/** The lab's one change to a terrain. Terrain is rebuilt whenever a world is loaded, so this is applied again then. */
export function chill(world: World, by: number): void {
  if (!by) return;
  if (world.geo) throw new Error('only an island that does not grow can be made colder');
  for (let i = 0; i < world.stat.baseTemp.length; i++) world.stat.baseTemp[i] -= by;
}

const HUNTING = new Set(['ambush', 'pack']);

function teachGroup(world: World, tech: number, key: string, seeded: boolean, lab: Lab): void {
  const L = world.life;
  let wiped = 0;
  for (const s of living(world)) {
    if (L.know[s * TECHS + tech]) wiped++;
    L.know[s * TECHS + tech] = L.way[s * TECHS + tech] = 0;
    if (L.doing[s] === tech + 1) L.doing[s] = 0;
  }
  lab.tech = tech;
  lab.done.wiped = wiped;
  if (!seeded) return;
  const { members } = commonest(world, living(world).filter((s) => grown(world, s) && (HUNTING.has(key) ? L.meatEff[s] > 0.6 : L.plantEff[s] >= 0.4)));
  if (!members.length) return;
  const areas = new Map<number, number[]>();
  for (const s of members) areas.set(areaOf(world, s), [...(areas.get(areaOf(world, s)) ?? []), s]);
  const dense = [...areas].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0][1];
  const cx = dense.reduce((a, s) => a + L.x[s], 0) / dense.length;
  const cy = dense.reduce((a, s) => a + L.y[s], 0) / dense.length;
  const group = members.sort((a, b) => Math.hypot(L.x[a] - cx, L.y[a] - cy) - Math.hypot(L.x[b] - cx, L.y[b] - cy) || a - b).slice(0, PUPILS);
  for (const s of group) {
    L.know[s * TECHS + tech] = 200;
    L.way[s * TECHS + tech] = 150;
    lab.known.push([L.id[s] & 0xffffff, [1, 0, 0]]);
  }
  lab.groupAreas = new Set(group.map((s) => areaOf(world, s))).size;
  lab.done.group = group.length;
  lab.done['group kind'] = world.species.find((sp) => sp.id === L.species[group[0]])?.name ?? '';
}
const areaOf = (world: World, s: number) => (world.life.y[s] >> 4) * 10_000 + (world.life.x[s] >> 4);

function lose(world: World, job: Job, lab: Lab): void {
  const L = world.life;
  const all = living(world);
  let tech = job.tech;
  if (tech < 0) {
    const holders = Array.from({ length: TECHS }, (_, t) => all.filter((s) => L.know[s * TECHS + t]).length);
    const fits = holders.map((n, t) => [n, t]).filter(([n]) => n > 0 && n <= all.length / 2);
    const pick = (fits.length ? fits : holders.map((n, t) => [n, t]).filter(([n]) => n > 0)).sort((a, b) => b[0] - a[0] || a[1] - b[1])[0];
    tech = pick ? pick[1] : 0;
  }
  lab.tech = tech;
  const knowing = all.filter((s) => L.know[s * TECHS + tech]);
  const elders = all.filter((s) => L.age[s] > L.lifespan[s] / 2);
  const rng = Rng.fromSeed(job.seed * 31337 + 5);
  const gone = job.arm === 'holders' ? knowing : job.arm === 'random' ? draw(rng, all, knowing.length) : job.arm === 'elders' ? elders : draw(rng, all, elders.length);
  lab.done.technique = tech;
  lab.done['holders before'] = knowing.length;
  lab.done.removed = gone.length;
  lab.done['holders removed'] = gone.filter((s) => L.know[s * TECHS + tech]).length;
  lab.done['animals before'] = all.length;
  remove(world, gone);
}

/** Do to the world what its arm of the experiment calls for. May return another world. */
export function treat(world: World, job: Job, lab: Lab, techKey: string): World {
  if (job.arm === 'control-b') shake(world, 90_001 + job.seed);
  else if (job.test === 'B' && job.arm === 'no-hunters') {
    const gone = living(world).filter((s) => dietOf(world, s) >= MEAT);
    lab.done.removed = gone.length;
    remove(world, gone);
  } else if (job.test === 'C') {
    lab.kind = commonest(world, living(world).filter((s) => dietOf(world, s) < 0.25 * 255)).kind;
    if (job.arm !== 'source') return exile(world, job, job.arm === 'cold' ? COLDER : 0, lab);
  } else if (job.test === 'D' && job.arm === 'famine') lab.famine = FAMINE;
  else if (job.test === 'E') teachGroup(world, job.tech, techKey, job.arm === 'seeded', lab);
  else if (job.test === 'G') lose(world, job, lab);
  return world;
}

/** What an experiment does or notes at the end of every day. */
export function daily(world: World, job: Job, lab: Lab): void {
  if (lab.famine) {
    for (const cells of [world.stat.land, world.stat.shallow]) for (let k = 0; k < cells.length; k++) {
      const v = world.vegetation[cells[k]];
      if (v) world.vegetation[cells[k]] = Math.max(1, Math.floor(v * (1 - lab.famine))); // 1: roots and seeds are left, so the ground is never made barren for good
    }
  }
  if (job.test === 'E') follow(world, lab);
}

let traced: Map<number, [number, number, number]> | null = null;
export const newTrace = (lab: Lab): void => void (traced = new Map(lab.known));
export const saveTrace = (lab: Lab): void => void (lab.known = traced ? [...traced] : []);

/** Read each new holder's own life record for how it came to know. */
function follow(world: World, lab: Lab): void {
  const L = world.life;
  const t = lab.tech;
  const fresh = living(world).filter((s) => L.know[s * TECHS + t] > 0 && !traced!.has(L.id[s] & 0xffffff));
  // Teachers may themselves have learned today: go round until nothing more can be traced.
  for (let left = fresh; left.length; ) {
    const later: number[] = [];
    for (const s of left) {
      let how: [number, number, number] | null = null;
      let teacher = 0;
      for (let k = s * LOG; k < (s + 1) * LOG; k++) {
        if (L.logK[k] === LifeNote.Discovered && L.logA[k] === t) how = [0, 0, 2];
        if (L.logK[k] === LifeNote.Learned && L.logA[k] >>> 24 === t) teacher = L.logA[k] & 0xffffff;
      }
      if (!how && !teacher && L.motherId[s] && traced!.has(L.motherId[s] & 0xffffff)) teacher = L.motherId[s] & 0xffffff; // learned in the nest, without a note of its own
      if (!how && teacher) {
        const from = traced!.get(teacher);
        if (from) how = [from[0], from[1] + 1, 1];
      }
      if (how) traced!.set(L.id[s] & 0xffffff, how);
      else later.push(s);
    }
    if (later.length === left.length) {
      for (const s of later) traced!.set(L.id[s] & 0xffffff, [0, 0, 3]);
      break;
    }
    left = later;
  }
}

/** Add what only this experiment measures to a reading. */
export function extra(world: World, job: Job, lab: Lab, sample: Sample): void {
  if (job.test !== 'E') return;
  const L = world.life;
  const out = { group: 0, fromGroup: 0, fromOthers: 0, unknown: 0, areas: 0, groupAreas: lab.groupAreas, learned: 0, discovered: 0, deepest: 0 };
  for (const [, , how] of traced!.values()) {
    if (how === 1) out.learned++;
    else if (how === 2) out.discovered++;
  }
  const areas = new Set<number>();
  for (const s of living(world)) {
    const how = L.know[s * TECHS + lab.tech] ? traced!.get(L.id[s] & 0xffffff) : undefined;
    if (!how) continue;
    if (how[2] === 0) out.group++;
    else if (how[2] === 3) out.unknown++;
    else if (how[0] === 1) out.fromGroup++, areas.add(areaOf(world, s)), (out.deepest = Math.max(out.deepest, how[1]));
    else out.fromOthers++;
  }
  out.areas = areas.size;
  sample.trace = out;
}

