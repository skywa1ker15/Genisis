/**
 * What the world has seen. Nothing here makes anything happen: it counts, compares, and when a population
 * crashes, a craft spreads or a whole kind moves house, it says so, together with what the counts show led to
 * it. An event is recorded only if the numbers crossed a line, and its causes are read off the same numbers.
 */
import type { World, WorldEvent } from './world.ts';
import { TICKS_PER_DAY } from './core.ts';
import { BONDS, DEATH_NAMES, GENES, Gene, TECHS } from './organisms.ts';
import { TECHNIQUES } from './mind.ts';
import { regionName } from './describe.ts';

/** One reading of a kind, taken every SAMPLE_DAYS days. */
export interface Reading {
  tick: number;
  pop: number;
  births: number;
  /** Deaths by cause since the last reading (DEATH_NAMES order). */
  deaths: number[];
  /** Mean energy of its members (0..1) and mean plant growth where they stand (0..255). */
  energy: number;
  plants: number;
  /** Middle of its range, in cells. */
  x: number;
  y: number;
  /** Share of its members that arrived in their block of country since the last reading. */
  moved: number;
}
/** How far one technique has travelled. */
export interface Craft {
  tech: number;
  /** Who found it first, and when. */
  firstTick: number;
  firstId: number;
  firstSpecies: number;
  /** Times it was worked out alone, and times it was learned from another. */
  found: number;
  taught: number;
  /** Living holders now, the most ever, and holders by kind. */
  holders: number;
  peak: number;
  by: [species: number, holders: number][];
  /** Mean quality of the holders' ways of doing it (0..255; 128 is ordinary). */
  way: number;
  /** Set when the last holder died. */
  lostTick: number | null;
}
export interface Watch {
  readings: [species: number, readings: Reading[]][];
  crafts: Craft[];
  /** Kills since `webTick`, as [hunter kind, prey kind, number], and the same for the period before. */
  web: [number, number, number][];
  lastWeb: [number, number, number][];
  webTick: number;
  /** Animals that crossed between regions of FLOW_CELLS cells since the last season turned: [from, to, kind, number]. Regions count row by row. */
  flows: [number, number, number, number][];
  lastFlows: [number, number, number, number][];
  flowSide: number;
  /** Societies at the last reading. */
  society: { groups: number; largest: number; followers: number; friendships: number; rivalries: number; fights: number; treks: number };
  /** Births and deaths by kind since the last reading, still being counted. */
  acc: [species: number, births: number, deaths: number[]][];
  /** Societies over time, one entry a reading (newest last), with fights and treks since the one before. */
  societies: (Watch['society'] & { tick: number })[];
  /** The land over time: mean plant growth and soil, and the share under forest. */
  land: { tick: number; plants: number; soil: number; forest: number; hunters: number; alive: number }[];
  /** Kinds by region at the last reading: [region, kind, number]. */
  regions: [number, number, number][];
  /** What has been reported lately, so one story is told once: [key, tick]. */
  told: [string, number][];
}
export const SAMPLE_DAYS = 10;
export const FLOW_CELLS = 64;
export const newWatch = (): Watch => ({ readings: [], crafts: [], web: [], lastWeb: [], webTick: 0, flows: [], lastFlows: [], flowSide: 0, society: { groups: 0, largest: 0, followers: 0, friendships: 0, rivalries: 0, fights: 0, treks: 0 }, acc: [], societies: [], land: [], regions: [], told: [] });
function account(world: World, sp: number): [number, number, number[]] {
  const { acc } = world.watch;
  let a = acc.find((q) => q[0] === sp);
  if (!a) acc.push((a = [sp, 0, DEATH_NAMES.map(() => 0)]));
  return a;
}
export function tallyBirths(world: World, sp: number, n: number): void {
  account(world, sp)[1] += n;
}
export function tallyDeath(world: World, sp: number, cause: number): void {
  account(world, sp)[2][cause]++;
}
/** Keep count of who eats whom. */
export function tallyKill(world: World, hunter: number, prey: number): void {
  add(world.watch.web, hunter, prey);
}
function add(list: [number, number, number][], a: number, b: number): void {
  const hit = list.find((e) => e[0] === a && e[1] === b);
  if (hit) hit[2]++;
  else list.push([a, b, 1]);
}

const KEEP_READINGS = 12;
const pct = (n: number, of: number) => `${Math.round((100 * n) / Math.max(1, of))}%`;
const num = (n: number) => Math.round(n).toLocaleString('en');

/** Every SAMPLE_DAYS days: take readings and look for what has changed. */
export function observeDaily(world: World): void {
  const w = world.watch;
  const day = Math.round(world.tick / TICKS_PER_DAY);
  if (day % SAMPLE_DAYS !== 0) return;
  world.ledger.prune();
  readKinds(world);
  readCrafts(world);
  readSocieties(world);
  readLand(world);
  look(world);
  w.acc = [];
  w.told = w.told.filter((t) => t[0].startsWith('trad') || world.tick - t[1] < TICKS_PER_DAY * 120);
  if (world.tick - w.webTick >= TICKS_PER_DAY * 30) {
    w.lastWeb = w.web.sort((a, b) => b[2] - a[2]).slice(0, 200);
    w.web = [];
    w.webTick = world.tick;
    w.lastFlows = w.flows.sort((a, b) => b[3] - a[3]).slice(0, 400);
    w.flows = [];
  }
}

function readKinds(world: World): void {
  const w = world.watch;
  const { life: L, size, vegetation } = world;
  const side = Math.ceil(size / FLOW_CELLS);
  const wider = w.flowSide !== 0 && w.flowSide !== side;
  w.flowSide = side;
  if (wider) L.region.fill(0); // the map has widened: regions are numbered afresh
  const sums = new Map<number, { n: number; e: number; v: number; x: number; y: number; m: number }>();
  const flows = new Map(w.flows.map((f) => [`${f[0]},${f[1]},${f[2]}`, f]));
  const regions = new Map<string, [number, number, number]>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const sp = L.species[s];
    let a = sums.get(sp);
    if (!a) sums.set(sp, (a = { n: 0, e: 0, v: 0, x: 0, y: 0, m: 0 }));
    const x = L.x[s] | 0;
    const y = L.y[s] | 0;
    a.n++;
    a.e += L.energy[s] / L.emax[s];
    a.v += vegetation[y * size + x];
    a.x += x;
    a.y += y;
    const r = ((y / FLOW_CELLS) | 0) * side + ((x / FLOW_CELLS) | 0) + 1;
    if (L.region[s] !== r) {
      if (L.region[s] !== 0) {
        a.m++;
        const key = `${L.region[s] - 1},${r - 1},${sp}`;
        const f = flows.get(key);
        if (f) f[3]++;
        else {
          const n: [number, number, number, number] = [L.region[s] - 1, r - 1, sp, 1];
          flows.set(key, n);
          w.flows.push(n);
        }
      }
      L.region[s] = r;
    }
    const key = `${r - 1},${sp}`;
    const p = regions.get(key);
    if (p) p[2]++;
    else regions.set(key, [r - 1, sp, 1]);
  }
  if (w.flows.length > 1500) w.flows = w.flows.sort((a, b) => b[3] - a[3]).slice(0, 900);
  // Country a kind held in numbers, and is now gone from, though it lives on elsewhere.
  if (!wider) for (const [r, sp, n] of w.regions) {
    if (n < 150 || regions.has(`${r},${sp}`) || !sums.has(sp)) continue;
    const x = Math.min(size - 1, (r % side) * FLOW_CELLS + 32);
    const y = Math.min(size - 1, Math.floor(r / side) * FLOW_CELLS + 32);
    const out = w.flows.filter((f) => f[0] === r && f[2] === sp).reduce((q, f) => q + f[3], 0);
    tell(world, `gone${r},${sp}`, { type: 'local_extinction', significance: 3, title: `The ${nameOf(world, sp)} have vanished from the ${regionName(world, x, y)}`, detail: { causes: [`${num(n)} lived there ${SAMPLE_DAYS} days ago`, `${num(Math.min(out, n))} walked out; the rest died there`] }, refKind: 'species', refId: sp, x, y });
  }
  w.regions = [...regions.values()].filter((r) => r[2] >= 20);
  const old = new Map(w.readings);
  const acc = new Map(w.acc.map((a) => [a[0], a]));
  w.readings = [];
  for (const [sp, a] of sums) {
    const list = old.get(sp) ?? [];
    const k = acc.get(sp);
    list.push({ tick: world.tick, pop: a.n, births: k?.[1] ?? 0, deaths: k?.[2] ?? DEATH_NAMES.map(() => 0), energy: +(a.e / a.n).toFixed(3), plants: Math.round(a.v / a.n), x: Math.round(a.x / a.n), y: Math.round(a.y / a.n), moved: +(a.m / a.n).toFixed(3) });
    w.readings.push([sp, list.slice(-KEEP_READINGS)]);
  }
}

function readCrafts(world: World): void {
  const { life: L, watch: w } = world;
  for (const c of w.crafts) {
    const by = new Map<number, number>();
    let way = 0;
    let n = 0;
    for (let s = 0; s < L.count; s++) {
      if (L.id[s] === 0 || !L.know[s * TECHS + c.tech]) continue;
      n++;
      way += L.way[s * TECHS + c.tech];
      by.set(L.species[s], (by.get(L.species[s]) ?? 0) + 1);
    }
    const had = c.holders;
    c.holders = n;
    c.by = [...by].sort((a, b) => b[1] - a[1]).slice(0, 40);
    c.way = n ? Math.round(way / n) : 0;
    if (n > c.peak) c.peak = n;
    const T = TECHNIQUES[c.tech];
    if (n === 0 && c.lostTick === null) {
      c.lostTick = world.tick;
      world.events.push({ tick: world.tick, type: 'lost_craft', significance: c.peak >= 50 ? 5 : 3, title: `The knowledge of ${T.name} has died out`, detail: { tech: T.key, causes: [had > 1 ? `The last ${num(had)} who knew it are dead` : 'The last animal that knew it is dead', c.taught ? `At most ${num(c.peak)} knew it at once; ${num(c.taught)} had learned it from another` : 'Nobody had learned it from another'] } });
    }
    for (const [sp, held] of c.by) {
      const pop = w.readings.find((r) => r[0] === sp)?.[1].at(-1)?.pop ?? 0;
      if (held < 80 || held < pop * 0.4) continue;
      const r = w.readings.find((q) => q[0] === sp)![1].at(-1)!;
      tell(world, `trad${c.tech},${sp}`, { type: 'tradition', significance: w.told.some((t) => t[0].startsWith(`trad${c.tech},`)) ? 2 : 5, title: `${T.short} has become the way of the ${nameOf(world, sp)}: ${pct(held, pop)} of them now do it`, detail: { tech: T.key, causes: [`First worked out by one of the ${nameOf(world, c.firstSpecies)} ${num((world.tick - c.firstTick) / TICKS_PER_DAY)} days ago`, `Worked out alone ${num(c.found)} times and learned from another ${num(c.taught)} times since, over all kinds`, `Plants where they live stand at ${r.plants} of 255`] }, refKind: 'species', refId: sp, x: r.x, y: r.y }, 5000);
    }
  }
}

function readSocieties(world: World): void {
  const { life: L, watch: w } = world;
  const heads = new Map<number, number>();
  let friendships = 0;
  let rivalries = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    if (L.leaderId[s] !== 0) heads.set(L.leaderId[s], (heads.get(L.leaderId[s]) ?? 0) + 1);
    for (let k = s * BONDS; k < (s + 1) * BONDS; k++) {
      if (L.bondV[k] >= 180) friendships++;
      else if (L.bondId[k] !== 0 && L.bondV[k] <= 70) rivalries++;
    }
  }
  const old = w.societies.at(-1);
  const so = w.society;
  so.groups = heads.size;
  so.largest = Math.max(0, ...heads.values()) + (heads.size ? 1 : 0);
  so.followers = [...heads.values()].reduce((a, b) => a + b, 0);
  so.friendships = friendships;
  so.rivalries = rivalries;
  w.societies.push({ ...so, tick: world.tick });
  w.societies = w.societies.slice(-60);
  const mean = w.societies.slice(-7, -1).reduce((a, b) => a + b.fights, 0) / Math.max(1, w.societies.length - 1);
  if (old && w.societies.length > 5 && so.fights > 300 && so.fights > mean * 2.5) {
    const [a, b] = [w.land.at(-1), w.land.at(-3)];
    tell(world, 'war', { type: 'war', significance: 4, title: `Fighting breaks out over food and ground: ${num(so.fights)} contests in ${SAMPLE_DAYS} days`, detail: { causes: [`${num(mean)} was usual`, ...(a && b ? [`Animals went from ${num(b.alive)} to ${num(a.alive)}, and plants from ${b.plants} to ${a.plants} of 255`] : [])] } });
  }
  so.fights = 0;
  so.treks = 0;
}

function readLand(world: World): void {
  const { stat, vegetation, soil, life: L, watch: w } = world;
  let v = 0;
  let q = 0;
  let trees = 0;
  for (let k = 0; k < stat.land.length; k++) {
    const i = stat.land[k];
    v += vegetation[i];
    q += soil[i];
    if (vegetation[i] > 118) trees++;
  }
  let hunters = 0;
  for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.genome[s * GENES + Gene.Diet] > 153) hunters++;
  const n = Math.max(1, stat.land.length);
  w.land.push({ tick: world.tick, plants: Math.round(v / n), soil: Math.round(q / n), forest: +(trees / n).toFixed(4), hunters, alive: L.alive });
  w.land = w.land.slice(-60);
  const now = w.land.at(-1)!;
  const then = w.land.at(-6);
  if (!then) return;
  const by = now.forest - then.forest;
  if (Math.abs(by) > 0.07) {
    const lost = by < 0;
    tell(world, lost ? 'felled' : 'grown', { type: 'habitat', significance: 4, title: lost ? `The forests are shrinking: from ${pct(then.forest, 1)} of the land to ${pct(now.forest, 1)} in ${SAMPLE_DAYS * 5} days` : `The forests are spreading: from ${pct(then.forest, 1)} of the land to ${pct(now.forest, 1)} in ${SAMPLE_DAYS * 5} days`, detail: { causes: [`Animals went from ${num(then.alive)} to ${num(now.alive)}`, ...weather(world, then.tick), ...(world.drought.active ? ['There is a drought'] : [])] } });
  }
  if (then.hunters >= 60 && now.hunters < then.hunters * 0.4) tell(world, 'hunters', { type: 'food_web', significance: 5, title: `The hunters are collapsing: ${num(then.hunters)} are now ${num(now.hunters)}`, detail: { causes: [`Other animals went from ${num(then.alive - then.hunters)} to ${num(now.alive - now.hunters)} meanwhile`, 'With fewer hunters, what they ate can multiply'] } });
  if (then.hunters < 60 && now.hunters >= 150) tell(world, 'hunters+', { type: 'food_web', significance: 5, title: `Hunters have taken hold: ${num(now.hunters)} now live by the kill`, detail: { causes: [`There were ${num(then.hunters)} ${SAMPLE_DAYS * 5} days ago`, `They have ${num(now.alive - now.hunters)} other animals to live on`] } });
}

/** Look over every kind's readings for a crash, an explosion, an invasion or a move. */
function look(world: World): void {
  const w = world.watch;
  for (const [sp, list] of w.readings) {
    const now = list[list.length - 1];
    if (list.length < 3) continue;
    const past = list.slice(-6, -1);
    const high = past.reduce((a, b) => (b.pop > a.pop ? b : a));
    const low = past.reduce((a, b) => (b.pop < a.pop ? b : a));
    const name = nameOf(world, sp);
    const at = { refKind: 'species' as const, refId: sp, x: now.x, y: now.y };
    // Animals are sometimes counted afresh with a near-identical kind. That is bookkeeping, not news: only what births and deaths account for is told.
    const since = (from: Reading) => list.slice(list.indexOf(from) + 1);
    const died = since(high).reduce((a, r) => a + r.deaths.reduce((x, y) => x + y, 0) - r.births, 0);
    const grew = since(low).reduce((a, r) => a + r.births - r.deaths.reduce((x, y) => x + y, 0), 0);
    if (high.pop >= 400 && now.pop < high.pop * 0.5 && died > (high.pop - now.pop) * 0.5) {
      tell(world, `crash${sp}`, { type: 'collapse', significance: high.pop >= 2500 ? 5 : 4, title: `The ${name} collapse from ${num(high.pop)} to ${num(now.pop)} in ${num((now.tick - high.tick) / TICKS_PER_DAY)} days`, detail: { species: sp, from: high.pop, to: now.pop, causes: whyFewer(world, sp, list, high) }, ...at });
    } else if (now.pop >= 700 && now.pop > low.pop * 2.2 && grew > (now.pop - low.pop) * 0.5) {
      const sea = world.species.find((q) => q.id === sp)?.origin === 'sea';
      tell(world, `boom${sp}`, { type: sea ? 'invasion' : 'explosion', significance: now.pop >= 4000 || sea ? 5 : 4, title: sea ? `Invaders from the sea overrun the island: the ${name} number ${num(now.pop)}` : `The ${name} explode from ${num(low.pop)} to ${num(now.pop)} in ${num((now.tick - low.tick) / TICKS_PER_DAY)} days`, detail: { species: sp, from: low.pop, to: now.pop, causes: whyMore(world, sp, list, low) }, ...at });
    }
    const then = list[Math.max(0, list.length - 4)];
    const far = Math.hypot(now.x - then.x, now.y - then.y);
    if (now.pop >= 200 && then.pop >= 200 && far > FLOW_CELLS * 1.1) {
      const c: string[] = [`Plants where they stood were at ${then.plants} of 255; where they are now, ${now.plants}`];
      if (now.pop > then.pop * 1.3) c.push(`Their numbers had grown from ${num(then.pop)} to ${num(now.pop)}`);
      const died = now.pop < then.pop * 0.7;
      if (died) c.push('Part of the shift is that those left behind died');
      c.push(`${pct(now.moved * now.pop, now.pop)} of them crossed into new country in the last ${SAMPLE_DAYS} days`, ...weather(world, then.tick));
      tell(world, `move${sp}`, { type: 'migration', significance: now.pop > 1500 ? 4 : 3, title: `The ${name} have moved: from the ${place(world, then)} to the ${place(world, now)}`, detail: { species: sp, cells: Math.round(far), causes: c }, ...at });
    }
  }
}

const place = (world: World, r: { x: number; y: number }) => regionName(world, Math.min(world.size - 1, Math.max(0, r.x)), Math.min(world.size - 1, Math.max(0, r.y)));
const nameOf = (world: World, sp: number) => world.species.find((q) => q.id === sp)?.name ?? 'animals';

/** Upheavals that have touched the world since a moment, as causes. */
function weather(world: World, since: number): string[] {
  return world.spells.filter((s) => s.startTick >= since - TICKS_PER_DAY * 20 && s.power > 0.4 && s.kind !== 'exodus' && s.kind !== 'bloom').filter((s, k, all) => all.findIndex((o) => o.kind === s.kind) === k).slice(0, 2).map((s) => `A ${s.kind === 'redtide' ? 'red tide' : s.kind === 'swarm' ? 'locust swarm' : s.kind === 'winter' ? 'impact winter' : s.kind} is under way${s.killed ? ` (${num(s.killed)} dead of it)` : ''}`);
}

function whyFewer(world: World, sp: number, list: Reading[], from: Reading): string[] {
  const span = list.slice(list.indexOf(from) + 1);
  const deaths = DEATH_NAMES.map((_, k) => span.reduce((a, r) => a + r.deaths[k], 0));
  const all = deaths.reduce((a, b) => a + b, 0);
  const born = span.reduce((a, r) => a + r.births, 0);
  const now = list[list.length - 1];
  const out: string[] = [];
  const order = deaths.map((n, k) => ({ n, k })).sort((a, b) => b.n - a.n);
  if (all) out.push(`${pct(order[0].n, all)} of ${num(all)} deaths were from ${DEATH_NAMES[order[0].k]}${order[1].n > all * 0.2 ? `, ${pct(order[1].n, all)} from ${DEATH_NAMES[order[1].k]}` : ''}`);
  out.push(`Only ${num(born)} ${born === 1 ? 'was' : 'were'} born meanwhile`);
  if (order.slice(0, 2).some((o) => DEATH_NAMES[o.k] === 'predation')) {
    const eaters = [...world.watch.web, ...world.watch.lastWeb].filter((e) => e[1] === sp).sort((a, b) => b[2] - a[2]);
    if (eaters.length) out.push(`The ${nameOf(world, eaters[0][0])} hunted them most`);
  }
  if (now.plants < from.plants * 0.85) out.push(`Plants where they live fell from ${from.plants} to ${now.plants} of 255`);
  if (now.energy < from.energy - 0.08) out.push(`Their average reserves fell from ${pct(from.energy, 1)} to ${pct(now.energy, 1)}`);
  const heir = world.species.filter((q) => q.parent === sp && q.originTick >= from.tick);
  if (heir.length) out.push(`Some of them are now counted as a new kind, the ${heir[0].name}`);
  return [...out, ...weather(world, from.tick)];
}

function whyMore(world: World, sp: number, list: Reading[], from: Reading): string[] {
  const span = list.slice(list.indexOf(from) + 1);
  const born = span.reduce((a, r) => a + r.births, 0);
  const died = span.reduce((a, r) => a + r.deaths.reduce((x, y) => x + y, 0), 0);
  const now = list[list.length - 1];
  const out = [`${num(born)} were born and ${num(died)} died`];
  if (now.plants > from.plants * 1.15) out.push(`Plants where they live rose from ${from.plants} to ${now.plants} of 255`);
  if (now.energy > from.energy + 0.05) out.push(`Their average reserves rose from ${pct(from.energy, 1)} to ${pct(now.energy, 1)}`);
  const eaters = world.watch.lastWeb.filter((e) => e[1] === sp).sort((a, b) => b[2] - a[2])[0];
  const hr = eaters && world.watch.readings.find((r) => r[0] === eaters[0])?.[1];
  if (hr && hr.length > 2 && hr[hr.length - 1].pop < hr[0].pop * 0.7) out.push(`The ${nameOf(world, eaters[0])}, who hunted them most, fell from ${num(hr[0].pop)} to ${num(hr[hr.length - 1].pop)}`);
  for (const c of world.watch.crafts) {
    const held = c.by.find((b) => b[0] === sp)?.[1] ?? 0;
    if (held > now.pop * 0.3) out.push(`${pct(held, now.pop)} of them know ${TECHNIQUES[c.tech].name}`);
  }
  if (now.moved > 0.35) out.push(`They are spreading: ${pct(now.moved, 1)} crossed into new country in ${SAMPLE_DAYS} days`);
  return out;
}

function tell(world: World, key: string, e: Omit<WorldEvent, 'tick'>, quiet = 60): void {
  const w = world.watch;
  if (w.told.some((t) => t[0] === key && world.tick - t[1] < TICKS_PER_DAY * quiet)) return;
  w.told = w.told.filter((t) => t[0] !== key);
  w.told.push([key, world.tick]);
  world.events.push({ ...e, tick: world.tick });
}
