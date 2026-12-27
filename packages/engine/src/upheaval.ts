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
import { arrive, strike } from './life.ts';
import { CAN_FLY, Death, GENES, Gene, geneticDistance, inventName } from './organisms.ts';
import type { World } from './world.ts';

export type SpellKind = 'hurricane' | 'blizzard' | 'heatwave' | 'deluge' | 'thunder' | 'plague' | 'blight' | 'bloom' | 'winter';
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
}
export interface Climate {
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

/** Strikes per world year on an island of the founding size; places twice as large see more. */
const RATES = { hurricane: 1.1, blizzard: 1.3, heatwave: 1, deluge: 0.8, thunder: 0.9, plague: 0.55, blight: 0.35, bloom: 0.5, meteor: 0.4, quake: 0.45, strangers: 0.9 } as const;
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
  return world.spells.filter((s) => s.kind === 'blizzard' || s.kind === 'heatwave').map((s) => ({ x: s.x, y: s.y, r2: s.r * s.r, t: (s.kind === 'blizzard' ? -(10 + 16 * s.power) : 8 + 12 * s.power) * fade(world, s) }));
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
    } else if (s.kind === 'bloom' && world.tick % 24 === 0) {
      disc(world, s.x, s.y, s.r, (i, d2) => {
        if (stat.water[i] === Water.Land && vegetation[i] > 2 && rng.next() < 0.5 * f * (1 - d2)) vegetation[i] = Math.min(235, vegetation[i] + 4);
        if (stat.water[i] === Water.Land && soil[i] < 250 && rng.next() < 0.03 * f) soil[i]++;
      });
    }
  }
}

/** One day: what is running takes its daily toll or ends, and the dice are thrown for what comes next. */
export function upheavalDaily(world: World): void {
  if (!world.lifeSeeded) return;
  const { rng, stat, size, life: L, vegetation } = world;
  swing(world);
  for (const s of world.spells) {
    const f = fade(world, s) * s.power;
    if (s.kind === 'plague') {
      // It follows the blood, not the map: close relatives of its first host fall sick wherever they are, distant ones never do.
      const pops = new Map<number, number>();
      for (let k = 0; k < L.count; k++) if (L.id[k]) pops.set(L.species[k], (pops.get(L.species[k]) ?? 0) + 1);
      const reach = 9 + 7 * s.power;
      s.killed += toll(world, Death.Disease, (k) => {
        const crowd = Math.min(1, (pops.get(L.species[k])! / Math.max(1, L.alive)) * 6);
        if (crowd < 0.02) return 0;
        const d = geneticDistance(L.genome, k * GENES, s.host!, 0);
        return d >= reach ? 0 : 0.24 * f * crowd * (1 - d / reach);
      });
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
    passed(world, world.spells[k]);
    world.spells.splice(k, 1);
  }

  const scale = Math.max(0.6, Math.sqrt(stat.land.length / 370_000));
  const roll = (perYear: number) => rng.next() < (perYear * scale) / DAYS_PER_YEAR;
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

  if (roll(RATES.hurricane * (warm > 2 ? 1.5 : 1) * (season > -4 ? 1.2 : 0.4))) {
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
  if (season + warm < -2 && roll(RATES.blizzard * 2.2)) {
    begin('blizzard', land(), rng.range(130, 330), days(6, 22), (s) => `${grade(s, 'A blizzard', 'A fierce blizzard', 'A deadly blizzard')} buries the ${place(world, s.x, s.y)}`, { vx: rng.range(-0.25, 0.25), vy: rng.range(-0.25, 0.25) });
  }
  if (season + warm > 3 && roll(RATES.heatwave * 2.2)) begin('heatwave', land(), rng.range(150, 360), days(9, 28), (s) => `${grade(s, 'A heatwave', 'A fierce heatwave', 'A killing heatwave')} settles on the ${place(world, s.x, s.y)}`);
  if (roll(RATES.deluge)) begin('deluge', land(), rng.range(90, 220), days(4, 12), (s) => `${grade(s, 'Heavy rains flood', 'Floods swamp', 'A catastrophic flood drowns')} the ${place(world, s.x, s.y)}`);
  if (season > -3 && roll(RATES.thunder)) begin('thunder', land(), rng.range(70, 170), days(2, 6), (s) => `${grade(s, 'A dry thunderstorm rakes', 'Lightning sets fire to', 'A firestorm of lightning tears across')} the ${place(world, s.x, s.y)}`, { vx: rng.range(-1, 1), vy: rng.range(-1, 1) });
  if (roll(RATES.blight)) begin('blight', land(), rng.range(110, 260), days(25, 60), (s) => `${grade(s, 'A blight spots', 'A blight withers', 'A devouring blight strips')} the plants of the ${place(world, s.x, s.y)}`);
  if (season > 0 && roll(RATES.bloom * 2)) begin('bloom', land(), rng.range(120, 280), days(15, 35), (s) => `${s.power > 0.6 ? 'A great flowering spreads' : 'Flowers burst'} across the ${place(world, s.x, s.y)}`);
  if (L.alive > 2000 && roll(RATES.plague * Math.min(2, L.alive / 20_000))) {
    // The first to fall sick is any animal at all, so the commonest kinds are the likeliest hosts.
    let k = rng.int(L.count);
    while (L.id[k] === 0) k = (k + 1) % L.count;
    const kind = world.species.find((sp) => sp.id === L.species[k]);
    begin('plague', (L.y[k] | 0) * size + (L.x[k] | 0), 200, days(20, 60), (s) => `${s.name} ${grade(s, 'fever', 'plague', 'death')} breaks out among the ${kind?.name ?? 'animals'}`, { host: Array.from(L.genome.subarray(k * GENES, k * GENES + GENES)), species: L.species[k] });
    const e = world.events[world.events.length - 1];
    e.refKind = 'species';
    e.refId = L.species[k];
  }
  if (roll(RATES.meteor)) meteor(world, base);
  if (roll(RATES.quake)) quake(world, base);
  if (roll(RATES.strangers)) strangers(world);
}

function passed(world: World, s: Spell): void {
  const over: Record<SpellKind, string> = {
    hurricane: `Hurricane ${s.name} blows itself out`, blizzard: `The blizzard over the ${place(world, s.x, s.y)} ends`, heatwave: `The heatwave on the ${place(world, s.x, s.y)} breaks`,
    deluge: 'The floods go down', thunder: 'The lightning passes', plague: `The ${s.name} plague burns out`, blight: 'The blight dies back', bloom: 'The great flowering is over', winter: 'The ash clears and the sun returns',
  };
  world.events.push({ tick: world.tick, type: s.kind === 'winter' ? 'meteor' : s.kind, significance: s.killed >= 3000 ? 5 : s.killed >= 400 ? 4 : 2, title: `${over[s.kind]}${s.killed ? `: ${some(s.killed)} dead` : ''}`, detail: { spell: s.id, name: s.name, killed: s.killed, over: true }, x: clampCell(world, s.x), y: clampCell(world, s.y) });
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
