/**
 * Persistence of the world: leases, checkpoints, the chronicle and statistics.
 *
 * Safety model
 *  - A run takes a time-limited lease, so two runs never simulate at once and
 *    a crashed run cannot block the world for long.
 *  - Everything a run writes is tagged with the version it is creating. Rows
 *    only become visible when the single pointer row moves to that version by
 *    compare-and-swap. A run that dies half-way leaves only invisible orphans,
 *    which the next run removes.
 *  - Every statement is safe to repeat, so retries cannot duplicate data.
 */
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { WorldEvent } from '@genesis/engine';
import { MS_PER_TICK } from '@genesis/engine';
import type { Param, SqlExecutor, Statement } from './sql.ts';

export const CHUNK_CHARS = 480_000;
export const KEEP_HOURLY = 24;
export const KEEP_DAILY_MS = 14 * 86_400_000;

export interface Meta {
  version: number;
  simTick: number;
  seed: number | null;
  size: number | null;
  genesisAt: number | null;
  lastRunAt: number | null;
  leaseOwner: string | null;
  leaseExpires: number;
}

export interface CommitInput {
  owner: string;
  baseVersion: number;
  simTick: number;
  now: number;
  snapshot: Uint8Array;
  events: WorldEvent[];
  stats: unknown;
  genesis?: { seed: number; size: number; genesisAt: number };
  /** Recording of the end of this run, for playback. */
  replay?: { bytes: Uint8Array; startTick: number; endTick: number; frames: number };
}

/** Replay chunks share the chunk table, offset so they never collide with checkpoint chunks. */
export const REPLAY_IDX = 1000;

const num = (v: unknown): number => Number(v ?? 0);

export class WorldStore {
  constructor(readonly sql: SqlExecutor) {}

  async getMeta(): Promise<Meta> {
    const { rows } = await this.sql.query('SELECT * FROM world_meta WHERE id = 1');
    const r = rows[0];
    if (!r) throw new Error('Database is not initialised (world_meta is empty). Apply the migrations first.');
    return {
      version: num(r.version),
      simTick: num(r.sim_tick),
      seed: r.seed == null ? null : num(r.seed),
      size: r.size == null ? null : num(r.size),
      genesisAt: r.genesis_at == null ? null : num(r.genesis_at),
      lastRunAt: r.last_run_at == null ? null : num(r.last_run_at),
      leaseOwner: (r.lease_owner as string | null) ?? null,
      leaseExpires: num(r.lease_expires),
    };
  }

  /** Take the run lease. Returns false if another live run holds it. */
  async acquireLease(owner: string, ttlMs: number, now: number): Promise<boolean> {
    const r = await this.sql.query(
      'UPDATE world_meta SET lease_owner = ?, lease_expires = ? WHERE id = 1 AND (lease_owner IS NULL OR lease_owner = ? OR lease_expires < ?)',
      [owner, now + ttlMs, owner, now],
    );
    if (r.changes === 1) return true;
    return (await this.getMeta()).leaseOwner === owner;
  }

  async releaseLease(owner: string): Promise<void> {
    await this.sql.query('UPDATE world_meta SET lease_owner = NULL, lease_expires = 0 WHERE id = 1 AND lease_owner = ?', [owner]);
  }

  /** Remove rows left behind by runs that never committed. */
  async cleanupOrphans(currentVersion: number): Promise<number> {
    const res = await this.sql.batch([
      { sql: 'DELETE FROM snapshot_chunks WHERE version > ?', params: [currentVersion] },
      { sql: 'DELETE FROM snapshots WHERE version > ?', params: [currentVersion] },
      { sql: 'DELETE FROM events WHERE version > ?', params: [currentVersion] },
      { sql: 'DELETE FROM stats WHERE version > ?', params: [currentVersion] },
      { sql: 'DELETE FROM replays WHERE version > ?', params: [currentVersion] },
    ]);
    return res.reduce((a, r) => a + r.changes, 0);
  }

  /** Load and verify a checkpoint. Throws if it is missing or corrupt. */
  async loadSnapshot(version: number): Promise<Uint8Array> {
    const head = (await this.sql.query('SELECT chunk_count, sha256, raw_bytes FROM snapshots WHERE version = ?', [version])).rows[0];
    if (!head) throw new Error(`Snapshot ${version} does not exist`);
    const parts: string[] = [];
    // One chunk per query keeps each response comfortably small.
    for (let i = 0; i < num(head.chunk_count); i++) {
      const row = (await this.sql.query('SELECT data FROM snapshot_chunks WHERE version = ? AND idx = ?', [version, i])).rows[0];
      if (!row) throw new Error(`Snapshot ${version} is missing chunk ${i}`);
      parts.push(String(row.data));
    }
    const gz = Buffer.from(parts.join(''), 'base64');
    if (createHash('sha256').update(gz).digest('hex') !== head.sha256) throw new Error(`Snapshot ${version} failed its integrity check`);
    const raw = gunzipSync(gz);
    if (raw.byteLength !== num(head.raw_bytes)) throw new Error(`Snapshot ${version} has the wrong length`);
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }

  /** Load the stored replay for a version (gzipped bytes inflated), or null. */
  async loadReplay(version: number): Promise<Uint8Array | null> {
    const head = (await this.sql.query('SELECT chunk_count, sha256 FROM replays WHERE version = ?', [version])).rows[0];
    if (!head) return null;
    const parts: string[] = [];
    for (let i = 0; i < num(head.chunk_count); i++) {
      const row = (await this.sql.query('SELECT data FROM snapshot_chunks WHERE version = ? AND idx = ?', [version, REPLAY_IDX + i])).rows[0];
      if (!row) return null;
      parts.push(String(row.data));
    }
    const gz = Buffer.from(parts.join(''), 'base64');
    if (createHash('sha256').update(gz).digest('hex') !== head.sha256) return null;
    const raw = gunzipSync(gz);
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }

  /** Versions that still have a stored checkpoint, newest first. */
  async snapshotVersions(): Promise<number[]> {
    const { rows } = await this.sql.query('SELECT version FROM snapshots ORDER BY version DESC');
    return rows.map((r) => num(r.version));
  }

  /** Move the live pointer back to an older checkpoint (recovery from corruption). */
  async rewind(owner: string, toVersion: number): Promise<boolean> {
    const s = (await this.sql.query('SELECT sim_tick FROM snapshots WHERE version = ?', [toVersion])).rows[0];
    if (!s) return false;
    const r = await this.sql.query('UPDATE world_meta SET version = ?, sim_tick = ? WHERE id = 1 AND lease_owner = ?', [
      toVersion,
      num(s.sim_tick),
      owner,
    ]);
    return r.changes === 1;
  }

  /**
   * Write a new world version and atomically make it live.
   * Returns the new version, or null if this run lost the compare-and-swap.
   */
  async commit(input: CommitInput): Promise<{ version: number; gzBytes: number; chunks: number } | null> {
    const version = input.baseVersion + 1;
    const gz = gzipSync(input.snapshot, { level: 9 });
    const sha = createHash('sha256').update(gz).digest('hex');
    const b64 = gz.toString('base64');
    const chunks: string[] = [];
    for (let i = 0; i < b64.length; i += CHUNK_CHARS) chunks.push(b64.slice(i, i + CHUNK_CHARS));

    for (let i = 0; i < chunks.length; i++) {
      await this.sql.query('INSERT OR REPLACE INTO snapshot_chunks (version, idx, data) VALUES (?, ?, ?)', [version, i, chunks[i]]);
    }

    let replayRow: Statement | null = null;
    if (input.replay && input.replay.frames > 0) {
      const rgz = gzipSync(input.replay.bytes, { level: 9 });
      const r64 = rgz.toString('base64');
      let n = 0;
      for (let i = 0; i < r64.length; i += CHUNK_CHARS, n++) {
        await this.sql.query('INSERT OR REPLACE INTO snapshot_chunks (version, idx, data) VALUES (?, ?, ?)', [version, REPLAY_IDX + n, r64.slice(i, i + CHUNK_CHARS)]);
      }
      replayRow = {
        sql: 'INSERT OR REPLACE INTO replays (version, start_tick, end_tick, frames, raw_bytes, gz_bytes, chunk_count, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        params: [version, input.replay.startTick, input.replay.endTick, input.replay.frames, input.replay.bytes.byteLength, rgz.byteLength, n, createHash('sha256').update(rgz).digest('hex')],
      };
    }

    const day = new Date(input.now).toISOString().slice(0, 10);
    const existing = (await this.sql.query('SELECT COUNT(*) AS c FROM snapshots WHERE day = ? AND keep_daily = 1 AND version <> ?', [day, version])).rows[0];
    const keepDaily = num(existing?.c) === 0 ? 1 : 0;
    const genesisAt = input.genesis?.genesisAt ?? null;

    const statements: Statement[] = [
      {
        sql: 'INSERT OR REPLACE INTO snapshots (version, sim_tick, created_at, day, keep_daily, raw_bytes, gz_bytes, chunk_count, sha256) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        params: [version, input.simTick, input.now, day, keepDaily, input.snapshot.byteLength, gz.byteLength, chunks.length, sha],
      },
      { sql: 'DELETE FROM events WHERE version = ?', params: [version] },
    ];
    if (replayRow) statements.push(replayRow);
    const realBase = genesisAt ?? (await this.getMeta()).genesisAt ?? input.now;
    const ROWS = 9; // 11 columns × 9 rows stays under D1's 100-parameter limit
    for (let i = 0; i < input.events.length; i += ROWS) {
      const group = input.events.slice(i, i + ROWS);
      const params: Param[] = [];
      for (const e of group) {
        params.push(
          version,
          e.tick,
          Math.round(realBase + e.tick * MS_PER_TICK),
          e.type,
          e.significance,
          e.title,
          JSON.stringify(e.detail ?? {}),
          e.x ?? null,
          e.y ?? null,
          e.refKind ?? null,
          e.refId ?? null,
        );
      }
      statements.push({
        sql: `INSERT INTO events (version, sim_tick, real_time, type, significance, title, detail, x, y, ref_kind, ref_id) VALUES ${group.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
        params,
      });
    }
    statements.push({
      sql: 'INSERT OR REPLACE INTO stats (version, sim_tick, real_time, data) VALUES (?, ?, ?, ?)',
      params: [version, input.simTick, input.now, JSON.stringify(input.stats)],
    });
    statements.push({
      sql: `UPDATE world_meta SET version = ?, sim_tick = ?, last_run_at = ?,
              seed = COALESCE(seed, ?), size = COALESCE(size, ?), genesis_at = COALESCE(genesis_at, ?),
              lease_owner = NULL, lease_expires = 0
            WHERE id = 1 AND version = ? AND lease_owner = ?`,
      params: [version, input.simTick, input.now, input.genesis?.seed ?? null, input.genesis?.size ?? null, genesisAt, input.baseVersion, input.owner],
    });

    const results = await this.sql.batch(statements);
    const cas = results[results.length - 1];
    if (cas.changes !== 1) {
      // Either we lost the race, or a retried request had in fact already succeeded.
      const meta = await this.getMeta();
      const mine = (await this.sql.query('SELECT sha256 FROM snapshots WHERE version = ?', [version])).rows[0];
      if (!(meta.version === version && mine?.sha256 === sha && meta.lastRunAt === input.now)) return null;
    }
    return { version, gzBytes: gz.byteLength, chunks: chunks.length };
  }

  /** Drop checkpoints outside the retention window (last 24 hourly + one per day for 14 days). */
  async prune(currentVersion: number, now: number): Promise<number> {
    const cutoffVersion = currentVersion - KEEP_HOURLY;
    const cutoffTime = now - KEEP_DAILY_MS;
    const res = await this.sql.batch([
      {
        sql: 'DELETE FROM snapshot_chunks WHERE version IN (SELECT version FROM snapshots WHERE version <= ? AND (keep_daily = 0 OR created_at < ?))',
        params: [cutoffVersion, cutoffTime],
      },
      { sql: 'DELETE FROM snapshots WHERE version <= ? AND (keep_daily = 0 OR created_at < ?)', params: [cutoffVersion, cutoffTime] },
      // Only the newest replay is worth keeping.
      { sql: 'DELETE FROM snapshot_chunks WHERE idx >= ? AND version < ?', params: [REPLAY_IDX, currentVersion] },
      { sql: 'DELETE FROM replays WHERE version < ?', params: [currentVersion] },
      { sql: 'DELETE FROM runs WHERE started_at < ?', params: [now - 45 * 86_400_000] },
      { sql: 'DELETE FROM rate_limits WHERE window_start < ?', params: [now - 86_400_000] },
    ]);
    return res[1].changes;
  }

  async runStart(runId: string, now: number, trigger: string, baseVersion: number, gapMs: number | null, missed: number): Promise<void> {
    await this.sql.query(
      'INSERT OR REPLACE INTO runs (run_id, started_at, status, trigger, base_version, gap_ms, missed_runs) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [runId, now, 'running', trigger, baseVersion, gapMs, missed],
    );
  }

  async runEnd(runId: string, now: number, status: string, fields: { newVersion?: number; ticks?: number; simMs?: number; note?: string } = {}): Promise<void> {
    await this.sql.query('UPDATE runs SET finished_at = ?, status = ?, new_version = ?, ticks = ?, sim_ms = ?, note = ? WHERE run_id = ?', [
      now,
      status,
      fields.newVersion ?? null,
      fields.ticks ?? null,
      fields.simMs ?? null,
      fields.note ?? null,
      runId,
    ]);
  }
}
