/**
 * Customs. Beside the eight techniques there is no list of what an animal may come up with. A custom is a habit
 * somebody falls into: where it is done and what it does for those who do it, or to them, are drawn when it is
 * invented, and may as well be harmful as useful. Others copy it, mostly from those who seem to be doing well,
 * and now and then get it wrong, which makes a new custom that descends from the old one. Which spread, which
 * branch and which are forgotten is settled among the animals.
 */
import type { World } from './world.ts';
import { type Rng } from './core.ts';
import { Water } from './worldgen.ts';
import { CUSTOMS, GENES, Gene, inventName } from './organisms.ts';
import { LifeNote, note } from './annals.ts';

export const enum Way {
  Feed = 0,
  Spare = 1,
  Water = 2,
  Weather = 3,
  Hide = 4,
  Heal = 5,
  Charm = 6,
  Clean = 7,
}
export const WAYS = 8;
/** What each does when it helps, and when it harms. */
export const WAY_WORDS: readonly (readonly [string, string])[] = [
  ['getting more out of food', 'getting less out of food'],
  ['saving strength', 'wasting strength'],
  ['needing less water', 'needing more water'],
  ['bearing harsh weather', 'suffering in harsh weather'],
  ['slipping away from hunters', 'being easier prey'],
  ['healing faster', 'healing slower'],
  ['pleasing mates', 'putting off mates'],
  ['shaking off parasites', 'picking up parasites'],
];
export const PLACES_DONE = ['anywhere', 'in the woods', 'in open country', 'beside water', 'in high country', 'at night', 'in the cold', 'in the heat'] as const;
const MOST = 0.4;

export interface Custom {
  name: string;
  /** The custom it grew out of, and how many steps it is from one invented from nothing. */
  parent: string | null;
  depth: number;
  /** Index into PLACES_DONE. */
  where: number;
  /** One value a way, -0.4 .. 0.4; above 0 it helps. */
  fx: number[];
  firstTick: number;
  species: number;
  holders: number;
  peak: number;
  taught: number;
  /** Living holders by kind, most first, at the last count. */
  by: [species: number, holders: number][];
  told?: boolean;
  lostTick?: number;
}
export interface Customs {
  /** By number; number 0 is never used, and a forgotten custom's number is used again. */
  live: (Custom | null)[];
  /** The forgotten ones that once mattered, newest last. */
  past: Custom[];
  invented: number;
  changed: number;
  /** Set once every custom on record keeps to the energy budget (see thrifty). */
  thrifty?: boolean;
}
const PAST_KEPT = 60;
/** What no customs at all add up to. */
export const NO_WAYS = new Float32Array(WAYS);
export const newCustoms = (): Customs => ({ live: [null], past: [], invented: 0, changed: 0, thrifty: true });
/** Customs from before the budget existed are cut down to it. */
export function reckon(customs: Customs): Customs {
  if (!customs.thrifty) for (const c of [...customs.live, ...customs.past]) if (c) c.fx = thrifty(c.fx.slice(), c.where);
  customs.thrifty = true;
  return customs;
}

/** No habit is all gain: together its effects cannot come to more than this. */
function settle(rng: Rng, fx: number[], where: number): number[] {
  for (let guard = 0; guard < 20; guard++) {
    const over = fx.reduce((a, b) => a + b, 0) - 0.35;
    if (over <= 0) break;
    fx[rng.int(WAYS)] -= Math.min(over, 0.2);
  }
  return thrifty(fx.map((v) => Math.max(-MOST, Math.min(MOST, v))), where);
}
/**
 * A habit cannot make energy out of nothing. What it adds to a body's budget, by feeding better and by spending less
 * taken together, is a sliver if it works everywhere and a little more if it only works in some places.
 */
const ENERGY = 0.15;
const ANYWHERE = 0.06;
const WATER = 0.2;
export function thrifty(fx: number[], where: number): number[] {
  const over = fx[Way.Feed] + fx[Way.Spare] - (where ? ENERGY : ANYWHERE);
  if (over > 0) {
    const gain = Math.max(0, fx[Way.Feed]) + Math.max(0, fx[Way.Spare]);
    for (const w of [Way.Feed, Way.Spare]) if (fx[w] > 0) fx[w] -= (over * fx[w]) / gain;
  }
  fx[Way.Water] = Math.min(WATER, fx[Way.Water]);
  return fx.map((v) => +v.toFixed(2));
}
const swing = (rng: Rng) => (rng.next() - 0.5) * 2 * MOST;

function add(world: World, s: number, c: Custom): number {
  const { live } = world.customs;
  let k = live.indexOf(null, 1);
  if (k < 0) k = live.length;
  if (k > 65535) return 0;
  live[k] = c;
  take(world, s, k);
  return k;
}
/** Take up a custom, in a free place if there is one, else instead of another. */
function take(world: World, s: number, k: number): void {
  const L = world.life;
  const o = s * CUSTOMS;
  let at = 0;
  while (at < CUSTOMS && L.custom[o + at]) at++;
  L.custom[o + (at < CUSTOMS ? at : world.rng.int(CUSTOMS))] = k;
}
const fresh = (world: World, s: number, over: Pick<Custom, 'parent' | 'depth' | 'where' | 'fx'>): Custom => ({ name: inventName(() => world.rng.next()), firstTick: world.tick, species: world.life.species[s], holders: 1, peak: 1, taught: 0, by: [], ...over });

/** It falls into a habit nobody had before. */
export function invent(world: World, s: number): void {
  const { rng } = world;
  const fx = new Array<number>(WAYS).fill(0);
  for (let n = 1 + rng.int(3); n > 0; n--) fx[rng.int(WAYS)] = swing(rng);
  const where = rng.next() < 0.3 ? 0 : 1 + rng.int(PLACES_DONE.length - 1);
  const c = fresh(world, s, { parent: null, depth: 0, where, fx: settle(rng, fx, where) });
  if (!add(world, s, c)) return;
  world.customs.invented++;
  note(world, s, LifeNote.Invented);
}

/** In the company of another of its kind it may take up what that one does. */
export function imitate(world: World, s: number, t: number): void {
  const L = world.life;
  const { rng } = world;
  const k = L.custom[t * CUSTOMS + rng.int(CUSTOMS)];
  if (!k || L.custom[s * CUSTOMS] === k || L.custom[s * CUSTOMS + 1] === k) return;
  const c = world.customs.live[k];
  if (!c) return;
  // Those that look well are worth copying; the needy are not.
  const well = L.energy[t] / L.emax[t] + L.rank[t] / 255 > L.energy[s] / L.emax[s] + L.rank[s] / 255 ? 1 : 0.25;
  if (rng.next() > (0.1 + 0.5 * (L.genome[s * GENES + Gene.Learning] / 255)) * well * (L.age[s] < L.maturity[s] ? 1.5 : 1)) return;
  if (rng.next() < 0.0015) {
    // Copied wrong.
    const fx = c.fx.slice();
    for (let n = 1 + rng.int(2); n > 0; n--) {
      const g = rng.int(WAYS);
      fx[g] = rng.next() < 0.3 ? swing(rng) : fx[g] + swing(rng) * 0.4;
    }
    const where = rng.next() < 0.15 ? rng.int(PLACES_DONE.length) : c.where;
    if (add(world, s, fresh(world, s, { parent: c.name, depth: c.depth + 1, where, fx: settle(rng, fx, where) }))) world.customs.changed++;
    return;
  }
  take(world, s, k);
  c.taught++;
}

/** Whether a custom is done here and now. */
export function done(world: World, where: number, i: number): boolean {
  switch (where) {
    case 1: return world.vegetation[i] > 110;
    case 2: return world.vegetation[i] < 60 && world.stat.water[i] === Water.Land;
    case 3: return world.stat.waterDist[i] <= 3 || world.stat.water[i] !== Water.Land;
    case 4: return world.stat.height[i] > 0.62;
    case 5: return world.tick % 144 < 30 || world.tick % 144 > 118;
    case 6: return world.stat.baseTemp[i] + world.cache.tOffset < 4;
    case 7: return world.stat.baseTemp[i] + world.cache.tOffset > 24;
    default: return true;
  }
}
/** What its customs add up to in one respect, where it stands. */
export function habit(world: World, s: number, way: Way, i: number): number {
  const { custom } = world.life;
  let v = 0;
  for (let k = s * CUSTOMS; k < (s + 1) * CUSTOMS; k++) {
    if (!custom[k]) continue;
    const c = world.customs.live[custom[k]];
    if (c && c.fx[way] !== 0 && done(world, c.where, i)) v += c.fx[way];
  }
  return v;
}

/** All of that at once, into `out`. */
export function habits(world: World, s: number, i: number, out: Float32Array): void {
  const { custom } = world.life;
  out.fill(0);
  for (let k = s * CUSTOMS; k < (s + 1) * CUSTOMS; k++) {
    if (!custom[k]) continue;
    const c = world.customs.live[custom[k]];
    if (c && done(world, c.where, i)) for (let w = 0; w < WAYS; w++) out[w] += c.fx[w];
  }
  // Two habits together are bound by the same budget as one.
  const over = out[Way.Feed] + out[Way.Spare] - ENERGY;
  if (over > 0) out[Way.Spare] -= over;
  if (out[Way.Water] > WATER) out[Way.Water] = WATER;
}

const join = (w: string[]) => (w.length < 2 ? (w[0] ?? '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`);
/** What a custom amounts to, in words. */
export function describeCustom(c: Pick<Custom, 'fx' | 'where'>): string {
  const by = c.fx.map((v, k) => [v, k] as const).filter(([v]) => Math.abs(v) >= 0.03).sort((a, b) => Math.abs(b[0]) - Math.abs(a[0]));
  const good = join(by.filter(([v]) => v > 0).map(([, k]) => WAY_WORDS[k][0]));
  const bad = join(by.filter(([v]) => v < 0).map(([, k]) => WAY_WORDS[k][1]));
  const what = good && bad ? `${good}, at the price of ${bad}` : good || (bad ? `nothing but ${bad}` : 'nothing at all');
  return `${what}${c.where ? `, ${PLACES_DONE[c.where]}` : ''}`;
}

/** Once a day: habits lapse, holders are counted, and what has taken hold or died out is reported. */
export function customsDaily(world: World): void {
  const L = world.life;
  const { customs, rng } = world;
  const { live } = customs;
  if (live.length === 1) return;
  const by = new Map<number, Map<number, number>>();
  for (let s = 0; s < L.count; s++) {
    if (!L.id[s]) continue;
    for (let k = s * CUSTOMS; k < (s + 1) * CUSTOMS; k++) {
      const c = L.custom[k];
      if (!c) continue;
      if (rng.next() < (L.energy[s] < L.emax[s] * 0.3 || L.health[s] < 50 ? 0.03 : 0.006)) {
        L.custom[k] = 0; // it is doing badly, or simply lost interest
        continue;
      }
      let m = by.get(c);
      if (!m) by.set(c, (m = new Map()));
      m.set(L.species[s], (m.get(L.species[s]) ?? 0) + 1);
    }
  }
  const nameOf = (id: number) => world.species.find((sp) => sp.id === id)?.name ?? 'animals';
  const enough = Math.max(40, L.alive * 0.006);
  for (let k = 1; k < live.length; k++) {
    const c = live[k];
    if (!c) continue;
    c.by = [...(by.get(k) ?? [])].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 8);
    c.holders = [...(by.get(k)?.values() ?? [])].reduce((a, b) => a + b, 0);
    c.peak = Math.max(c.peak, c.holders);
    if (c.holders >= enough && !c.told) {
      c.told = true;
      world.events.push({
        tick: world.tick, type: 'custom', significance: 3,
        title: `A new custom takes hold among the ${nameOf(c.by[0][0])}: the ${c.name}. It brings ${describeCustom(c)}`,
        detail: { custom: c.name, holders: c.holders, causes: [c.parent ? `It began as a mistake in copying another custom, the ${c.parent}` : `It began with one of the ${nameOf(c.species)} doing something its own way`, `${c.taught.toLocaleString('en')} took it up from another`] },
        refKind: 'species', refId: c.by[0][0],
      });
    }
    if (c.holders) continue;
    live[k] = null;
    if (!c.told) continue;
    c.lostTick = world.tick;
    customs.past.push(c);
    if (customs.past.length > PAST_KEPT) customs.past.shift();
    world.events.push({ tick: world.tick, type: 'custom', significance: 2, title: `The ${c.name}, once kept by ${c.peak.toLocaleString('en')} animals, is forgotten`, detail: { custom: c.name, peak: c.peak, over: true } });
  }
}
