/**
 * The GitHub-only runner. The world lives as plain files in a state directory
 * (the `world-data` branch, checked out by the workflow); no database, API or
 * outside service is involved.
 *
 *   tsx apps/runner/src/github.ts --state state [--site apps/web/dist/data]
 *                                 [--seed N] [--size 512] [--ticks N] [--import-d1]
 *   tsx apps/runner/src/github.ts --state state --site apps/web/dist/data --publish-only
 *
 * One run: load the checkpoint → simulate up to "now" (the world clock is tied
 * to real time, so missed days are made up) → save → draw today's picture →
 * optionally write the static data the web viewer reads.
 *
 * --import-d1 (one-off, only when the state directory is empty) copies the world
 * that the older Cloudflare runner kept, so its history carries over.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, getRandomValues, randomInt } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import {
  DEATH_NAMES,
  ReplayRecorder,
  TICKS_PER_DAY,
  TICKS_PER_REAL_HOUR,
  TICKS_PER_YEAR,
  captureDay,
  computeStats,
  createWorld,
  decodeSnapshot,
  gather,
  drainCensus,
  drainEvents,
  encodeBlock,
  encodeDetail,
  encodeLedger,
  encodeRecording,
  encodeView,
  blockCount,
  ReplayReader,
  encodeSnapshot,
  expandWorld,
  seaDue,
  stir,
  widenMap,
  formatWorldDate,
  step,
  type World,
  type WorldEvent,
  seedLife,
  newCensus,
  type Census,
  type DayRecord,
} from '@genesis/engine';
import { renderPng } from './render.ts';
import { WorldStore } from './store.ts';
import { HistoryStore, addCensus, recordsFromRuns } from './history.ts';
import { readBig, removeBig, sendBig, writeAtomic, writeBig } from './files.ts';
import { writeExtras } from './site-extras.ts';
import type { SqlExecutor } from './sql.ts';

const HOUR = 3_600_000;
/** How fast the world runs: ten world years (1,000 days) per real day, unless GENESIS_YEARS_PER_DAY says otherwise. A change takes over from the last tick lived. */
export const WORLD_YEARS_PER_REAL_DAY = Math.min(200, Math.max(0.1, Number(process.env.GENESIS_YEARS_PER_DAY) || 10));
export const PACE = (WORLD_YEARS_PER_REAL_DAY * TICKS_PER_YEAR) / 24; // 6 000 ticks per real hour
/**
 * Events in the chronicle file before the oldest routine ones make way. Notable events are never
 * dropped, and every day's own events stay in the history for good.
 */
export const ROUTINE_EVENTS = 6000;
/** Largest statistics file, in bytes: GitHub refuses files over 100 MB. The history keeps every day beyond it. */
const STATS_BYTES = 40e6;
/** Daily pictures kept for every day this recent; older ones are thinned to one a week. */
export const KEEP_ALL_DAYS = 120;
/**
 * The island generation the engine builds. When the state directory holds an older
 * one, its checkpoint is archived first; the chronicle and timeline always carry on.
 *   1 — the first 512-cell island. It cannot be continued (the terrain and the creatures'
 *       make-up changed), so a new island is born in its place.
 *   2 — the larger 768-cell island: volcano, new biomes, mutation, speciation, hybrids and learning.
 *   3 — the same island, still alive, on a 1024-cell map where land goes on rising from the sea.
 *       An era 2 world is carried over with every creature and its clock; nothing restarts.
 */
export const CURRENT_ERA = 3;
/** The oldest era whose world can be carried over instead of being replaced. */
const CONTINUES_FROM = 2;
export const WORLD_SIZE = 1024;
/** Share of the map's side the founding island takes; the sea around it is room to grow. */
const FOUNDING_SHARE = 0.75;

/** A brand-new growing island on a map of `size` cells. */
function foundIsland(seed: number, size: number): World {
  const world = expandWorld(createWorld(seed, Math.round(size * FOUNDING_SHARE)), size);
  for (const e of world.events) if (e.type === 'genesis') e.detail.size = size;
  seedLife(world); // creatures are on the island from the first picture, not only after the next run
  return world;
}

/**
 * Ties the world clock to real time: at `at` the world stood at `tick`, and it has run at
 * `rate` ticks per real hour since. A change of pace starts a new clock from the last tick
 * lived, so no time is skipped and everything already dated keeps its date.
 */
export interface Clock {
  tick: number;
  at: number;
  rate: number;
}
/** Worlds saved before the pace could change have run at the original one since genesis. */
const clockOf = (m: Meta): Clock => m.clock ?? { tick: 0, at: m.genesisAt, rate: TICKS_PER_REAL_HOUR };
const realTimeOf = (m: Meta, tick: number): number => {
  const c = clockOf(m);
  return Math.round(c.at + ((tick - c.tick) / c.rate) * HOUR);
};

export interface Meta {
  seed: number;
  size: number;
  genesisAt: number;
  /** Absent = the original pace since genesis. */
  clock?: Clock;
  version: number;
  simTick: number;
  lastRunAt: number;
  nextEventId: number;
  /** The recording of the latest run, if there is one. */
  replay?: { startTick: number; endTick: number; frames: number } | null;
  /** Island generation (absent = 1). */
  era?: number;
  /** When the current island was born, if it is not the first. */
  eraStartedAt?: number;
}
export interface EventRow {
  id: number;
  simTick: number;
  realTime: number;
  type: string;
  significance: number;
  title: string;
  detail: Record<string, unknown>;
  x: number | null;
  y: number | null;
  refKind: string | null;
  refId: number | null;
}
export interface StatRow {
  version: number;
  simTick: number;
  realTime: number;
  data: unknown;
}
export interface RunRow {
  startedAt: number;
  finishedAt: number;
  status: string;
  trigger: string;
  version: number;
  ticks: number;
  simMs: number;
  missedRuns: number;
  note: string | null;
}
export interface DayRow {
  /** Real calendar day (UTC) of the run. */
  date: string;
  version: number;
  simTick: number;
  worldDate: string;
  population: number;
  species: number;
  vegCover: number;
  meanTemp: number;
  drought: boolean;
  fires: number;
  storms: number;
  births: number;
  deaths: number;
  /** Genes changed by copying errors, and hybrid young, since the previous run (absent before era 2). */
  mutations?: number;
  hybrids?: number;
  /** Which island this was: era 2 is the larger island with a volcano. */
  era?: number;
  image: string | null;
  highlights: { title: string; significance: number; type: string }[];
}

// ------------------------------------------------------------- file store ---
const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : fallback);

export class FileStore {
  constructor(readonly dir: string) {
    mkdirSync(join(dir, 'days'), { recursive: true });
  }
  p(name: string): string {
    return join(this.dir, name);
  }
  meta(): Meta | null {
    return readJson<Meta | null>(this.p('meta.json'), null);
  }
  /** Load the newest usable checkpoint; fall back to the previous one if it is damaged (or, if a move to a new era was cut short, to the archived one). */
  loadWorld(meta: Meta): { world: World; recovered: boolean } {
    const errors: string[] = [];
    for (const [file, recovered] of [['world.gns.gz', false], ['previous.gns.gz', true], [`archive/era${meta.era ?? 1}-world.gns.gz`, true]] as const) {
      if (!existsSync(this.p(file))) continue;
      try {
        const world = decodeSnapshot(new Uint8Array(gunzipSync(readBig(this.p(file)))));
        if (world.seed !== meta.seed || world.size !== meta.size) throw new Error('checkpoint belongs to another world');
        return { world, recovered };
      } catch (e) {
        errors.push(`${file}: ${(e as Error).message}`);
      }
    }
    throw new Error(`No usable checkpoint. ${errors.join(' | ')}`);
  }
  saveWorld(world: World, keepPrevious: boolean): Buffer {
    const gz = gzipSync(encodeSnapshot(world), { level: 9 });
    if (keepPrevious && existsSync(this.p('world.gns.gz'))) sendBig(this.p('world.gns.gz'), this.p('previous.gns.gz'), copyFileSync);
    writeBig(this.p('world.gns.gz'), gz);
    return gz;
  }
  events(): EventRow[] {
    return readJson<EventRow[]>(this.p('events.json'), []);
  }
  stats(): StatRow[] {
    return readJson<StatRow[]>(this.p('stats.json'), []);
  }
  runs(): RunRow[] {
    return readJson<RunRow[]>(this.p('runs.json'), []);
  }
  days(): DayRow[] {
    return readJson<DayRow[]>(this.p('days.json'), []);
  }
  write(name: string, value: unknown): void {
    writeAtomic(this.p(name), JSON.stringify(value));
  }
}

/** Keep the chronicle bounded: drop the oldest routine events first, never the significant ones unless unavoidable. */
export function capEvents(events: EventRow[], max = ROUTINE_EVENTS): EventRow[] {
  if (events.length <= max) return events;
  let excess = events.length - max;
  const drop = new Set<number>();
  for (let sig = 1; sig <= 3 && excess > 0; sig++) {
    for (const e of events) {
      if (excess === 0) break;
      if (e.significance === sig && !drop.has(e.id)) {
        drop.add(e.id);
        excess--;
      }
    }
  }
  return events.filter((e) => !drop.has(e.id));
}

/** Thin old daily pictures to one a week; return the file names to delete. */
export function thinDays(days: DayRow[], keepAll = KEEP_ALL_DAYS): string[] {
  const removed: string[] = [];
  const cutoff = days.length - keepAll;
  for (let k = 0; k < cutoff; k++) {
    const d = days[k];
    if (d.image && k % 7 !== 0) {
      removed.push(d.image);
      d.image = null;
    }
  }
  return removed;
}

function statsWithCensus(world: World, census: Census): { stats: ReturnType<typeof computeStats>; births: number; deaths: number; mutations: number; hybrids: number; data: unknown } {
  const births: Record<string, number> = {};
  const deaths: Record<string, Record<string, number>> = {};
  let nb = 0;
  let nd = 0;
  for (const [sp, n] of census.births) {
    births[sp] = n;
    nb += n;
  }
  for (const [sp, causes] of census.deaths) {
    const d: Record<string, number> = {};
    causes.forEach((n, k) => {
      if (n) d[DEATH_NAMES[k]] = n;
      nd += n;
    });
    deaths[sp] = d;
  }
  const stats = computeStats(world);
  return {
    stats,
    births: nb,
    deaths: nd,
    mutations: census.mutations,
    hybrids: census.hybrids,
    data: { ...stats, census: { births, deaths, kills: census.kills, mutations: census.mutations, hybrids: census.hybrids } },
  };
}

/** Keep each run's figures for the kinds alive or lost in it (every kind that ever lived is in the checkpoint), and as many runs as one file can hold. */
export function fitStats(rows: StatRow[], max = STATS_BYTES): StatRow[] {
  const out: StatRow[] = [];
  let bytes = 0;
  for (let k = rows.length - 1; k >= 0; k--) {
    const data = rows[k].data as { species?: { id: number; population: number }[]; census?: { deaths: Record<string, unknown> } };
    const row = data.species ? { ...rows[k], data: { ...data, species: data.species.filter((s) => s.population > 0 || String(s.id) in (data.census?.deaths ?? {})) } } : rows[k];
    bytes += JSON.stringify(row).length;
    if (bytes > max) break;
    out.push(row as StatRow);
  }
  return out.reverse();
}

function toRows(events: WorldEvent[], meta: Meta): EventRow[] {
  return events.map((e) => ({
    id: meta.nextEventId++,
    simTick: e.tick,
    realTime: realTimeOf(meta, e.tick),
    type: e.type,
    significance: e.significance,
    title: e.title,
    detail: e.detail ?? {},
    x: e.x ?? null,
    y: e.y ?? null,
    refKind: e.refKind ?? null,
    refId: e.refId ?? null,
  }));
}

// -------------------------------------------------------------------- run ---
export interface DailyOptions {
  state: string;
  now?: number;
  seed?: number;
  size?: number;
  /** Simulate exactly this many ticks regardless of the clock. */
  forceTicks?: number;
  /** Most ticks in one run (default: three real days, so a missed day or two is made up at once). */
  maxTicks?: number;
  /** Ticks per real hour (default: `PACE`). */
  pace?: number;
  /** False keeps the world's future fixed by its seed, for tests. Normally every run stirs in fresh random numbers. */
  chance?: boolean;
  /** Stop simulating after this much wall time and save what was done. */
  wallBudgetMs?: number;
  trigger?: string;
  log?: (m: string) => void;
}
export interface DailyResult {
  status: 'genesis' | 'committed' | 'skipped';
  version: number;
  simTick: number;
  ticks: number;
  simMs: number;
  population: number;
  missedRuns: number;
}

/**
 * Carry a living world into the current era: keep an archive copy of it as it was, move it onto
 * the larger map and let its island grow. Clock, creatures, chronicle and history all run on.
 */
function continueEra(store: FileStore, world: World, meta: Meta, now: number, size?: number): Meta {
  const from = meta.era ?? 1;
  const before = { size: world.size, land: world.stat.land.length };
  mkdirSync(store.p('archive'), { recursive: true });
  for (const f of ['world.gns.gz', 'previous.gns.gz']) {
    // Never replace an archive: after an interrupted move these files may already hold the new era's world.
    if (existsSync(store.p(f)) && !existsSync(store.p(`archive/era${from}-${f}`))) sendBig(store.p(f), store.p(`archive/era${from}-${f}`), copyFileSync);
  }
  expandWorld(world, size ?? Math.round(world.size / FOUNDING_SHARE));
  const { ox, oy } = world.geo!.base;
  world.events.push({
    tick: world.tick,
    type: 'new_era',
    significance: 5,
    title: `Era ${CURRENT_ERA}: the sea floor stirs, and the island begins to grow`,
    detail: { era: CURRENT_ERA, previousEra: from, previousVersion: meta.version, continues: true, size: world.size, previousSize: before.size, land: world.stat.land.length, previousLand: before.land, offsetX: ox, offsetY: oy },
  });
  // The checkpoint to fall back on must fit the new map too.
  writeBig(store.p('previous.gns.gz'), gzipSync(encodeSnapshot(world), { level: 9 }));
  return { ...meta, size: world.size, era: CURRENT_ERA, eraStartedAt: now };
}

export function runDaily(opts: DailyOptions): DailyResult {
  const now = opts.now ?? Date.now();
  const log = opts.log ?? (() => {});
  const pace = opts.pace ?? PACE;
  const store = new FileStore(opts.state);
  let meta = store.meta();
  const date = new Date(now).toISOString().slice(0, 10);
  const runs = store.runs();

  let world: World;
  let ticks = 0;
  let simMs = 0;
  let status: DailyResult['status'];
  let missedRuns = 0;
  let recorder: ReplayRecorder | null = null;
  const newEvents: EventRow[] = [];

  // ---- The permanent day-by-day history ----
  const history = new HistoryStore(store.p('history'));
  if (meta && !history.exists()) {
    // First run with daily tracking: keep what the earlier per-run snapshots can tell.
    for (const [era, records] of recordsFromRuns(store.stats() as never, store.events(), meta.era ?? 1)) {
      // The first island was 512 cells across; the current one says so itself.
      history.append(era, records, now, era === (meta.era ?? 1) ? meta.size : era === 1 ? 512 : undefined);
    }
    log('Built the day-by-day history from the earlier run snapshots.');
  }
  /** Births and deaths of the whole run (for the run's own statistics) and of the day in progress. */
  const runCensus = newCensus();
  let dayCensus = newCensus();
  let dayEvents: { type: string; title: string; significance: number }[] = [];
  const dayRecords: DayRecord[] = [];
  let firstDayPartial = false;
  /** Set when this run carried the world to a new era: when the era before it began. */
  let movedSince: number | null = null;
  /** Cells of sea added on every side of the map in this run. */
  let widenedBy = 0;

  if (meta && (meta.era ?? 1) < CONTINUES_FROM) {
    // ---- An era that cannot be continued: archive the old island and raise a new one, keeping the history ----
    const from = meta.era ?? 1;
    mkdirSync(store.p('archive'), { recursive: true });
    for (const f of ['world.gns.gz', 'previous.gns.gz']) {
      if (existsSync(store.p(f))) sendBig(store.p(f), store.p(`archive/era${from}-${f}`), renameSync);
    }
    removeBig(store.p('replay.bin.gz'));
    world = foundIsland(meta.seed, opts.size ?? WORLD_SIZE);
    world.events.unshift({
      tick: 0,
      type: 'new_era',
      significance: 5,
      title: `Era ${CURRENT_ERA}: a larger, growing island rises from the sea, crowned by ${world.volcano.name}`,
      detail: { era: CURRENT_ERA, previousEra: from, previousVersion: meta.version, size: world.size },
    });
    meta = { ...meta, size: world.size, genesisAt: now, clock: { tick: 0, at: now, rate: pace }, simTick: 0, lastRunAt: now, era: CURRENT_ERA, eraStartedAt: now, replay: null };
    status = 'genesis';
    log(`New era ${CURRENT_ERA}: archived the era ${from} island and created a ${world.size}×${world.size} world.`);
  } else if (!meta) {
    const seed = opts.seed ?? randomInt(1, 2 ** 31 - 1);
    world = foundIsland(seed, opts.size ?? WORLD_SIZE);
    meta = { seed, size: world.size, genesisAt: now, clock: { tick: 0, at: now, rate: pace }, version: 0, simTick: 0, lastRunAt: now, nextEventId: 1, era: CURRENT_ERA };
    status = 'genesis';
    log(`Genesis: created a ${world.size}×${world.size} world.`);
  } else {
    const loaded = store.loadWorld(meta);
    world = loaded.world;
    if (loaded.recovered) {
      log('The newest checkpoint was unusable; restored the previous one.');
      world.events.push({ tick: world.tick, type: 'recovery', significance: 3, title: 'The world was restored from an earlier checkpoint', detail: {} });
    }
    const gap = now - meta.lastRunAt;
    missedRuns = Math.max(0, Math.round(gap / (24 * HOUR)) - 1);
    if (clockOf(meta).rate !== pace) {
      // A new pace takes over from the last tick lived.
      log(`The world now runs at ${pace} ticks per real hour (it was ${clockOf(meta).rate}).`);
      meta = { ...meta, clock: { tick: world.tick, at: Math.min(now, realTimeOf(meta, world.tick)), rate: pace } };
    }
    const clock = clockOf(meta);
    const target = clock.tick + Math.floor(((now - clock.at) / HOUR) * pace);
    const due = opts.forceTicks ?? Math.min(opts.maxTicks ?? pace * 72, target - world.tick);
    // A world saved before its creatures were placed (an era begun by an older runner) gets them now.
    const unseeded = !world.lifeSeeded;
    if (unseeded) seedLife(world);
    /** The era the unfinished day was saved under. */
    const era = meta.era ?? 1;
    if (due < 60 && !loaded.recovered && !unseeded && era === CURRENT_ERA) {
      log(`World is up to date (${Math.max(0, due)} ticks due); skipping.`);
      return { status: 'skipped', version: meta.version, simTick: world.tick, ticks: 0, simMs: 0, population: world.life.alive, missedRuns };
    }
    const budget = opts.wallBudgetMs ?? 5 * HOUR;
    recorder = new ReplayRecorder();
    const carried = history.takePending(era, world.tick);
    if (carried) {
      dayCensus = carried.census;
      dayEvents = carried.events;
    } else firstDayPartial = world.tick % TICKS_PER_DAY !== 0;
    if (era < CURRENT_ERA) {
      // The same run then simulates whatever is due, so no day is missed or counted twice.
      movedSince = meta.eraStartedAt ?? 0;
      meta = continueEra(store, world, meta, now, opts.size);
      if (world.tick % TICKS_PER_DAY === 0) {
        // Right on midnight: the news belongs to the day about to begin.
        const e = world.events[world.events.length - 1];
        dayEvents.push({ type: e.type, title: e.title, significance: e.significance });
      }
      log(`New era ${CURRENT_ERA}: archived a copy of the era ${era} island and carried it over to a ${world.size}×${world.size} map at tick ${world.tick}.`);
    }
    // The island never runs out of sea to grow into. Between runs only, so that one recording never spans two maps.
    const margin = due > 0 ? seaDue(world) : 0;
    if (margin > 0) {
      const from = world.size;
      widenMap(world, margin);
      meta.size = world.size;
      widenedBy = margin;
      // The checkpoint to fall back on must fit the new map too.
      writeBig(store.p('previous.gns.gz'), gzipSync(encodeSnapshot(world), { level: 9 }));
      log(`The sea around the island widened: the map is now ${world.size} cells across (it was ${from}).`);
    }
    if (opts.chance !== false) {
      stir(world, getRandomValues(new Uint32Array(8)));
      gather(world); // changes who looks about first, so only where chance is let in anyway
    }
    const t0 = performance.now();
    while (ticks < due) {
      // Stop exactly at each day's end so the day can be recorded as it closes.
      const slice = Math.min(120, due - ticks, TICKS_PER_DAY - (world.tick % TICKS_PER_DAY));
      step(world, slice, recorder.capture);
      ticks += slice;
      if (world.tick % TICKS_PER_DAY === 0) {
        const c = drainCensus(world);
        addCensus(runCensus, c);
        addCensus(dayCensus, c);
        const since = world.tick - TICKS_PER_DAY;
        const record = captureDay(world, dayCensus, [...dayEvents, ...world.events.filter((e) => e.tick > since)], realTimeOf(meta, world.tick));
        if (opts.chance !== false) stir(world, getRandomValues(new Uint32Array(8))); // every island day is decided afresh
        // Animals wander apart from those beside them in memory; gather them again now and then, but not while the last hours are being recorded.
        if (opts.chance !== false && world.tick % (10 * TICKS_PER_DAY) === 0 && due - ticks > 3 * TICKS_PER_DAY) gather(world);
        if (firstDayPartial && dayRecords.length === 0) record.partial = true;
        dayRecords.push(record);
        dayCensus = newCensus();
        dayEvents = [];
      }
      if (performance.now() - t0 > budget) {
        log(`Wall-time budget reached after ${ticks} of ${due} ticks; the rest will be made up next run.`);
        break;
      }
    }
    simMs = Math.round(performance.now() - t0);
    status = 'committed';
  }

  // ---- Persist ------------------------------------------------------------
  meta.version++;
  {
    // Whatever happened since the last day closed belongs to the day still in progress.
    const c = drainCensus(world);
    addCensus(runCensus, c);
    addCensus(dayCensus, c);
    const dayStart = world.tick - (world.tick % TICKS_PER_DAY);
    dayEvents.push(...world.events.filter((e) => e.tick > dayStart).map((e) => ({ type: e.type, title: e.title, significance: e.significance })));
  }
  newEvents.push(...toRows(drainEvents(world), meta));
  const { stats, births, deaths, mutations, hybrids, data } = statsWithCensus(world, runCensus);
  // Just carried over: the world as it stood before this run's ticks is already kept as the previous checkpoint.
  const gz = store.saveWorld(world, status !== 'genesis' && movedSince === null && widenedBy === 0);
  if (recorder && recorder.length > 0) {
    writeBig(store.p('replay.bin.gz'), gzipSync(recorder.encode(), { level: 9 }));
    meta.replay = { startTick: world.tick - (recorder.length - 1) * recorder.interval, endTick: world.tick, frames: recorder.length };
  } else {
    removeBig(store.p('replay.bin.gz'));
    meta.replay = null;
  }

  let chronicle = store.events();
  if (movedSince !== null) {
    // Places in this island's chronicle move with it, so the journal still points at the right spot.
    const { ox, oy } = world.geo!.base;
    chronicle = chronicle.map((e) => (e.x !== null && e.y !== null && e.realTime >= movedSince! ? { ...e, x: e.x + ox, y: e.y + oy } : e));
  }
  if (widenedBy) {
    // The island's own places, from its beginning, move with it here as well.
    const begins = chronicle.map((e) => e.type === 'genesis' || (e.type === 'new_era' && !e.detail.continues)).lastIndexOf(true);
    chronicle = chronicle.map((e, k) => (k >= begins && e.x !== null && e.y !== null ? { ...e, x: e.x + widenedBy, y: e.y + widenedBy } : e));
  }
  store.write('events.json', capEvents([...chronicle, ...newEvents]));
  store.write('stats.json', fitStats([...store.stats(), { version: meta.version, simTick: world.tick, realTime: now, data }]));

  // ---- Today's picture and summary ----------------------------------------
  const image = `days/${date}.png`;
  writeAtomic(store.p(image), renderPng(world, 1));
  const days = store.days().filter((d) => d.date !== date);
  const highlights = [...newEvents]
    .sort((a, b) => b.significance - a.significance || b.simTick - a.simTick)
    .slice(0, 6)
    .map((e) => ({ title: e.title, significance: e.significance, type: e.type }));
  // Two runs on the same day: keep the earlier run's highlights too.
  const sameDay = store.days().find((d) => d.date === date);
  days.push({
    date,
    version: meta.version,
    simTick: world.tick,
    worldDate: formatWorldDate(world.tick),
    population: stats.population,
    species: stats.species.filter((s) => !s.extinct).length,
    vegCover: stats.vegCover,
    meanTemp: stats.meanTemp,
    drought: stats.drought,
    fires: stats.activeFires,
    storms: stats.activeStorms,
    births: births + (sameDay?.births ?? 0),
    deaths: deaths + (sameDay?.deaths ?? 0),
    mutations: mutations + (sameDay?.mutations ?? 0),
    hybrids: hybrids + (sameDay?.hybrids ?? 0),
    era: meta.era ?? 1,
    image,
    highlights: [...highlights, ...(sameDay?.highlights ?? [])].sort((a, b) => b.significance - a.significance).slice(0, 6),
  });
  for (const f of thinDays(days)) rmSync(store.p(f), { force: true });
  store.write('days.json', days);

  const added = history.append(meta.era ?? 1, dayRecords, now, meta.size);
  history.savePending(meta.era ?? 1, world.tick, dayCensus, dayEvents);

  meta.simTick = world.tick;
  meta.lastRunAt = now;
  runs.push({ startedAt: now, finishedAt: Date.now(), status, trigger: opts.trigger ?? 'manual', version: meta.version, ticks, simMs, missedRuns, note: null });
  store.write('runs.json', runs.slice(-60));
  // meta.json last: it is what marks the run as complete.
  store.write('meta.json', meta);
  log(`Saved version ${meta.version}: ${ticks} ticks in ${simMs} ms, ${newEvents.length} event(s), ${added} day record(s), ${gz.byteLength} bytes.`);
  return { status, version: meta.version, simTick: world.tick, ticks, simMs, population: world.life.alive, missedRuns };
}

// ------------------------------------------------------------ static site ---
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Write everything the static viewer reads into `site` (e.g. apps/web/dist/data). */
export function writeSite(stateDir: string, site: string): void {
  const store = new FileStore(stateDir);
  const meta = store.meta();
  if (!meta) throw new Error('There is no world to publish yet.');
  mkdirSync(join(site, 'days'), { recursive: true });
  // Visitors never get the whole world at once: a small file draws the island, and the rest is fetched when somebody asks for it (see view.ts).
  const full = decodeSnapshot(new Uint8Array(gunzipSync(readBig(store.p('world.gns.gz')))));
  const put = (name: string, bytes: Uint8Array) => {
    const gz = gzipSync(bytes, { level: 9 });
    writeFileSync(join(site, name), gz);
    return { gzBytes: gz.byteLength, sha256: sha256(gz) };
  };
  const view = put('view.bin.gz', encodeView(full));
  const detail = put('detail.bin.gz', encodeDetail(full));
  const ledger = put('ledger.bin.gz', encodeLedger(full));
  rmSync(join(site, 'life'), { recursive: true, force: true });
  mkdirSync(join(site, 'life'), { recursive: true });
  const blocks = blockCount(full.life.count);
  for (let k = 0; k < blocks; k++) put(`life/${k}.bin.gz`, encodeBlock(full, k));
  let replay = null;
  if (meta.replay && existsSync(store.p('replay.bin.gz'))) {
    // One made by an older runner is put in the form that can be played as it arrives.
    const old = new Uint8Array(gunzipSync(readBig(store.p('replay.bin.gz'))));
    const reader = new ReplayReader();
    reader.push(old);
    reader.end();
    replay = { ...meta.replay, ...put('replay.bin.gz', encodeRecording(reader.recording!)), chunkCount: 1, firstChunk: 0 };
  }
  const head = {
    version: meta.version,
    simTick: meta.simTick,
    createdAt: meta.lastRunAt,
    chunkCount: 1,
    gzBytes: view.gzBytes,
    sha256: view.sha256,
    seed: meta.seed,
    size: meta.size,
    genesisAt: meta.genesisAt,
    lastRunAt: meta.lastRunAt,
    replay,
    /** Files fetched on demand; each animal page is named by its number alone, and the version keeps old copies from being used. */
    pieces: { detail, ledger, blocks },
  };
  writeFileSync(join(site, 'head.json'), JSON.stringify(head));
  writeFileSync(join(site, 'events.json'), JSON.stringify(store.events().reverse()));
  writeFileSync(join(site, 'stats.json'), JSON.stringify(fitStats(store.stats().slice(-400), 8e6)));
  writeFileSync(join(site, 'runs.json'), JSON.stringify(store.runs().reverse()));
  writeFileSync(join(site, 'days.json'), JSON.stringify(store.days()));
  for (const f of readdirSync(join(stateDir, 'days'))) if (f.endsWith('.png')) copyFileSync(join(stateDir, 'days', f), join(site, 'days', f));
  writeExtras(stateDir, site);
  // The results of the emergence experiments (apps/lab), as last run.
  const proof = fileURLToPath(new URL('../../lab/results/validation.json', import.meta.url));
  if (existsSync(proof)) copyFileSync(proof, join(site, 'validation.json'));
  // The day-by-day history, as it is kept.
  if (existsSync(store.p('history/index.json'))) {
    mkdirSync(join(site, 'history'), { recursive: true });
    for (const f of readdirSync(store.p('history'))) if (f === 'index.json' || f.endsWith('.json.gz')) copyFileSync(join(stateDir, 'history', f), join(site, 'history', f));
  }
}

// ------------------------------------------------------- one-off import ---
/** Copy the world kept by the older Cloudflare runner into an empty state directory. */
export async function importFromD1(stateDir: string, log: (m: string) => void): Promise<boolean> {
  const { CLOUDFLARE_API_TOKEN: apiToken, CLOUDFLARE_ACCOUNT_ID: accountId, D1_DATABASE_ID: databaseId } = process.env;
  if (!apiToken || !accountId || !databaseId) {
    log('No Cloudflare credentials; starting a new world instead of importing.');
    return false;
  }
  const { D1Rest } = await import('./sql.ts');
  const sql = new D1Rest({ apiToken, accountId, databaseId });
  try {
    return await importFromSql(sql, stateDir, log);
  } finally {
    sql.close();
  }
}

/** Copy a world kept in the SQL schema (D1 or a local SQLite file) into an empty state directory. */
export async function importFromSql(sql: SqlExecutor, stateDir: string, log: (m: string) => void): Promise<boolean> {
  {
    const ws = new WorldStore(sql);
    const m = await ws.getMeta();
    if (m.version === 0 || m.seed == null || m.size == null || m.genesisAt == null) {
      log('The Cloudflare world does not exist yet; starting a new world.');
      return false;
    }
    const store = new FileStore(stateDir);
    const snap = await ws.loadSnapshot(m.version);
    writeBig(store.p('world.gns.gz'), gzipSync(snap, { level: 9 }));
    const replay = await ws.loadReplay(m.version).catch(() => null);
    if (replay) writeBig(store.p('replay.bin.gz'), gzipSync(replay, { level: 9 }));
    const page = async (table: string, key: string) => {
      const out: Record<string, unknown>[] = [];
      let last = -1;
      for (;;) {
        const { rows } = await sql.query(`SELECT * FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT 500`, [last]);
        if (rows.length === 0) return out;
        out.push(...rows);
        last = Number(rows[rows.length - 1][key]);
      }
    };
    const events: EventRow[] = (await page('events', 'id')).map((r) => ({
      id: Number(r.id),
      simTick: Number(r.sim_tick),
      realTime: Number(r.real_time),
      type: String(r.type),
      significance: Number(r.significance),
      title: String(r.title),
      detail: JSON.parse(String(r.detail ?? '{}')),
      x: r.x == null ? null : Number(r.x),
      y: r.y == null ? null : Number(r.y),
      refKind: r.ref_kind == null ? null : String(r.ref_kind),
      refId: r.ref_id == null ? null : Number(r.ref_id),
    }));
    const stats: StatRow[] = (await page('stats', 'version')).map((r) => ({
      version: Number(r.version),
      simTick: Number(r.sim_tick),
      realTime: Number(r.real_time),
      data: JSON.parse(String(r.data)),
    }));
    store.write('events.json', capEvents(events));
    store.write('stats.json', fitStats(stats));
    store.write('runs.json', []);
    store.write('days.json', []);
    store.write('meta.json', {
      seed: m.seed,
      size: m.size,
      genesisAt: m.genesisAt,
      version: m.version,
      simTick: m.simTick,
      lastRunAt: m.lastRunAt ?? Date.now(),
      nextEventId: events.reduce((a, e) => Math.max(a, e.id), 0) + 1,
    } satisfies Meta);
    log(`Imported world version ${m.version} (${events.length} events, ${stats.length} stat rows).`);
    return true;
  }
}

// ------------------------------------------------------------------- CLI ---
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main(): Promise<void> {
  const state = arg('state') ?? 'state';
  const log = (m: string) => console.log(m);
  mkdirSync(state, { recursive: true });
  if (process.argv.includes('--publish-only')) {
    const site = arg('site');
    if (!site) throw new Error('--publish-only needs --site <dir>');
    writeSite(state, site);
    log(`Published the world to ${site}.`);
    return;
  }
  if (process.argv.includes('--import-d1') && !existsSync(join(state, 'meta.json'))) await importFromD1(state, log);
  const seed = arg('seed') ?? process.env.GENESIS_SEED;
  const r = runDaily({
    state,
    seed: seed ? Number(seed) : undefined,
    size: arg('size') ? Number(arg('size')) : undefined,
    forceTicks: arg('ticks') ? Number(arg('ticks')) : undefined,
    trigger: process.env.GITHUB_EVENT_NAME ?? 'local',
    log,
  });
  const site = arg('site');
  if (site) writeSite(state, site);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [`### GENESIS daily run: ${r.status}`, `- World version: ${r.version}`, `- Ticks simulated: ${r.ticks} (${r.simMs} ms)`, `- Missed days caught up: ${r.missedRuns}`].join('\n') + '\n',
    );
  }
}

if (process.argv[1] && /github\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
