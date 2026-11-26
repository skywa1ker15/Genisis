/**
 * Runner entry point.
 *
 *   Cloud:  CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID in the environment.
 *   Local:  tsx apps/runner/src/main.ts --local .local/world.sqlite [--ticks 600] [--seed 42] [--size 256]
 *
 * Logs are deliberately terse: on a public repository the Actions log is
 * public, so nothing about the contents of the world is printed.
 */
import { appendFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { D1Rest, LocalSqlite, type SqlExecutor } from './sql.ts';
import { runOnce, type RunResult } from './run.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function migrationFiles(): string[] {
  const dir = fileURLToPath(new URL('../../../migrations', import.meta.url));
  return readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(dir, f));
}

async function main(): Promise<void> {
  const local = arg('local');
  let sql: SqlExecutor;
  if (local) {
    sql = new LocalSqlite(local, migrationFiles());
  } else {
    const { CLOUDFLARE_API_TOKEN: apiToken, CLOUDFLARE_ACCOUNT_ID: accountId, D1_DATABASE_ID: databaseId } = process.env;
    if (!apiToken || !accountId || !databaseId) {
      console.error('Missing CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID or D1_DATABASE_ID (or pass --local <file>).');
      process.exit(2);
    }
    sql = new D1Rest({ apiToken, accountId, databaseId });
  }

  const runId = process.env.GITHUB_RUN_ID ? `gh-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT ?? 1}` : `local-${randomUUID()}`;
  const ticks = arg('ticks');
  const seed = arg('seed') ?? process.env.GENESIS_SEED;
  const size = arg('size');

  let result: RunResult | undefined;
  let lastError: unknown;
  // Safe to retry: an attempt either commits atomically or leaves no visible trace.
  for (let attempt = 1; attempt <= 3 && !result; attempt++) {
    try {
      result = await runOnce({
        sql,
        runId: `${runId}${attempt > 1 ? `-r${attempt}` : ''}`,
        trigger: process.env.GITHUB_EVENT_NAME ?? 'local',
        forceTicks: ticks ? Number(ticks) : undefined,
        seed: seed ? Number(seed) : undefined,
        size: size ? Number(size) : undefined,
        log: (m) => console.log(m),
      });
    } catch (e) {
      lastError = e;
      console.error(`Attempt ${attempt} failed: ${(e as Error).message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, 10_000 * attempt));
    }
  }
  sql.close();

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = result
      ? [
          `### GENESIS run: ${result.status}`,
          `- World version: ${result.version}`,
          `- Ticks simulated: ${result.ticks} (${result.simMs} ms)`,
          `- Missed runs caught up: ${result.missedRuns}`,
          `- Checkpoint size: ${result.gzBytes} bytes`,
        ]
      : [`### GENESIS run: FAILED`, `- ${(lastError as Error)?.message ?? 'unknown error'}`];
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  }
  if (!result) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
