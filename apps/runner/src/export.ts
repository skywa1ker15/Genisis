/**
 * Back up the world to local files.
 *
 *   Cloud:  CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… D1_DATABASE_ID=… npm run export -- --out backup
 *   Local:  npm run export -- --local .local/world.sqlite --out backup
 *
 * Writes the live checkpoint (world.gns.gz), the full chronicle (events.json),
 * statistics history (stats.json) and a small manifest. The checkpoint can be
 * decoded with decodeSnapshot() from @genesis/engine after gunzip.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { D1Rest, LocalSqlite, type SqlExecutor } from './sql.ts';
import { WorldStore } from './store.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function pageAll(sql: SqlExecutor, table: string, key: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let last = -1;
  for (;;) {
    const { rows } = await sql.query(`SELECT * FROM ${table} WHERE ${key} > ? ORDER BY ${key} LIMIT 500`, [last]);
    if (rows.length === 0) return out;
    out.push(...rows);
    last = Number(rows[rows.length - 1][key]);
  }
}

const local = arg('local');
const { CLOUDFLARE_API_TOKEN: apiToken, CLOUDFLARE_ACCOUNT_ID: accountId, D1_DATABASE_ID: databaseId } = process.env;
if (!local && !(apiToken && accountId && databaseId)) {
  console.error('Pass --local <file>, or set CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and D1_DATABASE_ID.');
  process.exit(2);
}
const sql: SqlExecutor = local ? new LocalSqlite(local) : new D1Rest({ apiToken: apiToken!, accountId: accountId!, databaseId: databaseId! });
const store = new WorldStore(sql);
const meta = await store.getMeta();
if (meta.version === 0) {
  console.error('There is no world to export yet.');
  process.exit(1);
}
const out = arg('out') ?? `genesis-backup-v${meta.version}`;
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'world.gns.gz'), gzipSync(await store.loadSnapshot(meta.version), { level: 9 }));
const events = await pageAll(sql, 'events', 'id');
const stats = await pageAll(sql, 'stats', 'version');
writeFileSync(join(out, 'events.json'), JSON.stringify(events));
writeFileSync(join(out, 'stats.json'), JSON.stringify(stats));
writeFileSync(
  join(out, 'manifest.json'),
  JSON.stringify({ exportedAt: new Date().toISOString(), version: meta.version, simTick: meta.simTick, seed: meta.seed, size: meta.size, genesisAt: meta.genesisAt, events: events.length, stats: stats.length }, null, 2),
);
sql.close();
console.log(`Exported world version ${meta.version} to ${out}/ (${events.length} events, ${stats.length} stat rows).`);
