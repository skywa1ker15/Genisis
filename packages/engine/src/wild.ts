/**
 * The world's own dice. How often each kind of upheaval strikes is not a fixed number: every rate goes its own
 * way, a small step a day and now and then a leap, so an age of earthquakes can follow an age of storms and
 * nobody, the code included, can say which. Upheavals also set each other off, and how strongly one brings on
 * another drifts just the same. Last there are anomalies: happenings with no kind at all, whose effects are
 * drawn afresh each time, so that no two are alike.
 */
import { DAYS_PER_YEAR, TICKS_PER_DAY, type Rng } from './core.ts';
import type { World } from './world.ts';

export const STRIKES = ['hurricane', 'blizzard', 'heatwave', 'deluge', 'thunder', 'plague', 'blight', 'bloom', 'meteor', 'quake', 'strangers', 'swarm', 'redtide', 'radiance', 'frenzy', 'exodus', 'legend', 'fissure', 'seamount', 'anomaly'] as const;
export type Strike = (typeof STRIKES)[number];

/** Plurals, for the journal and the pages. */
export const STRIKE_NAMES: Record<Strike, string> = {
  hurricane: 'hurricanes', blizzard: 'blizzards', heatwave: 'heatwaves', deluge: 'floods', thunder: 'dry thunderstorms', plague: 'plagues', blight: 'blights', bloom: 'great flowerings', meteor: 'meteorites', quake: 'earthquakes',
  strangers: 'castaways', swarm: 'locust swarms', redtide: 'red tides', radiance: 'strange lights', frenzy: 'blood frenzies', exodus: 'great treks', legend: 'legends', fissure: 'lava fissures', seamount: 'undersea volcanoes', anomaly: 'anomalies',
};

/** What could bring on what. Only the possibility is given here; how likely it is drifts (see `Dice.links`). */
const CHAINS: Partial<Record<Strike, readonly Strike[]>> = {
  hurricane: ['deluge', 'plague', 'blight', 'exodus'],
  blizzard: ['exodus', 'frenzy', 'deluge'],
  heatwave: ['thunder', 'swarm', 'redtide', 'blight', 'frenzy'],
  deluge: ['plague', 'bloom', 'redtide', 'swarm'],
  thunder: ['deluge', 'exodus'],
  plague: ['exodus', 'frenzy'],
  blight: ['exodus', 'frenzy'],
  bloom: ['swarm', 'blight'],
  meteor: ['quake', 'fissure', 'radiance', 'anomaly'],
  quake: ['quake', 'fissure', 'seamount', 'exodus'],
  swarm: ['exodus', 'blight'],
  redtide: ['plague', 'exodus'],
  radiance: ['anomaly', 'frenzy'],
  frenzy: ['exodus', 'plague'],
  exodus: ['plague'],
  fissure: ['quake', 'thunder', 'anomaly'],
  seamount: ['quake', 'redtide'],
  anomaly: ['anomaly', 'plague', 'bloom', 'frenzy', 'exodus', 'radiance'],
};

export interface Dice {
  /** Natural logarithm of how many times likelier than at the founding each upheaval now is. */
  odds: Record<string, number>;
  /** Chance that one upheaval sets off another, by 'from>to'. */
  links: Record<string, number>;
  /** Upheavals already on their way because of an earlier one. */
  due: { kind: Strike; tick: number; after: Strike }[];
  /** Which rates have been remarked on, so each age is announced once: -1 rare, 1 common. */
  told: Record<string, number>;
}

const gauss = (rng: Rng) => (rng.next() + rng.next() + rng.next() - 1.5) * 2;
const linkChance = (rng: Rng) => 0.45 * rng.next() ** 2;

export function dice(world: World): Dice {
  if (world.climate.dice) return world.climate.dice;
  const { rng } = world;
  const d: Dice = { odds: {}, links: {}, due: [], told: {} };
  for (const k of STRIKES) d.odds[k] = +(gauss(rng) * 0.5).toFixed(3);
  for (const [from, list] of Object.entries(CHAINS)) for (const to of list) d.links[`${from}>${to}`] = +linkChance(rng).toFixed(3);
  return (world.climate.dice = d);
}

/** How many times likelier than at the founding this upheaval is today. */
export const oddsOf = (world: World, kind: Strike): number => Math.exp(dice(world).odds[kind] ?? 0);

/** One day of drift. */
export function driftDaily(world: World): void {
  const d = dice(world);
  const { rng } = world;
  for (const k of STRIKES) {
    let v = d.odds[k] ?? 0;
    // A slow pull towards the middle keeps any age from lasting for ever; the leaps keep it from being smooth.
    v += gauss(rng) * 0.055 - v * 0.004;
    if (rng.next() < 1 / (6 * DAYS_PER_YEAR)) v += (rng.next() - 0.5) * 3.4;
    v = Math.max(-3, Math.min(2.3, v));
    d.odds[k] = +v.toFixed(3);
    const was = d.told[k] ?? 0;
    const now = v > 1.1 ? 1 : v < -1.6 ? -1 : 0;
    if (now !== 0 && now !== was) {
      d.told[k] = now;
      const name = STRIKE_NAMES[k];
      if (k !== 'legend')
        world.events.push({
          tick: world.tick, type: 'omen', significance: now > 0 ? 4 : 2,
          title: now > 0 ? `An age of ${name}: they now come ${Math.exp(v).toFixed(1)} times as often as at the founding` : `${name[0].toUpperCase()}${name.slice(1)} have become rare: a ${name === 'castaways' ? 'landing' : 'strike'} is ${Math.exp(-v).toFixed(0)} times less likely than at the founding`,
          detail: { upheaval: k, times: +Math.exp(v).toFixed(2) },
        });
    } else if (now === 0 && was !== 0 && Math.abs(v) < 0.5) d.told[k] = 0;
  }
  for (const key of Object.keys(d.links)) {
    if (rng.next() < 1 / (3 * DAYS_PER_YEAR)) d.links[key] = +linkChance(rng).toFixed(3); // cause and effect come loose, and take hold elsewhere
  }
  d.due = d.due.filter((q) => world.tick < q.tick + 20 * TICKS_PER_DAY);
}

/** Something has struck: whatever it sets off is now on its way. */
export function setsOff(world: World, kind: Strike): void {
  const d = dice(world);
  for (const to of CHAINS[kind] ?? []) if (world.rng.next() < (d.links[`${kind}>${to}`] ?? 0)) d.due.push({ kind: to, tick: world.tick + Math.round(world.rng.range(1, 25)) * TICKS_PER_DAY, after: kind });
}

/** What brought this on, if it is due today because of something earlier. */
export function takeDue(world: World, kind: Strike): Strike | null {
  const { due } = dice(world);
  const k = due.findIndex((q) => q.kind === kind && world.tick >= q.tick);
  return k < 0 ? null : due.splice(k, 1)[0].after;
}

// ------------------------------------------------------------- anomalies ---
/** Everything an anomaly may do where it lies. Each it has is drawn between -1 and 1. */
export const FX = {
  heat: ['burning air', 'unnatural cold'],
  growth: ['plants racing upward', 'plants shrivelling'],
  soil: ['the ground growing rich', 'the ground turning to dust'],
  wet: ['water rising out of the earth', 'the land drying out'],
  vigour: ['wounds closing by themselves', 'a creeping weakness'],
  temper: ['animals turning savage', 'a strange calm'],
  wander: ['a hunger for the horizon', 'a dread of the unknown'],
  insight: ['animals seeing things in new ways', 'skills slipping from memory'],
  strange: ['the young born changed', ''],
} as const;
export type Fx = Partial<Record<keyof typeof FX, number>>;

/** Draw an anomaly: which effects it has, which way each goes and how strong it is. */
export function drawFx(rng: Rng): Fx {
  const keys = Object.keys(FX) as (keyof typeof FX)[];
  const fx: Fx = {};
  for (let n = 2 + rng.int(3); n > 0; n--) {
    const k = keys.splice(rng.int(keys.length), 1)[0];
    const v = 0.25 + 0.75 * rng.next();
    fx[k] = +(k === 'strange' || rng.next() < 0.5 ? v : -v).toFixed(2);
  }
  return fx;
}
export function describeFx(fx: Fx): string {
  const words = (Object.entries(fx) as [keyof typeof FX, number][]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).map(([k, v]) => FX[k][v > 0 ? 0 : 1]);
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}
