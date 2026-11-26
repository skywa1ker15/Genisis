/**
 * A minimal SQL interface with two implementations: Cloudflare D1 over its
 * REST API (used in the cloud) and a local SQLite file (used for tests and
 * for running the world entirely offline).
 */
import { createRequire } from 'node:module';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Loaded through require so bundlers and test runners leave the built-in module alone.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export type Param = string | number | null;
export interface Statement {
  sql: string;
  params?: Param[];
}
export interface Result {
  rows: Record<string, unknown>[];
  changes: number;
}
export interface SqlExecutor {
  query(sql: string, params?: Param[]): Promise<Result>;
  /** Run statements together as one transaction. */
  batch(statements: Statement[]): Promise<Result[]>;
  close(): void;
}

export class LocalSqlite implements SqlExecutor {
  readonly db: DatabaseSyncType;
  constructor(path: string, migrationFiles: string[] = []) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    for (const f of migrationFiles) this.db.exec(readFileSync(f, 'utf8'));
  }
  private run(sql: string, params: Param[] = []): Result {
    const stmt = this.db.prepare(sql);
    if (/^\s*(select|with|pragma)/i.test(sql)) {
      return { rows: stmt.all(...params) as Record<string, unknown>[], changes: 0 };
    }
    const r = stmt.run(...params);
    return { rows: [], changes: Number(r.changes) };
  }
  async query(sql: string, params: Param[] = []): Promise<Result> {
    return this.run(sql, params);
  }
  async batch(statements: Statement[]): Promise<Result[]> {
    this.db.exec('BEGIN');
    try {
      const out = statements.map((s) => this.run(s.sql, s.params));
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  close(): void {
    this.db.close();
  }
}

export interface D1RestOptions {
  accountId: string;
  databaseId: string;
  apiToken: string;
  fetchImpl?: typeof fetch;
  retries?: number;
}

/** Cloudflare D1 via the REST API, with retries for transient failures. */
export class D1Rest implements SqlExecutor {
  private url: string;
  private fetchImpl: typeof fetch;
  private retries: number;
  constructor(private opts: D1RestOptions) {
    this.url = `https://api.cloudflare.com/client/v4/accounts/${opts.accountId}/d1/database/${opts.databaseId}/query`;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.retries = opts.retries ?? 4;
  }
  private async post(body: unknown): Promise<Result[]> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, Math.min(15000, 500 * 2 ** attempt)));
      try {
        const res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.opts.apiToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`D1 HTTP ${res.status}: ${text.slice(0, 300)}`);
          continue;
        }
        let json: { success?: boolean; errors?: { message: string }[]; result?: unknown[] };
        try {
          json = JSON.parse(text);
        } catch {
          throw new Error(`D1 returned non-JSON (HTTP ${res.status})`);
        }
        if (!res.ok || !json.success) {
          const msg = (json.errors ?? []).map((e) => e.message).join('; ') || `HTTP ${res.status}`;
          // Never retried: authentication, quota and SQL errors will not fix themselves.
          throw Object.assign(new Error(`D1 query failed: ${msg}`), { fatal: true });
        }
        return (json.result ?? []).map((r) => {
          const x = r as { results?: Record<string, unknown>[]; meta?: { changes?: number } };
          return { rows: x.results ?? [], changes: x.meta?.changes ?? 0 };
        });
      } catch (e) {
        if ((e as { fatal?: boolean }).fatal) throw e;
        lastError = e;
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }
  async query(sql: string, params: Param[] = []): Promise<Result> {
    const r = await this.post({ sql, params });
    return r[0] ?? { rows: [], changes: 0 };
  }
  async batch(statements: Statement[]): Promise<Result[]> {
    if (statements.length === 0) return [];
    return this.post({ batch: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) });
  }
  close(): void {}
}
