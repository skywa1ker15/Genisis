/**
 * Upheavals: everything that breaks the island's routine. Hurricanes, blizzards, heatwaves, deluges,
 * thunder, plagues, blights and blooms; impacts, earthquakes and the waves they raise; ice ages and
 * warm ages; and strangers carried in by the sea.
 *
 * Nothing here is scheduled. Each kind of upheaval has a yearly rate and strikes on a throw of the
 * dice each day, and how hard it strikes is drawn from a heavy-tailed distribution: most are modest,
 * a few are terrible, and there is no telling which comes next.
 */
import { DAYS_PER_YEAR, TICKS_PER_DAY, worldDate, type Rng } from './core.ts';
import { SEA_LEVEL, Water } from './worldgen.ts';
import { regionName } from './describe.ts';
import { seasonalOffset } from './environment.ts';
import { upthrust } from './geology.ts';
import { arrive, infect, strike } from './life.ts';
import { LifeNote, note } from './annals.ts';
import { drawInstincts, fear, shift } from './mind.ts';
import { describeFx, drawFx, driftDaily, oddsOf, setsOff, takeDue, STRIKE_NAMES, type Dice, type Fx, type Strike } from './wild.ts';
import { Act, CAN_FLY, Death, LOG, GENES, Gene, inventName } from './organisms.ts';
import type { World } from './world.ts';

export type SpellKind = 'hurricane' | 'blizzard' | 'heatwave' | 'deluge' | 'thunder' | 'plague' | 'blight' | 'bloom' | 'winter' | 'swarm' | 'redtide' | 'radiance' | 'frenzy' | 'exodus' | 'anomaly';
export interface Spell {
  id: number;
  kind: SpellKind;
  name: string;
  startTick: number;
  endTick: number;
  /** Middle and reach, in cells. A `winter` covers the whole world. */
  x: number;
  y: number;
  r: number;
  /** Cells per hour. */
  vx: number;
  vy: number;
  /** 0..1. */
  power: number;
  /** Animals it has killed so far. */
  killed: number;
  /** Plague: the genome it preys on, and the kind it was first seen in. */
  host?: number[];
  species?: number;
  /** Anomaly: what it does. */
  fx?: Fx;
}
/** One animal that has made a name for itself. */
export interface Legend {
  id: number;
  slot: number;
  species: number;
  name: string;
  deed: string;
  sinceTick: number;
  /** Where it was last seen. */
  x: number;
  y: number;
}
export interface Climate {
  /** The drifting odds of everything (see wild.ts). */
  dice?: Dice;
  /** How restless the world is: every upheaval's odds are multiplied by this, until `moodTick`. */
  unrest?: number;
  moodTick?: number;
  /** °C now, where it is heading, and when it next turns. */
  offset: number;
  target: number;
  turnTick: number;
}
export interface Scar {
  kind: 'crater' | 'rift' | 'wave';
  x: number;
  y: number;
  r: number;
  tick: number;
}
export const newClimate = (): Climate => ({ offset: 0, target: 0, turnTick: 0 });

/** Strikes per world year at the founding, on an island of that size; places twice as large see more. From there each drifts (see wild.ts). */
const RATES = { hurricane: 1.1, blizzard: 1.3, heatwave: 1, deluge: 0.8, thunder: 0.9, plague: 0.55, blight: 0.35, bloom: 0.5, meteor: 0.4, quake: 0.45, strangers: 0.9, swarm: 0.6, redtide: 0.6, radiance: 0.35, frenzy: 0.45, exodus: 1, legend: 2.5, fissure: 0.2, seamount: 0.3, anomaly: 1 } as const;
const SCARS_KEPT = 40;

/** Warmth everywhere against the founding climate: the long swing, and any impact winter. */
export function climateOffset(world: World): number {
  let t = world.climate.offset;
  for (const s of world.spells) if (s.kind === 'winter') t -= 11 * s.power * fade(world, s);
  return t;
}
/** How far through its rise and fall a spell is: 0 at either end, 1 for most of its life. */
function fade(world: World, s: Spell): number {
  const span = s.endTick - s.startTick;
  const at = Math.min(world.tick - s.startTick, s.endTick - world.tick) / (span * 0.2);
  return at < 0 ? 0 : at > 1 ? 1 : at;
}
/** The local spells that change the temperature, ready for looking up many places. */
export function thermalSpells(world: World): { x: number; y: number; r2: number; t: number }[] {
  return world.spells.filter((s) => s.kind === 'blizzard' || s.kind === 'heatwave' || s.fx?.heat).map((s) => ({ x: s.x, y: s.y, r2: s.r * s.r, t: (s.fx ? 22 * s.fx.heat! * s.power : s.kind === 'blizzard' ? -(10 + 16 * s.power) : 8 + 12 * s.power) * fade(world, s) }));
}
export function spellTemp(list: ReturnType<typeof thermalSpells>, x: number, y: number): number {
  let t = 0;
  for (const s of list) {
    const d2 = ((x - s.x) ** 2 + (y - s.y) ** 2) / s.r2;
    if (d2 < 1) t += s.t * (1 - d2 * d2);
  }
  return t;
}

const clampCell = (world: World, v: number) => Math.min(world.size - 1, Math.max(0, Math.round(v)));
const place = (world: World, x: number, y: number) => regionName(world, clampCell(world, x), clampCell(world, y));
const some = (n: number) => `${n.toLocaleString('en')} animal${n === 1 ? '' : 's'}`;
/** Mostly mild, now and then ferocious. */
const severity = (rng: Rng) => Math.min(1, 0.22 + 0.13 / (0.08 + rng.next() * 0.92));

/** Visit every cell in a disc (those on the map), with the squared distance as a share of the radius. */
function disc(world: World, cx: number, cy: number, r: number, visit: (i: number, d2: number) => void): void {
  const { size } = world;
  for (let y = Math.max(0, Math.ceil(cy - r)); y <= Math.min(size - 1, cy + r); y++) {
    for (let x = Math.max(0, Math.ceil(cx - r)); x <= Math.min(size - 1, cx + r); x++) {
      const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
      if (d2 <= 1) visit(y * size + x, d2);
    }
  }
}
/** Every living animal dies with the chance `p` gives it. Returns the toll. */
function toll(world: World, cause: Death, p: (s: number) => number): number {
  const L = world.life;
  let n = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const q = p(s);
    if (q > 0 && world.rng.next() < q) {
      strike(world, s, cause);
      n++;
    } else if (q > 0.12 && L.logK[s * LOG + LOG - 1] !== LifeNote.Disaster) {
      // It lived through it, and will not forget where.
      note(world, s, LifeNote.Disaster, cause);
      fear(L, s, L.x[s], L.y[s], 200);
    }
  }
  return n;
}
const near = (world: World, s: number, x: number, y: number, r: number) => ((world.life.x[s] - x) ** 2 + (world.life.y[s] - y) ** 2) / (r * r);

function ignite(world: World, i: number): void {
  if (world.burnFlag[i] || world.stat.water[i] !== Water.Land || world.vegetation[i] < 60) return;
  const id = world.nextId++;
  world.fires.push({ id, startTick: world.tick, ox: i % world.size, oy: Math.floor(i / world.size), burned: 0, active: 1 });
  world.burnCells.push(i);
  world.burnFire.push(id);
  world.burnFlag[i] = 1;
}

/** One hour of every spell under way. */
export function upheavalHourly(world: World): void {
  if (world.spells.length === 0) return;
  const { rng, stat, vegetation, moisture, soil, life: L } = world;
  for (const s of world.spells) {
    s.x += s.vx;
    s.y += s.vy;
    const f = fade(world, s) * s.power;
    if (f <= 0) continue;
    if (s.kind === 'hurricane') {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (rng.next() > 0.2) return;
        if (stat.water[i] === Water.Land) {
          moisture[i] = Math.min(255, moisture[i] + 14);
          if (vegetation[i] > 70 && d2 > 0.02) vegetation[i] -= Math.round(vegetation[i] * 0.05 * f * (1 - d2)); // trees come down
        }
      });
      s.killed += toll(world, Death.Exposure, (k) => {
        const d2 = near(world, k, s.x, s.y, s.r);
        // Light bodies and wings are thrown about; the heavy and those under water sit it out.
        return d2 > 1 || d2 < 0.015 ? 0 : (0.0075 * f * (1 - d2) * (L.lift[k] >= CAN_FLY ? 2.5 : 1) * (1 - 0.7 * L.swim[k])) / Math.sqrt(L.mass[k]);
      });
    } else if (s.kind === 'deluge') {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && rng.next() < 0.5) moisture[i] = Math.min(255, moisture[i] + Math.round(18 * f * (1 - d2)) + 1);
      });
      // Low ground beside the rivers goes under.
      s.killed += toll(world, Death.Exposure, (k) => {
        if (near(world, k, s.x, s.y, s.r) > 1) return 0;
        const i = (L.y[k] | 0) * world.size + (L.x[k] | 0);
        return stat.waterDist[i] <= 3 && L.lift[k] < CAN_FLY ? 0.004 * f * Math.max(0, 1 - 2.5 * L.swim[k]) : 0;
      });
    } else if (s.kind === 'thunder') {
      for (let b = 0; b < 3; b++) {
        if (rng.next() > f) continue;
        const a = rng.next() * Math.PI * 2;
        const d = Math.sqrt(rng.next()) * s.r;
        const x = Math.floor(s.x + Math.cos(a) * d);
        const y = Math.floor(s.y + Math.sin(a) * d);
        if (x < 0 || y < 0 || x >= world.size || y >= world.size) continue;
        const i = y * world.size + x;
        if (moisture[i] < 150) {
          if (moisture[i] > 60) disc(world, x, y, 14, (j) => (moisture[j] = Math.min(moisture[j], 45))); // a dry storm: the ground is tinder
          ignite(world, i);
        }
      }
    } else if (s.kind === 'heatwave') {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && rng.next() < 0.5 * f * (1 - d2)) moisture[i] = Math.max(stat.waterProx[i] >> 1, moisture[i] - 2);
      });
    } else if (s.kind === 'swarm') {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && vegetation[i] > 12 && rng.next() < 0.35 * (1 - d2)) vegetation[i] -= Math.ceil(vegetation[i] * 0.035 * f);
      });
    } else if (s.kind === 'redtide') {
      s.killed += toll(world, Death.Disease, (k) => {
        const i = (L.y[k] | 0) * world.size + (L.x[k] | 0);
        return stat.water[i] === Water.Ocean && L.lift[k] < CAN_FLY && near(world, k, s.x, s.y, s.r) < 1 ? 0.006 * f : 0;
      });
    } else if (s.kind === 'frenzy') {
      // They turn on whoever is beside them: the denser the crowd, the worse it goes, and the big come off best.
      s.killed += toll(world, Death.Predation, (k) => (near(world, k, s.x, s.y, s.r) < 1 ? (0.0035 * f * (0.4 + L.genome[k * GENES + Gene.Social] / 255)) / Math.sqrt(L.mass[k]) : 0));
    } else if (s.kind === 'anomaly') {
      anomaly(world, s, f);
    } else if (s.kind === 'exodus') {
      // Everyone of the kind who is free to walk walks, after a goal that keeps moving on.
      for (let k = 0; k < L.count; k++) {
        if (L.id[k] === 0 || L.species[k] !== s.species || near(world, k, s.x, s.y, s.r * 1.6) > 1) continue;
        const act = L.act[k];
        if (act !== Act.Idle && act !== Act.Wander && act !== Act.Rest) continue;
        const x = s.x + s.vx * 24 + rng.range(-12, 12);
        const y = s.y + s.vy * 24 + rng.range(-12, 12);
        const d = Math.hypot(x - L.x[k], y - L.y[k]) || 1;
        L.act[k] = Act.Wander;
        L.tx[k] = L.x[k] + ((x - L.x[k]) / d) * Math.min(d, 14);
        L.ty[k] = L.y[k] + ((y - L.y[k]) / d) * Math.min(d, 14);
      }
    } else if (s.kind === 'bloom' && world.tick % 24 === 0) {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && vegetation[i] > 2 && rng.next() < 0.5 * f * (1 - d2)) vegetation[i] = Math.min(235, vegetation[i] + 4);
        if (stat.water[i] === Water.Land && soil[i] < 250 && rng.next() < 0.03 * f) soil[i]++;
      });
    }
  }
}

/** One hour of something with no name of its own: whatever effects it was drawn with, where it lies. */
function anomaly(world: World, s: Spell, f: number): void {
  const { rng, stat, vegetation, moisture, soil, life: L } = world;
  const fx = s.fx ?? {};
  const { growth = 0, soil: earth = 0, wet = 0, vigour = 0, temper = 0, wander = 0 } = fx;
  if (growth || earth || wet) {
    disc(world, s.x, s.y, s.r, (i, d2) => {
      if (stat.water[i] !== Water.Land || rng.next() > 0.25 * f * (1 - d2)) return;
      if (growth > 0 && vegetation[i] > 2 && rng.next() < growth) vegetation[i] = Math.min(240, vegetation[i] + 2);
      else if (growth < 0 && vegetation[i] > 12) vegetation[i] -= Math.ceil(vegetation[i] * 0.03 * -growth);
      if (wet > 0) moisture[i] = Math.min(255, moisture[i] + Math.round(8 * wet));
      else if (wet < 0) moisture[i] = Math.max(stat.waterProx[i] >> 1, moisture[i] + Math.round(4 * wet));
      if (earth && rng.next() < 0.08 * Math.abs(earth)) soil[i] = Math.max(5, Math.min(250, soil[i] + Math.sign(earth)));
    });
  }
  if (!vigour && !temper && !wander) return;
  for (let k = 0; k < L.count; k++) {
    if (L.id[k] === 0 || near(world, k, s.x, s.y, s.r) > 1) continue;
    if (vigour > 0 && L.health[k] < 100) L.health[k] = Math.min(100, L.health[k] + 3 * vigour * f);
    if (rng.next() > 0.12 * f) continue;
    if (temper) shift(L.temper, k, 9 * temper);
    if (wander) {
      shift(L.curious, k, 8 * wander);
      shift(L.bold, k, 8 * wander);
    }
  }
  if (vigour < 0) s.killed += toll(world, Death.Disease, (k) => (near(world, k, s.x, s.y, s.r) < 1 ? 0.0022 * f * -vigour : 0));
}
/** How much readier than usual a mind is for new ideas at this spot, because of what lies over it. */
export function insightAt(world: World, x: number, y: number): number {
  let k = 1;
  for (const s of world.spells) if (s.fx?.insight && ((x - s.x) ** 2 + (y - s.y) ** 2) < s.r * s.r) k *= s.fx.insight > 0 ? 1 + 30 * s.fx.insight * s.power : 0.1;
  return k;
}

/** One day: what is running takes its daily toll or ends, and the dice are thrown for what comes next. */
export function upheavalDaily(world: World): void {
  if (!world.lifeSeeded) return;
  const { rng, stat, size, life: L, vegetation } = world;
  driftDaily(world);
  swing(world);
  unrest(world);
  legend(world);
  for (const s of world.spells) {
    const f = fade(world, s) * s.power;
    if (s.kind === 'plague') {
      // It takes only to the blood of its first host's kin.
      // A few fall sick out of nowhere; from there on it goes from body to body (see infect, in life.ts).
      for (let n = 0, tries = 0; n < 2 + Math.round(6 * f) && tries < 400; tries++) if (infect(world, someone(world), (s.id % 255) + 1)) n++;
      if (rng.next() < 0.012) {
        // Now and then it changes, and finds itself a new kind of victim.
        let k = rng.int(L.count);
        while (L.id[k] === 0) k = (k + 1) % L.count;
        if (L.species[k] !== s.species) {
          const from = world.species.find((sp) => sp.id === s.species)?.name;
          s.species = L.species[k];
          s.host = Array.from(L.genome.subarray(k * GENES, k * GENES + GENES));
          s.power = Math.min(1, s.power + 0.15 * rng.next());
          s.endTick += Math.round(rng.range(8, 25) * TICKS_PER_DAY);
          s.x = L.x[k];
          s.y = L.y[k];
          world.events.push({ tick: world.tick, type: 'plague', significance: 5, title: `The ${s.name} plague mutates and leaps from the ${from ?? 'last kind'} to the ${world.species.find((sp) => sp.id === s.species)?.name}`, detail: { spell: s.id, name: s.name, species: s.species }, refKind: 'species', refId: s.species, x: clampCell(world, s.x), y: clampCell(world, s.y) });
        }
      }
    } else if (s.kind === 'blight') {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && vegetation[i] > 20) vegetation[i] -= Math.round(vegetation[i] * 0.09 * f * (1 - d2));
      });
    } else if (s.kind === 'winter') {
      for (let k = 0; k < stat.land.length; k++) if (vegetation[stat.land[k]] > 15 && rng.next() < 0.6 * f) vegetation[stat.land[k]] -= 1 + (vegetation[stat.land[k]] >> 6);
    }
  }
  for (let k = world.spells.length - 1; k >= 0; k--) {
    if (world.tick < world.spells[k].endTick) continue;
    const s = world.spells[k];
    passed(world, s);
    if (s.kind === 'hurricane' && rng.next() < Math.min(0.8, 0.3 * oddsOf(world, 'strangers'))) strangers(world); // what the wind and waves carried in
    world.spells.splice(k, 1);
  }

  const scale = Math.max(0.6, Math.sqrt(stat.land.length / 370_000)) * (world.climate.unrest ?? 1);
  const caused: [event: number, after: Strike][] = [];
  /** Whether it strikes today: by the odds of these times, or because something earlier has set it off. */
  const roll = (kind: Exclude<Strike, 'legend'>, times = 1): boolean => {
    const after = takeDue(world, kind);
    if (after) caused.push([world.events.length, after]);
    else if (rng.next() >= (RATES[kind] * oddsOf(world, kind) * times * scale) / DAYS_PER_YEAR) return false;
    setsOff(world, kind);
    return true;
  };
  const season = seasonalOffset(worldDate(world.tick).yearPhase);
  const warm = world.climate.offset;
  const base = (world.geo?.base.size ?? size) / 768;
  const land = () => stat.land[rng.int(stat.land.length)];
  const days = (a: number, b: number) => Math.round(rng.range(a, b) * TICKS_PER_DAY);
  const begin = (kind: SpellKind, at: number, r: number, ticks: number, title: (s: Spell) => string, extra: Partial<Spell> = {}): Spell => {
    const s: Spell = { id: world.nextId++, kind, name: inventName(() => rng.next()), startTick: world.tick, endTick: world.tick + ticks, x: at % size, y: Math.floor(at / size), r: r * base, vx: 0, vy: 0, power: severity(rng), killed: 0, ...extra };
    world.spells.push(s);
    world.events.push({ tick: world.tick, type: kind === 'winter' ? 'meteor' : kind, significance: s.power > 0.75 ? 5 : s.power > 0.4 ? 4 : 3, title: title(s), detail: { spell: s.id, name: s.name, power: +s.power.toFixed(2), days: Math.round(ticks / TICKS_PER_DAY) }, x: clampCell(world, s.x), y: clampCell(world, s.y) });
    return s;
  };
  const grade = (s: Spell, mild: string, bad: string, dire: string) => (s.power > 0.75 ? dire : s.power > 0.4 ? bad : mild);

  if (roll('hurricane', (warm > 2 ? 1.5 : 1) * (season > -4 ? 1.2 : 0.4))) {
    // It comes in from one side of the sea and crosses towards some point ashore.
    const a = rng.next() * Math.PI * 2;
    const to = land();
    const from = size * 0.62;
    const x = (to % size) + Math.cos(a) * from;
    const y = Math.floor(to / size) + Math.sin(a) * from;
    const ticks = days(5, 10);
    const hours = ticks / 6;
    begin('hurricane', to, rng.range(90, 190), ticks, (s) => `${grade(s, 'Hurricane', 'Great hurricane', 'Monster hurricane')} ${s.name} bears down on the ${place(world, to % size, Math.floor(to / size))}`, { x, y, vx: (-Math.cos(a) * from * 2) / hours, vy: (-Math.sin(a) * from * 2) / hours });
  }
  if (season + warm < -2 && roll('blizzard', 2.2)) {
    begin('blizzard', land(), rng.range(130, 330), days(6, 22), (s) => `${grade(s, 'A blizzard', 'A fierce blizzard', 'A deadly blizzard')} buries the ${place(world, s.x, s.y)}`, { vx: rng.range(-0.25, 0.25), vy: rng.range(-0.25, 0.25) });
  }
  if (season + warm > 3 && roll('heatwave', 2.2)) begin('heatwave', land(), rng.range(150, 360), days(9, 28), (s) => `${grade(s, 'A heatwave', 'A fierce heatwave', 'A killing heatwave')} settles on the ${place(world, s.x, s.y)}`);
  if (roll('deluge')) begin('deluge', land(), rng.range(90, 220), days(4, 12), (s) => `${grade(s, 'Heavy rains flood', 'Floods swamp', 'A catastrophic flood drowns')} the ${place(world, s.x, s.y)}`);
  if (season > -3 && roll('thunder')) begin('thunder', land(), rng.range(70, 170), days(2, 6), (s) => `${grade(s, 'A dry thunderstorm rakes', 'Lightning sets fire to', 'A firestorm of lightning tears across')} the ${place(world, s.x, s.y)}`, { vx: rng.range(-1, 1), vy: rng.range(-1, 1) });
  if (roll('blight')) begin('blight', land(), rng.range(110, 260), days(25, 60), (s) => `${grade(s, 'A blight spots', 'A blight withers', 'A devouring blight strips')} the plants of the ${place(world, s.x, s.y)}`);
  if (season > 0 && roll('bloom', 2)) begin('bloom', land(), rng.range(120, 280), days(15, 35), (s) => `${s.power > 0.6 ? 'A great flowering spreads' : 'Flowers burst'} across the ${place(world, s.x, s.y)}`);
  if (L.alive > 2000 && roll('plague', Math.min(2, L.alive / 20_000))) {
    // The first to fall sick is any animal at all, so the commonest kinds are the likeliest hosts.
    const k = someone(world);
    const kind = world.species.find((sp) => sp.id === L.species[k]);
    begin('plague', (L.y[k] | 0) * size + (L.x[k] | 0), 200, days(20, 60), (s) => `${s.name} ${grade(s, 'fever', 'plague', 'death')} breaks out among the ${kind?.name ?? 'animals'}`, { host: Array.from(L.genome.subarray(k * GENES, k * GENES + GENES)), species: L.species[k] });
    const e = world.events[world.events.length - 1];
    e.refKind = 'species';
    e.refId = L.species[k];
  }
  if (season > 0 && roll('swarm', world.drought.active || world.spells.some((s) => s.kind === 'heatwave') ? 6 : 1.6)) begin('swarm', land(), rng.range(50, 130), days(7, 25), (s) => `${grade(s, 'A swarm of locusts settles on', 'Locusts darken the sky over', 'A plague of locusts devours')} the ${place(world, s.x, s.y)}`, { vx: rng.range(-0.9, 0.9), vy: rng.range(-0.9, 0.9) });
  if (stat.shallow.length > 500 && season > -4 && roll('redtide')) begin('redtide', stat.shallow[rng.int(stat.shallow.length)], rng.range(110, 260), days(8, 26), (s) => `${grade(s, 'A red tide drifts into', 'A red tide poisons', 'A deadly red tide chokes')} the ${place(world, s.x, s.y)}`, { vx: rng.range(-0.2, 0.2), vy: rng.range(-0.2, 0.2) });
  if (roll('radiance')) begin('radiance', land(), size, days(5, 30), (s) => (s.power > 0.6 ? 'A star explodes nearby: strange light floods the world, and nothing born under it will be ordinary' : 'Strange lights fill the sky, and strange young are being born'));
  if (L.alive > 1000 && roll('frenzy')) {
    const k = someone(world);
    begin('frenzy', (L.y[k] | 0) * size + (L.x[k] | 0), rng.range(50, 130), days(3, 12), (s) => `${grade(s, 'Animals turn on each other in', 'A killing madness grips', 'Blood frenzy sweeps')} the ${place(world, s.x, s.y)}`);
  }
  if (L.alive > 1000 && roll('exodus')) {
    const k = someone(world);
    const kind = world.species.find((sp) => sp.id === L.species[k]);
    const a = rng.next() * Math.PI * 2;
    // Towards land, not out to sea.
    const to = land();
    const d = Math.hypot((to % size) - L.x[k], Math.floor(to / size) - L.y[k]) || 1;
    const v = rng.range(0.5, 1.1);
    if (d > 120 * base) begin('exodus', (L.y[k] | 0) * size + (L.x[k] | 0), rng.range(90, 170), Math.round((d / v) * 6), (s) => `The ${kind?.name ?? 'herds'} are on the move: a great trek sets out from the ${place(world, s.x, s.y)} for the ${place(world, to % size, Math.floor(to / size))}`, { vx: (((to % size) - L.x[k]) / d) * v + Math.cos(a) * 0.05, vy: ((Math.floor(to / size) - L.y[k]) / d) * v, species: L.species[k] });
  }
  if (roll('fissure')) fissure(world, base);
  if (roll('seamount')) seamount(world);
  if (roll('meteor')) meteor(world, base);
  if (roll('quake')) quake(world, base);
  if (roll('strangers')) strangers(world);
  if (roll('anomaly')) {
    const fx = drawFx(rng);
    // Anything from a valley for a few days to half the world for a season.
    begin('anomaly', land(), 50 + 420 * rng.next() ** 2, Math.round((3 + 110 * rng.next() ** 3) * TICKS_PER_DAY), (s) => `${s.power > 0.75 ? 'Something nobody can explain engulfs' : s.power > 0.4 ? 'Something nobody can explain settles over' : 'Something odd stirs in'} the ${place(world, s.x, s.y)}, the ${s.name}: ${describeFx(fx)}`, { fx, vx: rng.range(-0.5, 0.5), vy: rng.range(-0.5, 0.5) });
  }
  for (const [k, after] of caused) if (world.events[k]) world.events[k].detail.causes = [`It was set off by the ${STRIKE_NAMES[after]} before it, as can happen in these years`];
}

function passed(world: World, s: Spell): void {
  const over: Record<SpellKind, string> = {
    hurricane: `Hurricane ${s.name} blows itself out`, blizzard: `The blizzard over the ${place(world, s.x, s.y)} ends`, heatwave: `The heatwave on the ${place(world, s.x, s.y)} breaks`,
    deluge: 'The floods go down', thunder: 'The lightning passes', plague: `The ${s.name} plague burns out`, blight: 'The blight dies back', bloom: 'The great flowering is over', swarm: 'The locusts are gone', redtide: 'The red tide clears', radiance: 'The strange light fades', frenzy: 'The madness passes', exodus: `The great trek ends in the ${place(world, s.x, s.y)}`, winter: 'The ash clears and the sun returns',
    anomaly: `The ${s.name} lifts, as strangely as it came`,
  };
  world.events.push({ tick: world.tick, type: s.kind === 'winter' ? 'meteor' : s.kind, significance: s.killed >= 3000 ? 5 : s.killed >= 400 ? 4 : 2, title: `${over[s.kind]}${s.killed ? `: ${some(s.killed)} dead` : ''}`, detail: { spell: s.id, name: s.name, killed: s.killed, over: true }, x: clampCell(world, s.x), y: clampCell(world, s.y) });
}

/** Any living animal, each as likely as the next. */
function someone(world: World): number {
  const L = world.life;
  let k = world.rng.int(L.count);
  while (L.id[k] === 0) k = (k + 1) % L.count;
  return k;
}

/** The world has moods: long quiets and ages when everything happens at once. Nobody knows how long one lasts. */
function unrest(world: World): void {
  const c = world.climate;
  const { rng } = world;
  if (world.tick < (c.moodTick ?? 0)) return;
  const was = c.unrest ?? 1;
  c.unrest = +Math.exp(rng.range(-1.1, 1.35)).toFixed(2); // a third as much as usual, up to nearly four times
  c.moodTick = world.tick + Math.round(rng.range(0.3, 1) ** 2 * 4 * DAYS_PER_YEAR) * TICKS_PER_DAY;
  const word = c.unrest > 2.4 ? ['An age of upheaval begins', 5] : c.unrest > 1.5 && was < 1.5 ? ['The world grows restless', 4] : c.unrest < 0.55 && was >= 0.55 ? ['A long quiet settles over the world', 4] : null;
  if (word) world.events.push({ tick: world.tick, type: 'unrest', significance: word[1] as number, title: word[0] as string, detail: { unrest: c.unrest } });
}

/** Somewhere, one animal stands out. The world follows it until it dies. */
function legend(world: World): void {
  const { rng, life: L } = world;
  const now = world.legend;
  if (now) {
    if (L.id[now.slot] === now.id) {
      now.x = Math.round(L.x[now.slot]);
      now.y = Math.round(L.y[now.slot]);
      return;
    }
    const days = Math.max(1, Math.round((world.tick - now.sinceTick) / TICKS_PER_DAY));
    const kind = world.species.find((sp) => sp.id === now.species)?.name;
    world.events.push({ tick: world.tick, type: 'legend', significance: 4, title: `${now.name} of the ${kind} is dead, ${days} day${days === 1 ? '' : 's'} after its name was made`, detail: { name: now.name, deed: now.deed, days, over: true }, refKind: 'species', refId: now.species, x: clampCell(world, now.x), y: clampCell(world, now.y) });
    world.legend = null;
    return;
  }
  if (L.alive < 300 || rng.next() > (RATES.legend * oddsOf(world, 'legend')) / DAYS_PER_YEAR) return;
  const u = (s: number, g: number) => L.genome[s * GENES + g] / 255;
  const feats: [string, (s: number) => number][] = [
    ['the oldest animal alive', (s) => L.age[s]],
    ['the most skilled hunter alive', (s) => (L.hunts[s] ? L.hunt[s] : 0)],
    ['the largest animal alive', (s) => (L.age[s] > L.maturity[s] ? L.mass[s] : 0)],
    ['the fastest animal alive', (s) => (L.age[s] > L.maturity[s] ? L.speed[s] : 0)],
    ['survivor of more attacks than any other', (s) => L.wary[s]],
    ['the brightest light on the island', (s) => (u(s, Gene.Glow) > 0.4 ? u(s, Gene.Glow) : 0)],
    ['the most venomous creature alive', (s) => (u(s, Gene.Venom) > 0.4 ? u(s, Gene.Venom) : 0)],
    ['bearer of the greatest horns alive', (s) => (u(s, Gene.Horn) > 0.4 ? u(s, Gene.Horn) : 0)],
    ['the strongest flyer alive', (s) => (L.lift[s] >= CAN_FLY ? L.lift[s] : 0)],
  ];
  const [deed, score] = feats[rng.int(feats.length)];
  let best = -1;
  let most = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const v = score(s);
    if (v > most) most = v, best = s;
  }
  if (best < 0) return;
  const name = inventName(() => rng.next());
  const kind = world.species.find((sp) => sp.id === L.species[best])?.name;
  world.legend = { id: L.id[best], slot: best, species: L.species[best], name, deed, sinceTick: world.tick, x: Math.round(L.x[best]), y: Math.round(L.y[best]) };
  world.events.push({ tick: world.tick, type: 'legend', significance: 4, title: `A legend is made: ${name} of the ${kind}, ${deed}`, detail: { name, deed, organism: L.id[best] }, refKind: 'species', refId: L.species[best], x: world.legend.x, y: world.legend.y });
}

/** How many times likelier than usual a freak birth is just now. */
export function freakOdds(world: World): number {
  let k = 1;
  for (const s of world.spells) if (s.kind === 'radiance') k += 20 * s.power * fade(world, s);
    else if (s.fx?.strange) k += 8 * s.fx.strange * s.power * fade(world, s);
  return k;
}

/** The ground splits open far from the mountain, and fire comes out. */
function fissure(world: World, base: number): void {
  const { rng, size, stat, vegetation, soil } = world;
  const from = stat.land[rng.int(stat.land.length)];
  const a = rng.next() * Math.PI * 2;
  const length = Math.round(rng.range(40, 150) * base);
  const cells = new Set<number>();
  let x = from % size;
  let y = Math.floor(from / size);
  for (let k = 0, bend = a; k < length; k++) {
    bend += rng.range(-0.25, 0.25);
    x += Math.cos(bend);
    y += Math.sin(bend);
    for (let oy = -3; oy <= 3; oy++) for (let ox = -3; ox <= 3; ox++) {
      const i = Math.round(y + oy) * size + Math.round(x + ox);
      if (x > 4 && y > 4 && x < size - 4 && y < size - 4 && stat.water[i] === Water.Land) cells.add(i);
    }
  }
  const L = world.life;
  const killed = toll(world, Death.Fire, (s) => (cells.has((L.y[s] | 0) * size + (L.x[s] | 0)) ? 0.9 : 0));
  for (const i of cells) {
    if (rng.next() < 0.15) ignite(world, i);
    else if (!world.burnFlag[i]) vegetation[i] = 0;
    soil[i] = Math.min(255, soil[i] + 40);
  }
  const mid = [((from % size) + x) / 2, (Math.floor(from / size) + y) / 2];
  scar(world, 'rift', mid[0], mid[1], length / 2);
  world.events.push({ tick: world.tick, type: 'fissure', significance: 5, title: `The earth splits open in the ${place(world, mid[0], mid[1])} and lava pours out${killed ? `, killing ${some(killed)}` : ''}`, detail: { length, killed }, x: clampCell(world, mid[0]), y: clampCell(world, mid[1]) });
}

/** The long swing of the climate: every few years it sets out for somewhere new. */
function swing(world: World): void {
  const c = world.climate;
  const { rng } = world;
  if (world.tick >= c.turnTick) {
    const first = c.turnTick === 0;
    c.turnTick = world.tick + Math.round(rng.range(2.5, 11) * DAYS_PER_YEAR) * TICKS_PER_DAY;
    // Three throws in a row make extremes rare but real.
    c.target = first ? 0 : +((rng.next() + rng.next() - 1) * 9).toFixed(1);
    const by = c.target - c.offset;
    if (!first && Math.abs(by) > 1.5) {
      const title = c.target < -3.5 ? 'An ice age is coming: the climate turns sharply colder' : c.target > 3.5 ? 'A hothouse age is coming: the climate turns sharply hotter' : by < 0 ? 'The climate begins to cool' : 'The climate begins to warm';
      world.events.push({ tick: world.tick, type: 'climate_shift', significance: Math.abs(c.target) > 3.5 ? 5 : 4, title, detail: { from: +c.offset.toFixed(1), to: c.target } });
    }
  }
  const step = 0.022;
  c.offset = +(Math.abs(c.target - c.offset) < step ? c.target : c.offset + Math.sign(c.target - c.offset) * step).toFixed(3);
}

function scar(world: World, kind: Scar['kind'], x: number, y: number, r: number): void {
  world.scars.push({ kind, x: Math.round(x), y: Math.round(y), r: Math.round(r), tick: world.tick });
  if (world.scars.length > SCARS_KEPT) world.scars.shift();
}

/** A rock from space: anything from a fireball to the end of an age. */
function meteor(world: World, base: number): void {
  const { rng, size, stat, vegetation, soil, life: L } = world;
  const r = Math.min(230, 8 * Math.pow(Math.max(1e-4, rng.next()), -0.75)) * base;
  const x = rng.int(size);
  const y = rng.int(size);
  const at = stat.water[y * size + x];
  const wet = at === Water.Ocean;
  const before = L.alive;
  if (!wet) {
    disc(world, x, y, r * 2.2, (i, d2) => {
      const d = Math.sqrt(d2) * 2.2;
      if (d < 1) {
        vegetation[i] = 0;
        soil[i] = soil[i] >> 1;
        world.carrion[i] = 0;
      } else if (vegetation[i] > 60 && d < 1.5 && rng.next() < 0.03) {
        world.moisture[i] = Math.min(world.moisture[i], 50);
        ignite(world, i);
      }
    });
    toll(world, Death.Fire, (s) => {
      const d = Math.sqrt(near(world, s, x, y, r));
      return d < 1 ? 1 : d < 2.2 ? 0.6 * (1 - (d - 1) / 1.2) : 0;
    });
    scar(world, 'crater', x, y, r);
  }
  const killed = before - L.alive;
  const size1 = r / base;
  const what = size1 > 90 ? 'A colossal asteroid' : size1 > 40 ? 'An asteroid' : size1 > 18 ? 'A large meteorite' : 'A meteorite';
  if (!wet || size1 > 18) {
    world.events.push({ tick: world.tick, type: 'meteor', significance: size1 > 40 || killed > 1500 ? 5 : 4, title: wet ? `${what} plunges into the sea` : `${what} strikes the ${place(world, x, y)}${killed ? `, killing ${some(killed)}` : ''}`, detail: { radius: Math.round(r), killed }, x, y });
  }
  if (wet && size1 > 18) wave(world, x, y, Math.min(1, size1 / 80), base);
  if (size1 > 45) {
    // Enough dust to dim the sun.
    const power = Math.min(1, 0.3 + (size1 - 45) / 150);
    world.spells.push({ id: world.nextId++, kind: 'winter', name: 'Impact winter', startTick: world.tick, endTick: world.tick + Math.round((40 + 170 * power) * TICKS_PER_DAY), x, y, r: size, vx: 0, vy: 0, power, killed: 0 });
    world.events.push({ tick: world.tick, type: 'meteor', significance: 5, title: 'Dust from the impact blots out the sun: an impact winter begins', detail: { power: +power.toFixed(2) }, x, y });
  }
}

function quake(world: World, base: number): void {
  const { rng, size, stat } = world;
  const power = severity(rng);
  const offshore = stat.shallow.length > 0 && rng.next() < 0.5;
  const i = offshore ? stat.shallow[rng.int(stat.shallow.length)] : stat.land[rng.int(stat.land.length)];
  const x = i % size;
  const y = Math.floor(i / size);
  const r = (60 + 150 * power) * base;
  const steep = (s: number) => stat.slope[(world.life.y[s] | 0) * size + (world.life.x[s] | 0)];
  const killed = toll(world, Death.Exposure, (s) => (near(world, s, x, y, r) < 1 && world.life.lift[s] < CAN_FLY ? 0.03 * power + 0.5 * power * Math.min(1, steep(s)) ** 2 : 0)); // landslides
  world.volcano.pressure += 45 * power; // the mountain feels it too
  if (!offshore) scar(world, 'rift', x, y, r * 0.35);
  world.events.push({ tick: world.tick, type: 'earthquake', significance: power > 0.75 ? 5 : power > 0.4 ? 4 : 3, title: `${power > 0.75 ? 'A violent earthquake' : power > 0.4 ? 'A strong earthquake' : 'An earthquake'} shakes the ${place(world, x, y)}${killed ? `, killing ${some(killed)}` : ''}`, detail: { power: +power.toFixed(2), killed, offshore }, x, y });
  if (offshore && power > 0.3) wave(world, x, y, power, base);
  // A strong enough shock heaves the sea floor along the nearest coast out of the water.
  if (power > 0.4 && rng.next() < (offshore ? 0.8 : 0.35)) {
    const up = upthrust(world, 'heave', power, x, y);
    if (up) world.events.push({ tick: world.tick, type: 'new_land', significance: up.gain > 6000 ? 5 : 4, title: `The earthquake heaves the sea floor up off the ${place(world, up.form.x, up.form.y)}: about ${up.gain.toLocaleString('en')} cells of new land are rising`, detail: { gain: up.gain, cause: 'earthquake' }, x: clampCell(world, up.form.x), y: clampCell(world, up.form.y) });
  }
}

/** Fire under the sea: a new volcanic island climbs out of open water in a matter of weeks. */
function seamount(world: World): void {
  const power = severity(world.rng);
  const up = upthrust(world, 'seamount', power);
  if (!up) return;
  const { x, y, r, name } = up.form;
  const killed = toll(world, Death.Fire, (s) => (near(world, s, x, y, r) < 1 ? 0.7 : 0));
  world.volcano.pressure = Math.max(0, world.volcano.pressure - 30); // the fire has found another way out
  world.events.push({ tick: world.tick, type: 'new_land', significance: 5, title: `An undersea volcano erupts: ${name} is rising from the ${place(world, x, y)}${killed ? `, and ${some(killed)} are boiled alive` : ''}`, detail: { gain: up.gain, cause: 'volcano', name, killed }, x: clampCell(world, x), y: clampCell(world, y) });
}

/** A great wave: it runs in over whatever low ground faces it. */
function wave(world: World, x: number, y: number, power: number, base: number): void {
  const { size, stat, vegetation, soil, life: L } = world;
  const r = (170 + 330 * power) * base;
  const top = SEA_LEVEL + 0.012 + 0.03 * power;
  // How far inland it gets: a flood from the sea over ground lower than its crest.
  const depth = Math.round((10 + 34 * power) * base);
  const far = new Uint8Array(size * size);
  let edge: number[] = [];
  disc(world, x, y, r, (i) => {
    if (stat.water[i] !== Water.Ocean) return;
    for (const j of [i - 1, i + 1, i - size, i + size]) if (j >= 0 && j < far.length && stat.water[j] !== Water.Ocean && stat.height[j] < top && !far[j]) far[j] = 1, edge.push(j);
  });
  let flooded = 0;
  for (let d = 1; d < depth && edge.length; d++) {
    const next: number[] = [];
    for (const i of edge) {
      flooded++;
      if (stat.water[i] === Water.Land) {
        vegetation[i] = Math.round(vegetation[i] * 0.25);
        soil[i] = Math.max(8, Math.round(soil[i] * 0.8)); // salt
      }
      for (const j of [i - 1, i + 1, i - size, i + size]) if (!far[j] && stat.water[j] !== Water.Ocean && stat.height[j] < top) far[j] = 1, next.push(j);
    }
    edge = next;
  }
  if (flooded < 60) return;
  const killed = toll(world, Death.Exposure, (s) => (far[(L.y[s] | 0) * size + (L.x[s] | 0)] && L.lift[s] < CAN_FLY ? 0.75 * Math.max(0.05, 1 - 1.6 * L.swim[s]) : 0));
  scar(world, 'wave', x, y, r);
  world.events.push({ tick: world.tick, type: 'tsunami', significance: killed > 300 || flooded > 25_000 ? 5 : killed > 20 ? 4 : 3, title: `A tsunami sweeps the shores of the ${place(world, x, y)}${killed ? `, drowning ${some(killed)}` : ''}`, detail: { flooded, killed, power: +power.toFixed(2) }, x, y });
}

/**
 * Castaways: a few animals of a kind nobody has seen before, clinging to driftwood from beyond the map. Their
 * bodies are drawn at random, so nobody knows what will step ashore; most do not last, and some take over.
 */
function strangers(world: World): void {
  const { rng, size, stat } = world;
  for (let tries = 0; tries < 400; tries++) {
    const i = stat.land[rng.int(stat.land.length)];
    if (stat.water[i] !== Water.Land || world.vegetation[i] < 40 || stat.waterDist[i] > 20) continue;
    const x = i % size;
    const y = Math.floor(i / size);
    if (![i - 14, i + 14, i - 14 * size, i + 14 * size].some((j) => stat.water[j] === Water.Ocean)) continue;
    const u = (lo: number, hi: number) => Math.round(255 * rng.range(lo, hi));
    const g = new Array<number>(GENES).fill(0);
    for (let k = 0; k < Gene.Swim; k++) g[k] = u(0.1, 0.9);
    const life = rng.next();
    const hunter = life < 0.5;
    g[Gene.Diet] = hunter ? u(0.78, 1) : life < 0.88 ? u(0, 0.12) : u(0.4, 0.6);
    g[Gene.Size] = hunter ? u(0.35, 0.95) : u(0.05, 1);
    g[Gene.Speed] = hunter ? u(0.65, 1) : u(0.4, 0.95);
    g[Gene.Aggression] = hunter ? u(0.6, 1) : u(0, 0.6);
    g[Gene.Fertility] = u(0.25, 0.75);
    g[Gene.Lifespan] = u(0.2, 0.6);
    g[Gene.Mutability] = u(0.3, 0.8);
    g[Gene.Armor] = rng.next() < 0.3 ? u(0.35, 0.9) : u(0, 0.15);
    // It has just survived a voyage: it can stand the climate it lands in.
    g[Gene.Thermal] = Math.min(255, Math.max(0, Math.round(((stat.baseTemp[i] + world.climate.offset + 5) / 40) * 255)));
    const limb = rng.next();
    if (limb < 0.2) g[Gene.Swim] = u(0.42, 0.9);
    else if (limb < 0.42) {
      g[Gene.Wing] = u(0.7, 1); // flyers have to be light
      g[Gene.Size] = u(0.05, 0.38);
      g[Gene.Armor] = 0;
    } else if (limb < 0.58) g[Gene.Neck] = u(0.45, 1);
    for (let k = Gene.Horn; k <= Gene.Sail; k++) if (rng.next() < 0.33) g[k] = u(0.35, 1);
    arrive(world, g, x, y, hunter ? 14 + rng.int(14) : 24 + rng.int(40));
    return;
  }
}
