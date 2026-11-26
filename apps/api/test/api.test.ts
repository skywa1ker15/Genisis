import { beforeEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeReplay, decodeSnapshot } from '@genesis/engine';
import { handleApi, type Env } from '../src/handler.ts';
import { LocalSqlite } from '../../runner/src/sql.ts';
import { runOnce } from '../../runner/src/run.ts';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const dir = fileURLToPath(new URL('../../../migrations', import.meta.url));
const migrations = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(dir, f));

/** Just enough of the D1 binding, backed by an in-memory SQLite database. */
function d1Shim(db: InstanceType<typeof DatabaseSync>): D1Database {
  const make = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => make(sql, p),
    first: async () => (db.prepare(sql).get(...(params as never[])) as unknown) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(params as never[])), success: true, meta: {} }),
    run: async () => {
      const r = db.prepare(sql).run(...(params as never[]));
      return { success: true, meta: { changes: Number(r.changes) }, results: [] };
    },
  });
  return { prepare: (sql: string) => make(sql) } as unknown as D1Database;
}

const ORIGIN = 'https://genesis.test';
const KEY = 'ab'.repeat(32);
const SALT = 'cd'.repeat(16);
let env: Env;
let local: LocalSqlite;

function req(path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string | null; ip?: string } = {}): Request {
  const headers: Record<string, string> = { 'CF-Connecting-IP': init.ip ?? '203.0.113.9' };
  if (init.cookie) headers.Cookie = init.cookie;
  if (init.method === 'POST') {
    headers['Content-Type'] = 'application/json';
    if (init.origin !== null) headers.Origin = init.origin ?? ORIGIN;
  }
  return new Request(ORIGIN + path, { method: init.method ?? 'GET', headers, body: init.body ? JSON.stringify(init.body) : undefined });
}
const cookieOf = (res: Response) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
async function claim(): Promise<string> {
  const res = await handleApi(req('/api/auth/claim', { method: 'POST', body: { salt: SALT, key: KEY, iterations: 300000 } }), env);
  expect(res.status).toBe(200);
  return cookieOf(res);
}

beforeEach(() => {
  local = new LocalSqlite(':memory:', migrations);
  env = { DB: d1Shim(local.db), SESSION_SECRET: 'test-secret-not-used-anywhere-else' };
});

describe('authentication', () => {
  it('reports an unclaimed world and reveals nothing else', async () => {
    const s = await (await handleApi(req('/api/status'), env)).json() as Record<string, unknown>;
    expect(s).toMatchObject({ claimed: false, authed: false, world: null });
    for (const p of ['/api/world/head', '/api/events', '/api/stats', '/api/runs', '/api/world/chunk?v=1&i=0']) {
      expect((await handleApi(req(p), env)).status).toBe(401);
    }
  });

  it('lets the first visitor claim the world exactly once', async () => {
    const cookie = await claim();
    expect(cookie).toMatch(/^gs=\d+\.[0-9a-f]{64}$/);
    const second = await handleApi(req('/api/auth/claim', { method: 'POST', body: { salt: SALT, key: 'ef'.repeat(32), iterations: 300000 } }), env);
    expect(second.status).toBe(409);
    const s = await (await handleApi(req('/api/status', { cookie }), env)).json() as Record<string, unknown>;
    expect(s).toMatchObject({ claimed: true, authed: true });
    // The stored value is not the key the client sent.
    const row = local.db.prepare('SELECT key_hash FROM auth').get() as { key_hash: string };
    expect(row.key_hash).not.toBe(KEY);
  });

  it('sets a hardened, long-lived session cookie', async () => {
    const res = await handleApi(req('/api/auth/claim', { method: 'POST', body: { salt: SALT, key: KEY, iterations: 300000 } }), env);
    const c = res.headers.get('Set-Cookie')!;
    expect(c).toContain('HttpOnly');
    expect(c).toContain('Secure');
    expect(c).toContain('SameSite=Strict');
    expect(c).toMatch(/Max-Age=15552000/);
  });

  it('logs in with the right key only, and rejects forged or expired sessions', async () => {
    await claim();
    expect((await handleApi(req('/api/auth/login', { method: 'POST', body: { key: 'ef'.repeat(32) } }), env)).status).toBe(401);
    const ok = await handleApi(req('/api/auth/login', { method: 'POST', body: { key: KEY } }), env);
    expect(ok.status).toBe(200);
    const cookie = cookieOf(ok);
    expect((await handleApi(req('/api/runs', { cookie }), env)).status).toBe(200);
    const forged = cookie.slice(0, -4) + (cookie.endsWith('0000') ? '1111' : '0000');
    expect((await handleApi(req('/api/runs', { cookie: forged }), env)).status).toBe(401);
    const [, sig] = cookie.split('.');
    expect((await handleApi(req('/api/runs', { cookie: `gs=${Date.now() + 9e9}.${sig}` }), env)).status).toBe(401); // extended expiry
    expect((await handleApi(req('/api/runs', { cookie: `gs=${Date.now() - 1000}.${sig}` }), env)).status).toBe(401);
    // A session signed with a different server secret is worthless.
    expect((await handleApi(req('/api/runs', { cookie }), { ...env, SESSION_SECRET: 'other' })).status).toBe(401);
  });

  it('rate-limits login attempts per address', async () => {
    await claim();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await handleApi(req('/api/auth/login', { method: 'POST', body: { key: 'ef'.repeat(32) }, ip: '198.51.100.7' }), env)).status;
    expect(last).toBe(429);
    // Even the correct key is refused while limited; other addresses are unaffected.
    expect((await handleApi(req('/api/auth/login', { method: 'POST', body: { key: KEY }, ip: '198.51.100.7' }), env)).status).toBe(429);
    expect((await handleApi(req('/api/auth/login', { method: 'POST', body: { key: KEY }, ip: '198.51.100.8' }), env)).status).toBe(200);
  });

  it('rejects cross-site and malformed requests', async () => {
    expect((await handleApi(req('/api/auth/claim', { method: 'POST', origin: 'https://evil.example', body: { salt: SALT, key: KEY, iterations: 300000 } }), env)).status).toBe(403);
    expect((await handleApi(req('/api/auth/claim', { method: 'POST', origin: null, body: { salt: SALT, key: KEY, iterations: 300000 } }), env)).status).toBe(403);
    expect((await handleApi(req('/api/auth/claim', { method: 'POST', body: { salt: 'x', key: KEY, iterations: 300000 } }), env)).status).toBe(400);
    expect((await handleApi(req('/api/auth/claim', { method: 'POST', body: { salt: SALT, key: KEY, iterations: 10 } }), env)).status).toBe(400);
    expect((await handleApi(new Request(ORIGIN + '/api/status', { method: 'DELETE' }), env)).status).toBe(405);
    expect((await handleApi(req('/api/status'), { DB: env.DB })).status).toBe(503);
  });
});

describe('world data', () => {
  it('serves the live checkpoint, chronicle, statistics and run log to the observer', async () => {
    const T0 = Date.UTC(2026, 10, 26, 12);
    await runOnce({ sql: local, runId: 'r0', now: () => T0, seed: 9, size: 64 });
    await runOnce({ sql: local, runId: 'r1', now: () => T0 + 3_600_000 });
    const cookie = await claim();

    const head = await (await handleApi(req('/api/world/head', { cookie }), env)).json() as { version: number; simTick: number; chunkCount: number; sha256: string; replay: { chunkCount: number; firstChunk: number; frames: number; sha256: string } };
    expect(head.version).toBe(2);
    expect(head.simTick).toBe(600);
    // The replay of the latest run is offered alongside the checkpoint.
    expect(head.replay.frames).toBe(48);
    let r64 = '';
    for (let i = 0; i < head.replay.chunkCount; i++) r64 += await (await handleApi(req(`/api/world/chunk?v=${head.version}&i=${head.replay.firstChunk + i}&h=${head.replay.sha256.slice(0, 12)}`, { cookie }), env)).text();
    expect(decodeReplay(new Uint8Array(gunzipSync(Buffer.from(r64, 'base64')))).ticks.length).toBe(48);
    let b64 = '';
    for (let i = 0; i < head.chunkCount; i++) {
      const res = await handleApi(req(`/api/world/chunk?v=${head.version}&i=${i}&h=${head.sha256.slice(0, 12)}`, { cookie }), env);
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toContain('immutable');
      b64 += await res.text();
    }
    const world = decodeSnapshot(new Uint8Array(gunzipSync(Buffer.from(b64, 'base64'))));
    expect(world.tick).toBe(600);
    expect(world.seed).toBe(9);

    const ev = await (await handleApi(req('/api/events?limit=5', { cookie }), env)).json() as { events: { title: string; simTick: number; realTime: number; detail: unknown }[] };
    expect(ev.events.length).toBeGreaterThan(0);
    expect(ev.events.some((e) => e.title === 'The world begins') || ev.events.length === 5).toBe(true);
    for (const e of ev.events) expect(e.realTime).toBe(T0 + e.simTick * 6000);
    expect(typeof ev.events[0].detail).toBe('object');

    const stats = await (await handleApi(req('/api/stats', { cookie }), env)).json() as { stats: { data: { vegCover: number } }[] };
    expect(stats.stats.length).toBe(2);
    expect(stats.stats[0].data.vegCover).toBeGreaterThan(0);

    const runs = await (await handleApi(req('/api/runs', { cookie }), env)).json() as { runs: { status: string }[] };
    expect(runs.runs.map((r) => r.status).sort()).toEqual(['committed', 'genesis']);
    expect((await handleApi(req('/api/nope', { cookie }), env)).status).toBe(404);
  });

  it('never shows events from a run that has not been committed', async () => {
    const T0 = Date.UTC(2026, 10, 26, 12);
    await runOnce({ sql: local, runId: 'r0', now: () => T0, seed: 9, size: 64 });
    local.db.prepare("INSERT INTO events (version, sim_tick, real_time, type, significance, title) VALUES (2, 5, 5, 'ghost', 5, 'Uncommitted')").run();
    const cookie = await claim();
    const ev = await (await handleApi(req('/api/events', { cookie }), env)).json() as { events: { title: string }[] };
    expect(ev.events.some((e) => e.title === 'Uncommitted')).toBe(false);
  });
});

describe('schema', () => {
  it('migrations are idempotent', () => {
    for (const f of migrations) local.db.exec(readFileSync(f, 'utf8'));
  });
});
