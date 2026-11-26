/**
 * GENESIS API. Runs as a Cloudflare Pages Function on the same origin as the
 * app, so the session cookie never crosses sites.
 *
 * The API is read-mostly: the simulation runner writes the world directly to
 * D1 with its own credentials, so there is no public endpoint that can change
 * the world. Every data endpoint requires the observer's session.
 *
 * Kept deliberately thin — the free Workers plan allows 10 ms of CPU per
 * request, so nothing here parses, decompresses or simulates the world.
 */

export interface Env {
  DB: D1Database;
  SESSION_SECRET?: string;
}

const SESSION_DAYS = 180;
const COOKIE = 'gs';
const MIN_ITERATIONS = 100_000;

const enc = new TextEncoder();

function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...headers,
    },
  });
}

const error = (status: number, message: string): Response => json({ error: message }, status);

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', data));
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

/** Constant-time comparison of two equal-length hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

interface AuthRow {
  salt: string;
  key_hash: string;
  iterations: number;
}

async function getAuth(env: Env): Promise<AuthRow | null> {
  return env.DB.prepare('SELECT salt, key_hash, iterations FROM auth WHERE id = 1').first<AuthRow>();
}

/** The session is bound to the current passphrase, so changing it signs everyone out. */
async function sessionToken(env: Env, auth: AuthRow, expires: number): Promise<string> {
  return `${expires}.${await hmacHex(env.SESSION_SECRET!, `gs1|${expires}|${auth.key_hash}`)}`;
}

async function isAuthed(request: Request, env: Env, auth: AuthRow | null): Promise<boolean> {
  if (!auth || !env.SESSION_SECRET) return false;
  const cookie = request.headers.get('Cookie') ?? '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9]+)\\.([0-9a-f]{64})`));
  if (!m) return false;
  const expires = Number(m[1]);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  return safeEqual(`${m[1]}.${m[2]}`, await sessionToken(env, auth, expires));
}

function sessionCookie(token: string, maxAgeSeconds: number): string {
  return `${COOKIE}=${token}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`;
}

/** Fixed-window limiter backed by D1. Only used on the rare, sensitive auth endpoints. */
async function rateLimited(env: Env, bucket: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const cutoff = now - windowMs;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT(bucket) DO UPDATE SET
       count = CASE WHEN window_start < ?3 THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
     RETURNING count`,
  )
    .bind(bucket, now, cutoff)
    .first<{ count: number }>();
  return (row?.count ?? 1) > limit;
}

function clientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? 'unknown';
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > 4096) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isHex = (v: unknown, len: number): v is string => typeof v === 'string' && v.length === len && /^[0-9a-f]+$/.test(v);

function intParam(url: URL, name: string, def: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw == null) return def;
  const n = Number(raw);
  if (!Number.isInteger(n)) return def;
  return Math.min(max, Math.max(min, n));
}

interface MetaRow {
  version: number;
  sim_tick: number;
  seed: number | null;
  size: number | null;
  genesis_at: number | null;
  last_run_at: number | null;
}

async function getMeta(env: Env): Promise<MetaRow | null> {
  return env.DB.prepare('SELECT version, sim_tick, seed, size, genesis_at, last_run_at FROM world_meta WHERE id = 1').first<MetaRow>();
}

export async function handleApi(request: Request, env: Env): Promise<Response> {
  try {
    return await route(request, env);
  } catch (e) {
    // Never leak internals; D1 quota errors and the like surface as "unavailable".
    console.error('api error', (e as Error).message);
    return error(503, 'The world is temporarily unavailable. Please try again shortly.');
  }
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  const method = request.method;

  if (method !== 'GET' && method !== 'POST') return error(405, 'Method not allowed');
  if (method === 'POST') {
    // State-changing requests must come from the app itself.
    if (request.headers.get('Origin') !== url.origin) return error(403, 'Cross-site requests are not allowed');
    if (!(request.headers.get('Content-Type') ?? '').includes('application/json')) return error(415, 'Expected JSON');
  }
  if (!env.SESSION_SECRET) return error(503, 'Server is not configured (missing session secret)');

  const auth = await getAuth(env);

  // ---- Public endpoints -----------------------------------------------------
  if (path === '/api/status' && method === 'GET') {
    const authed = await isAuthed(request, env, auth);
    const meta = authed ? await getMeta(env) : null;
    return json({
      claimed: !!auth,
      authed,
      serverTime: Date.now(),
      world: meta
        ? { version: meta.version, simTick: meta.sim_tick, size: meta.size, genesisAt: meta.genesis_at, lastRunAt: meta.last_run_at }
        : null,
    });
  }

  if (path === '/api/auth/params' && method === 'GET') {
    if (!auth) return error(404, 'This world has not been claimed yet');
    return json({ salt: auth.salt, iterations: auth.iterations });
  }

  if (path === '/api/auth/claim' && method === 'POST') {
    if (auth) return error(409, 'This world already has an observer');
    if (await rateLimited(env, `claim:${clientIp(request)}`, 5, 3_600_000)) return error(429, 'Too many attempts. Try again later.');
    const body = await readBody(request);
    if (!body || !isHex(body.salt, 32) || !isHex(body.key, 64) || !Number.isInteger(body.iterations) || (body.iterations as number) < MIN_ITERATIONS) {
      return error(400, 'Invalid request');
    }
    const keyHash = await sha256Hex(fromHex(body.key));
    const res = await env.DB.prepare('INSERT OR IGNORE INTO auth (id, salt, key_hash, iterations, created_at) VALUES (1, ?, ?, ?, ?)')
      .bind(body.salt, keyHash, body.iterations as number, Date.now())
      .run();
    if (res.meta.changes !== 1) return error(409, 'This world already has an observer');
    const row: AuthRow = { salt: body.salt, key_hash: keyHash, iterations: body.iterations as number };
    const expires = Date.now() + SESSION_DAYS * 86_400_000;
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(await sessionToken(env, row, expires), SESSION_DAYS * 86_400) });
  }

  if (path === '/api/auth/login' && method === 'POST') {
    if (!auth) return error(404, 'This world has not been claimed yet');
    if (await rateLimited(env, `login:${clientIp(request)}`, 10, 900_000)) return error(429, 'Too many attempts. Try again in 15 minutes.');
    const body = await readBody(request);
    if (!body || !isHex(body.key, 64)) return error(400, 'Invalid request');
    if (!safeEqual(await sha256Hex(fromHex(body.key)), auth.key_hash)) return error(401, 'Wrong passphrase');
    const expires = Date.now() + SESSION_DAYS * 86_400_000;
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(await sessionToken(env, auth, expires), SESSION_DAYS * 86_400) });
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie('0.0', 0) });
  }

  // ---- Everything below needs the observer's session -------------------------
  if (!(await isAuthed(request, env, auth))) return error(401, 'Sign in required');
  if (method !== 'GET') return error(405, 'Method not allowed');

  if (path === '/api/world/head') {
    const meta = await getMeta(env);
    if (!meta || meta.version === 0) return json({ version: 0 });
    const snap = await env.DB.prepare('SELECT sim_tick, created_at, raw_bytes, gz_bytes, chunk_count, sha256 FROM snapshots WHERE version = ?')
      .bind(meta.version)
      .first<{ sim_tick: number; created_at: number; raw_bytes: number; gz_bytes: number; chunk_count: number; sha256: string }>();
    if (!snap) return error(503, 'The current checkpoint is not available yet');
    const replay = await env.DB.prepare('SELECT start_tick, end_tick, frames, gz_bytes, chunk_count, sha256 FROM replays WHERE version = ?')
      .bind(meta.version)
      .first<{ start_tick: number; end_tick: number; frames: number; gz_bytes: number; chunk_count: number; sha256: string }>();
    return json({
      replay: replay
        ? { startTick: replay.start_tick, endTick: replay.end_tick, frames: replay.frames, gzBytes: replay.gz_bytes, chunkCount: replay.chunk_count, sha256: replay.sha256, firstChunk: 1000 }
        : null,
      version: meta.version,
      simTick: snap.sim_tick,
      createdAt: snap.created_at,
      rawBytes: snap.raw_bytes,
      gzBytes: snap.gz_bytes,
      chunkCount: snap.chunk_count,
      sha256: snap.sha256,
      seed: meta.seed,
      size: meta.size,
      genesisAt: meta.genesis_at,
      lastRunAt: meta.last_run_at,
    });
  }

  if (path === '/api/world/chunk') {
    const v = intParam(url, 'v', 0, 0, Number.MAX_SAFE_INTEGER);
    const i = intParam(url, 'i', 0, 0, 10_000);
    const row = await env.DB.prepare('SELECT data FROM snapshot_chunks WHERE version = ? AND idx = ?').bind(v, i).first<{ data: string }>();
    if (!row) return error(404, 'No such chunk');
    // The URL carries the checkpoint hash, so a chunk can be cached forever by the signed-in browser.
    return new Response(row.data, {
      headers: {
        'Content-Type': 'text/plain; charset=us-ascii',
        'Cache-Control': url.searchParams.has('h') ? 'private, max-age=31536000, immutable' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (path === '/api/events') {
    const meta = await getMeta(env);
    const limit = intParam(url, 'limit', 50, 1, 200);
    const minSig = intParam(url, 'minSig', 1, 1, 5);
    const before = intParam(url, 'before', Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER);
    const since = intParam(url, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
    const { results } = await env.DB.prepare(
      `SELECT id, sim_tick AS simTick, real_time AS realTime, type, significance, title, detail, x, y, ref_kind AS refKind, ref_id AS refId
       FROM events WHERE version <= ? AND significance >= ? AND id < ? AND real_time >= ?
       ORDER BY sim_tick DESC, id DESC LIMIT ?`,
    )
      .bind(meta?.version ?? 0, minSig, before, since, limit)
      .all<Record<string, unknown>>();
    return json({
      events: results.map((r) => {
        let detail: unknown = {};
        try {
          detail = JSON.parse(String(r.detail));
        } catch {
          /* keep empty */
        }
        return { ...r, detail };
      }),
    });
  }

  if (path === '/api/stats') {
    const meta = await getMeta(env);
    const limit = intParam(url, 'limit', 168, 1, 1000);
    const { results } = await env.DB.prepare('SELECT version, sim_tick AS simTick, real_time AS realTime, data FROM stats WHERE version <= ? ORDER BY version DESC LIMIT ?')
      .bind(meta?.version ?? 0, limit)
      .all<Record<string, unknown>>();
    // Rows are spliced into the response as stored text: nothing is parsed, which keeps this
    // within the free plan's CPU budget even when each row carries a full census.
    const body = `{"stats":[${results.map((r) => `{"version":${Number(r.version)},"simTick":${Number(r.simTick)},"realTime":${Number(r.realTime)},"data":${String(r.data)}}`).join(',')}]}`;
    return new Response(body, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } });
  }

  if (path === '/api/runs') {
    const { results } = await env.DB.prepare(
      `SELECT started_at AS startedAt, finished_at AS finishedAt, status, trigger, new_version AS version, ticks, sim_ms AS simMs, missed_runs AS missedRuns, note
       FROM runs ORDER BY started_at DESC LIMIT ?`,
    )
      .bind(intParam(url, 'limit', 24, 1, 100))
      .all();
    return json({ runs: results });
  }

  return error(404, 'Not found');
}
