/**
 * One simulation run: lease → load checkpoint → simulate → commit → prune.
 *
 * The world clock is anchored to real time (600 ticks per real hour from the
 * moment of genesis). Each run simulates up to "now", so late or skipped runs
 * are made up automatically, and a duplicate trigger finds nothing to do.
 */
import { randomInt } from 'node:crypto';
import {
  DEATH_NAMES,
  ReplayRecorder,
  TICKS_PER_REAL_HOUR,
  computeStats,
  createWorld,
  decodeSnapshot,
  drainCensus,
  drainEvents,
  encodeSnapshot,
  step,
  type World,
} from '@genesis/engine';
import { WorldStore } from './store.ts';
import type { SqlExecutor } from './sql.ts';

export interface RunOptions {
  sql: SqlExecutor;
  runId: string;
  trigger?: string;
  now?: () => number;
  /** Maximum ticks to simulate in one run (default: six real hours' worth). */
  maxTicks?: number;
  /** Stop simulating after this much wall time and commit what was done. */
  wallBudgetMs?: number;
  /** Do nothing if fewer than this many ticks are due (protects against double triggers). */
  minTicks?: number;
  /** Simulate exactly this many ticks regardless of the clock (local experiments). */
  forceTicks?: number;
  seed?: number;
  size?: number;
  leaseMs?: number;
  log?: (msg: string) => void;
}

export interface RunResult {
  status: 'genesis' | 'committed' | 'skipped' | 'busy' | 'lost';
  version: number;
  simTick: number;
  ticks: number;
  events: number;
  simMs: number;
  gzBytes: number;
  population?: number;
  missedRuns: number;
  recoveredFrom?: number;
  note?: string;
}

const HOUR = 3_600_000;

/** World statistics plus the births and deaths recorded since the previous commit. */
function statsWithCensus(world: World): unknown {
  const census = drainCensus(world);
  const births: Record<string, number> = {};
  const deaths: Record<string, Record<string, number>> = {};
  for (const [sp, n] of census.births) births[sp] = n;
  for (const [sp, causes] of census.deaths) {
    const d: Record<string, number> = {};
    causes.forEach((n, k) => {
      if (n) d[DEATH_NAMES[k]] = n;
    });
    deaths[sp] = d;
  }
  return { ...computeStats(world), census: { births, deaths, kills: census.kills } };
}

export async function runOnce(opts: RunOptions): Promise<RunResult> {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => {});
  const store = new WorldStore(opts.sql);
  const startedAt = now();

  if (!(await store.acquireLease(opts.runId, opts.leaseMs ?? 20 * 60_000, startedAt))) {
    log('Another run holds the lease; nothing to do.');
    return { status: 'busy', version: 0, simTick: 0, ticks: 0, events: 0, simMs: 0, gzBytes: 0, missedRuns: 0 };
  }

  let meta = await store.getMeta();
  const gapMs = meta.lastRunAt == null ? null : startedAt - meta.lastRunAt;
  const missedRuns = gapMs == null ? 0 : Math.max(0, Math.round(gapMs / HOUR) - 1);
  await store.runStart(opts.runId, startedAt, opts.trigger ?? 'manual', meta.version, gapMs, missedRuns);
  if (missedRuns > 0) log(`Detected ${missedRuns} missed run(s); catching up.`);

  try {
    const orphans = await store.cleanupOrphans(meta.version);
    if (orphans > 0) log(`Removed ${orphans} orphaned row(s) from an unfinished run.`);

    // ---- Genesis ------------------------------------------------------------
    if (meta.version === 0) {
      const seed = opts.seed ?? randomInt(1, 2 ** 31 - 1);
      const world = createWorld(seed, opts.size ?? 512);
      const events = drainEvents(world);
      const res = await store.commit({
        owner: opts.runId,
        baseVersion: 0,
        simTick: 0,
        now: startedAt,
        snapshot: encodeSnapshot(world),
        events,
        stats: statsWithCensus(world),
        genesis: { seed, size: world.size, genesisAt: startedAt },
      });
      if (!res) throw new Error('Genesis commit lost the compare-and-swap');
      await store.runEnd(opts.runId, now(), 'genesis', { newVersion: res.version, ticks: 0, simMs: 0 });
      log(`Genesis: created a ${world.size}×${world.size} world.`);
      return { status: 'genesis', version: res.version, simTick: 0, ticks: 0, events: events.length, simMs: 0, gzBytes: res.gzBytes, missedRuns: 0 };
    }

    // ---- Load, falling back to older checkpoints if the newest is damaged ---
    let world: World | null = null;
    let recoveredFrom: number | undefined;
    const tried: string[] = [];
    for (const v of [meta.version, ...(await store.snapshotVersions()).filter((x) => x < meta.version)]) {
      try {
        world = decodeSnapshot(await store.loadSnapshot(v));
        if (v !== meta.version) {
          if (!(await store.rewind(opts.runId, v))) throw new Error('could not rewind');
          await store.cleanupOrphans(v);
          recoveredFrom = meta.version;
          log(`Checkpoint ${meta.version} was unusable; restored checkpoint ${v}.`);
          meta = await store.getMeta();
        }
        break;
      } catch (e) {
        tried.push(`v${v}: ${(e as Error).message}`);
        world = null;
      }
    }
    if (!world) throw new Error(`No usable checkpoint. ${tried.join(' | ')}`);
    if (recoveredFrom !== undefined) {
      world.events.push({
        tick: world.tick,
        type: 'recovery',
        significance: 3,
        title: 'The world was restored from an earlier checkpoint',
        detail: { damagedVersion: recoveredFrom, restoredVersion: meta.version },
      });
    }

    // ---- How far behind real time is the world? -----------------------------
    const genesisAt = meta.genesisAt ?? startedAt;
    const targetTick = Math.floor(((startedAt - genesisAt) / HOUR) * TICKS_PER_REAL_HOUR);
    const maxTicks = opts.maxTicks ?? TICKS_PER_REAL_HOUR * 6;
    const due = opts.forceTicks ?? Math.min(maxTicks, targetTick - world.tick);
    if (due < (opts.minTicks ?? 60) && recoveredFrom === undefined && opts.forceTicks === undefined) {
      await store.releaseLease(opts.runId);
      await store.runEnd(opts.runId, now(), 'skipped', { note: `only ${Math.max(0, due)} ticks due` });
      log(`World is up to date (${Math.max(0, due)} ticks due); skipping.`);
      return { status: 'skipped', version: meta.version, simTick: world.tick, ticks: 0, events: 0, simMs: 0, gzBytes: 0, missedRuns };
    }

    // ---- Simulate in slices so a slow run still commits its progress --------
    const budget = opts.wallBudgetMs ?? 6 * 60_000;
    const t0 = performance.now();
    let done = 0;
    const recorder = new ReplayRecorder();
    while (done < due) {
      const slice = Math.min(120, due - done);
      step(world, slice, recorder.capture);
      done += slice;
      if (performance.now() - t0 > budget) {
        log(`Wall-time budget reached after ${done} of ${due} ticks; the rest will be made up next run.`);
        break;
      }
    }
    const simMs = Math.round(performance.now() - t0);

    const events = drainEvents(world);
    const commitNow = now();
    const res = await store.commit({
      owner: opts.runId,
      baseVersion: meta.version,
      simTick: world.tick,
      now: commitNow,
      snapshot: encodeSnapshot(world),
      events,
      stats: statsWithCensus(world),
      replay: { bytes: recorder.encode(), startTick: world.tick - (recorder.length - 1) * recorder.interval, endTick: world.tick, frames: recorder.length },
    });
    if (!res) {
      await store.cleanupOrphans((await store.getMeta()).version);
      await store.runEnd(opts.runId, now(), 'lost', { ticks: done, simMs, note: 'another run committed first' });
      return { status: 'lost', version: meta.version, simTick: meta.simTick, ticks: done, events: 0, simMs, gzBytes: 0, missedRuns };
    }
    const pruned = await store.prune(res.version, commitNow);
    await store.runEnd(opts.runId, now(), 'committed', { newVersion: res.version, ticks: done, simMs, note: recoveredFrom ? `recovered from v${recoveredFrom}` : undefined });
    log(`Committed version ${res.version}: ${done} ticks in ${simMs} ms, ${events.length} event(s), ${res.gzBytes} bytes in ${res.chunks} chunk(s), pruned ${pruned}.`);
    return { status: 'committed', version: res.version, simTick: world.tick, ticks: done, events: events.length, simMs, gzBytes: res.gzBytes, population: world.life.alive, missedRuns, recoveredFrom };
  } catch (e) {
    // Leave the world exactly as it was; the lease is released so the next run can retry.
    const note = (e as Error).message.slice(0, 500);
    try {
      await store.runEnd(opts.runId, now(), 'failed', { note });
      await store.releaseLease(opts.runId);
    } catch {
      /* the lease will expire on its own */
    }
    throw e;
  }
}
