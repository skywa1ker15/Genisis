import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { decodeReplay, decodeSnapshot, encodeSnapshot, createWorld, step, TICKS_PER_REAL_HOUR } from '@genesis/engine';
import { D1Rest, LocalSqlite, type Param, type Result, type SqlExecutor, type Statement } from '../src/sql.ts';
import { WorldStore } from '../src/store.ts';
import { runOnce } from '../src/run.ts';

const dir = fileURLToPath(new URL('../../../migrations', import.meta.url));
const migrations = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(dir, f));
const db = () => new LocalSqlite(':memory:', migrations);
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 26, 12);
const SIZE = 64;
const count = async (sql: SqlExecutor, table: string) => Number((await sql.query(`SELECT COUNT(*) AS c FROM ${table}`)).rows[0].c);

describe('runner', () => {
  it('creates the world, then advances it in step with real time', async () => {
    const sql = db();
    const g = await runOnce({ sql, runId: 'r0', now: () => T0, seed: 42, size: SIZE });
    expect(g.status).toBe('genesis');
    const r1 = await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    expect(r1.status).toBe('committed');
    expect(r1.ticks).toBe(TICKS_PER_REAL_HOUR);
    expect(r1.version).toBe(2);
    const meta = await new WorldStore(sql).getMeta();
    expect(meta.simTick).toBe(600);
    expect(meta.leaseOwner).toBeNull();
    expect(await count(sql, 'stats')).toBe(2);
    expect(await count(sql, 'events')).toBeGreaterThan(0);
  });

  it('is idempotent: a duplicate trigger does nothing', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: SIZE });
    await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    const again = await runOnce({ sql, runId: 'r1b', now: () => T0 + HOUR + 60_000 });
    expect(again.status).toBe('skipped');
    expect((await new WorldStore(sql).getMeta()).version).toBe(2);
  });

  it('catches up after missed runs and reports them', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: SIZE });
    const r = await runOnce({ sql, runId: 'r1', now: () => T0 + 4 * HOUR });
    expect(r.ticks).toBe(4 * TICKS_PER_REAL_HOUR);
    expect(r.missedRuns).toBe(3);
    // A very long outage is made up over several runs, six hours at a time.
    const long = await runOnce({ sql, runId: 'r2', now: () => T0 + 24 * HOUR });
    expect(long.ticks).toBe(6 * TICKS_PER_REAL_HOUR);
  });

  it('refuses to run concurrently, and takes over an expired lease', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: SIZE });
    const store = new WorldStore(sql);
    expect(await store.acquireLease('crashed-run', 20 * 60_000, T0 + HOUR)).toBe(true);
    expect((await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR + 1000 })).status).toBe('busy');
    const later = await runOnce({ sql, runId: 'r2', now: () => T0 + 2 * HOUR });
    expect(later.status).toBe('committed');
  });

  it('a run that dies mid-commit leaves the live world untouched and is cleaned up', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: SIZE });
    // Fail the transactional part of the commit after the chunks were uploaded.
    let armed = true;
    const flaky: SqlExecutor = {
      query: (s, p) => sql.query(s, p),
      batch: (st: Statement[]) => {
        if (armed && st.some((x) => x.sql.includes('UPDATE world_meta SET version'))) {
          armed = false;
          return Promise.reject(new Error('simulated network failure'));
        }
        return sql.batch(st);
      },
      close: () => {},
    };
    await expect(runOnce({ sql: flaky, runId: 'r1', now: () => T0 + HOUR })).rejects.toThrow('simulated');
    const store = new WorldStore(sql);
    expect((await store.getMeta()).version).toBe(1);
    expect((await store.getMeta()).leaseOwner).toBeNull();
    expect(await count(sql, 'snapshot_chunks')).toBeGreaterThan(1); // orphan chunks exist…
    const ok = await runOnce({ sql: flaky, runId: 'r2', now: () => T0 + HOUR + 5000 });
    expect(ok.status).toBe('committed');
    expect((await sql.query('SELECT COUNT(DISTINCT version) AS c FROM snapshot_chunks')).rows[0].c).toBe(2); // …and are gone
    expect((await sql.query("SELECT status FROM runs WHERE run_id = 'r1'")).rows[0].status).toBe('failed');
  });

  it('recovers from a corrupt checkpoint by restoring the previous one', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: SIZE });
    await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    await runOnce({ sql, runId: 'r2', now: () => T0 + 2 * HOUR });
    await sql.query("UPDATE snapshot_chunks SET data = 'AAAA' || substr(data, 5) WHERE version = 3 AND idx = 0");
    const r = await runOnce({ sql, runId: 'r3', now: () => T0 + 3 * HOUR });
    expect(r.status).toBe('committed');
    expect(r.recoveredFrom).toBe(3);
    expect(r.version).toBe(3);
    expect(r.ticks).toBe(2 * TICKS_PER_REAL_HOUR); // re-simulated the lost hour plus the new one
    const ev = await sql.query("SELECT title FROM events WHERE type = 'recovery'");
    expect(ev.rows.length).toBe(1);
  });

  it('persists the world exactly: stored checkpoint equals an uninterrupted simulation', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 77, size: SIZE });
    await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    await runOnce({ sql, runId: 'r2', now: () => T0 + 2 * HOUR });
    const stored = await new WorldStore(sql).loadSnapshot(3);
    const direct = createWorld(77, SIZE);
    step(direct, 1200);
    direct.events = [];
    expect(Buffer.from(stored).equals(Buffer.from(encodeSnapshot(direct)))).toBe(true);
    expect(decodeSnapshot(stored).tick).toBe(1200);
  });

  it('stores a replay of the newest run only, plus a census of the living world', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 5, size: 96 });
    await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    await runOnce({ sql, runId: 'r2', now: () => T0 + 2 * HOUR });
    const store = new WorldStore(sql);
    const replays = (await sql.query('SELECT version, frames, start_tick, end_tick FROM replays')).rows;
    expect(replays.length).toBe(1);
    expect(Number(replays[0].version)).toBe(3);
    expect(Number(replays[0].frames)).toBe(48);
    expect(Number(replays[0].end_tick)).toBe(1200);
    expect(Number(replays[0].start_tick)).toBe(1200 - 47 * 5);
    const replay = decodeReplay((await store.loadReplay(3))!);
    expect(replay.ticks[replay.ticks.length - 1]).toBe(1200);
    expect((await sql.query('SELECT COUNT(*) AS c FROM snapshot_chunks WHERE idx >= 1000 AND version < 3')).rows[0].c).toBe(0);
    // The checkpoint itself is unaffected by the replay chunks stored beside it.
    const world = decodeSnapshot(await store.loadSnapshot(3));
    expect(world.life.alive).toBeGreaterThan(20);
    const stats = JSON.parse(String((await sql.query('SELECT data FROM stats WHERE version = 3')).rows[0].data));
    expect(stats.population).toBe(world.life.alive);
    expect(stats.species.length).toBe(5);
    expect(stats.census).toHaveProperty('births');
    expect(stats.census).toHaveProperty('deaths');
    const life = (await sql.query("SELECT title, significance FROM events WHERE type = 'life_begins'")).rows;
    expect(life.length).toBe(1);
  });

  it('prunes old checkpoints but keeps one per day', async () => {
    const sql = db();
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 1, size: 32 });
    for (let h = 1; h <= 60; h++) await runOnce({ sql, runId: `r${h}`, now: () => T0 + h * HOUR });
    const rows = (await sql.query('SELECT version, keep_daily FROM snapshots ORDER BY version')).rows;
    const hourly = rows.filter((r) => Number(r.version) > 61 - 24).length;
    expect(hourly).toBe(24);
    const dailies = rows.filter((r) => Number(r.version) <= 61 - 24);
    expect(dailies.length).toBeGreaterThanOrEqual(1);
    expect(dailies.every((r) => Number(r.keep_daily) === 1)).toBe(true);
    expect(await count(sql, 'snapshots')).toBeLessThan(30);
  });
});

describe('D1 REST client', () => {
  const ok = (results: unknown[]) => new Response(JSON.stringify({ success: true, result: results }), { status: 200 });
  it('sends authenticated requests and maps results', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const d1 = new D1Rest({
      accountId: 'acc', databaseId: 'db', apiToken: 'tok', retries: 0,
      fetchImpl: (async (url: string, init: RequestInit) => { calls.push({ url, init }); return ok([{ results: [{ a: 1 }], meta: { changes: 2 } }]); }) as unknown as typeof fetch,
    });
    const r: Result = await d1.query('SELECT ?', [1 as Param]);
    expect(r).toEqual({ rows: [{ a: 1 }], changes: 2 });
    expect(calls[0].url).toContain('/accounts/acc/d1/database/db/query');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ sql: 'SELECT ?', params: [1] });
  });
  it('retries transient failures but not rejected queries', async () => {
    let n = 0;
    const flaky = new D1Rest({
      accountId: 'a', databaseId: 'd', apiToken: 't', retries: 2,
      fetchImpl: (async () => (++n < 2 ? new Response('busy', { status: 503 }) : ok([{ results: [], meta: { changes: 1 } }]))) as unknown as typeof fetch,
    });
    expect((await flaky.query('UPDATE x SET y = 1')).changes).toBe(1);
    expect(n).toBe(2);
    let m = 0;
    const denied = new D1Rest({
      accountId: 'a', databaseId: 'd', apiToken: 't', retries: 3,
      fetchImpl: (async () => { m++; return new Response(JSON.stringify({ success: false, errors: [{ message: 'Authentication error' }] }), { status: 403 }); }) as unknown as typeof fetch,
    });
    await expect(denied.query('SELECT 1')).rejects.toThrow('Authentication error');
    expect(m).toBe(1);
  });
});
