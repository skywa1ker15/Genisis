import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { TICKS_PER_REAL_HOUR, attachBlock, attachDetail, decodeReplay, decodeSnapshot, decodeView, describeOrganism } from '@genesis/engine';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CURRENT_ERA, FileStore, capEvents, fitStats, importFromSql, PACE, runDaily as runAt, thinDays, writeSite, type DayRow, type EventRow } from '../src/github.ts';
import { LocalSqlite } from '../src/sql.ts';
import { runOnce } from '../src/run.ts';
import { encodePng } from '../src/render.ts';

/** These tests count ticks at the original pace, which keeps them short. */
const runDaily = (o: Parameters<typeof runAt>[0]) => runAt({ chance: false, pace: TICKS_PER_REAL_HOUR, ...o });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 1, 4, 17);
const SIZE = 64;
const tmp = () => mkdtempSync(join(tmpdir(), 'genesis-gh-'));
const json = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'));

describe('GitHub runner', () => {
  it('keeps the statistics file small: no kinds long gone, and no more runs than one file can hold', () => {
    const row = (version: number) => ({ version, simTick: version, realTime: version, data: { species: [{ id: 1, population: 5 }, { id: 2, population: 0 }, { id: 3, population: 0 }], census: { deaths: { 3: { predation: 1 } } } } });
    const rows = Array.from({ length: 50 }, (_, k) => row(k + 1));
    const kept = fitStats(rows);
    expect(kept.length).toBe(50);
    expect((kept[0].data as { species: { id: number }[] }).species.map((s) => s.id)).toEqual([1, 3]);
    const few = fitStats(rows, 1000);
    expect(few.length).toBeLessThan(10);
    expect(few.at(-1)!.version).toBe(50);
  });

  it('takes up a new pace from the last tick lived, without a jump or a change to earlier dates', () => {
    const state = mkdtempSync(join(tmpdir(), 'genesis-pace-'));
    runDaily({ state, now: T0, seed: 7, size: SIZE });
    runDaily({ state, now: T0 + 2 * HOUR });
    // Worlds saved before the pace could change carry no clock.
    const old = JSON.parse(readFileSync(join(state, 'meta.json'), 'utf8'));
    delete old.clock;
    writeFileSync(join(state, 'meta.json'), JSON.stringify(old));
    const events = readFileSync(join(state, 'events.json'), 'utf8');

    expect(PACE).toBe(10 * TICKS_PER_REAL_HOUR); // ten world years per real day
    const r = runAt({ state, now: T0 + 3 * HOUR });
    expect(r.ticks).toBe(PACE); // one real hour at the new pace, not three
    const meta = JSON.parse(readFileSync(join(state, 'meta.json'), 'utf8'));
    expect(meta.clock).toEqual({ tick: 2 * TICKS_PER_REAL_HOUR, at: T0 + 2 * HOUR, rate: PACE });
    expect(runAt({ state, now: T0 + 3.5 * HOUR }).ticks).toBe(PACE / 2);

    const before = JSON.parse(events) as EventRow[];
    const after = JSON.parse(readFileSync(join(state, 'events.json'), 'utf8')) as EventRow[];
    expect(after.slice(0, before.length)).toEqual(before);
    const years = JSON.parse(readFileSync(join(state, 'history/index.json'), 'utf8')).years as { file: string }[];
    const days = years.flatMap((y) => (JSON.parse(gunzipSync(readFileSync(join(state, 'history', y.file))).toString()) as { days: { tick: number; at: number }[] }).days);
    for (const d of days) {
      const t = d.tick <= 1200 ? T0 + d.tick * 6000 : T0 + 2 * HOUR + (d.tick - 1200) * 600;
      expect(d.at).toBe(t);
    }
    expect(days.at(-1)!.at).toBeLessThanOrEqual(T0 + 3.5 * HOUR);
  }, 60_000);

  it('creates the world, then advances it one world year per real day, drawing each day', () => {
    const state = tmp();
    const g = runDaily({ state, now: T0, seed: 7, size: SIZE });
    expect(g.status).toBe('genesis');
    expect(existsSync(join(state, 'days/2026-12-01.png'))).toBe(true);

    const r = runDaily({ state, now: T0 + DAY });
    expect(r.status).toBe('committed');
    expect(r.ticks).toBe(24 * TICKS_PER_REAL_HOUR);
    expect(r.version).toBe(2);
    const meta = json(state, 'meta.json');
    expect(meta.simTick).toBe(24 * TICKS_PER_REAL_HOUR);
    const world = decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(join(state, 'world.gns.gz')))));
    expect(world.tick).toBe(meta.simTick);
    expect(existsSync(join(state, 'previous.gns.gz'))).toBe(true);
    expect(decodeReplay(new Uint8Array(gunzipSync(readFileSync(join(state, 'replay.bin.gz'))))).ticks.at(-1)).toBe(world.tick);

    const days: DayRow[] = json(state, 'days.json');
    expect(days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(days[1].population).toBe(world.life.alive);
    const png = readFileSync(join(state, days[1].image!));
    expect(png.subarray(1, 4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(SIZE);
    const events: EventRow[] = json(state, 'events.json');
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
  });

  it('skips when up to date, and makes up missed days', () => {
    const state = tmp();
    runDaily({ state, now: T0, seed: 3, size: SIZE });
    expect(runDaily({ state, now: T0 + 60_000 }).status).toBe('skipped');
    const r = runDaily({ state, now: T0 + 2 * DAY });
    expect(r.ticks).toBe(48 * TICKS_PER_REAL_HOUR);
    expect(r.missedRuns).toBe(1);
  });

  it('recovers from a damaged checkpoint using the previous one', () => {
    const state = tmp();
    runDaily({ state, now: T0, seed: 5, size: SIZE });
    runDaily({ state, now: T0 + HOUR });
    writeFileSync(join(state, 'world.gns.gz'), 'not a checkpoint');
    const r = runDaily({ state, now: T0 + 2 * HOUR });
    expect(r.status).toBe('committed');
    expect(json(state, 'events.json').some((e: EventRow) => e.type === 'recovery')).toBe(true);
  });

  it('publishes static data the viewer can verify', () => {
    const state = tmp();
    const site = tmp();
    runDaily({ state, now: T0, seed: 9, size: SIZE });
    runDaily({ state, now: T0 + HOUR });
    writeSite(state, site);
    const head = json(site, 'head.json');
    const gz = readFileSync(join(site, 'view.bin.gz'));
    expect(createHash('sha256').update(gz).digest('hex')).toBe(head.sha256);
    const world = decodeView(new Uint8Array(gunzipSync(gz)));
    const live = decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(join(state, 'world.gns.gz')))));
    expect(world.tick).toBe(live.tick);
    expect(attachDetail(world, new Uint8Array(gunzipSync(readFileSync(join(site, 'detail.bin.gz')))))).toBe(true);
    for (let k = 0; k < head.pieces.blocks; k++) expect(attachBlock(world, new Uint8Array(gunzipSync(readFileSync(join(site, `life/${k}.bin.gz`)))))).toBe(true);
    const who = live.life.id.findIndex((id) => id > 0);
    expect(describeOrganism(world, who)).toEqual(describeOrganism(live, who));
    expect(head.replay.frames).toBeGreaterThan(0);
    expect(createHash('sha256').update(readFileSync(join(site, 'replay.bin.gz'))).digest('hex')).toBe(head.replay.sha256);
    const events: EventRow[] = json(site, 'events.json');
    expect(events[0].id).toBeGreaterThan(events[events.length - 1].id); // newest first
    expect(existsSync(join(site, 'days/2026-12-01.png'))).toBe(true);
    expect(new FileStore(state).meta()!.version).toBe(head.version);
  });

  it('carries over a world kept by the older SQL runner, keeping its clock and history', async () => {
    const dir = fileURLToPath(new URL('../../../migrations', import.meta.url));
    const sql = new LocalSqlite(':memory:', readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => join(dir, f)));
    await runOnce({ sql, runId: 'r0', now: () => T0, seed: 11, size: SIZE });
    await runOnce({ sql, runId: 'r1', now: () => T0 + HOUR });
    const before = Number((await sql.query('SELECT COUNT(*) AS c FROM events')).rows[0].c);
    const state = tmp();
    expect(await importFromSql(sql, state, () => {})).toBe(true);
    const meta = json(state, 'meta.json');
    expect(meta).toMatchObject({ seed: 11, size: SIZE, genesisAt: T0, version: 2, simTick: TICKS_PER_REAL_HOUR });
    expect(json(state, 'events.json')).toHaveLength(before);
    // The SQL world was the first-era island: the next run archives it and raises the current one, keeping the history.
    const r = runDaily({ state, now: T0 + 2 * HOUR, size: SIZE });
    expect(r).toMatchObject({ status: 'genesis', version: 3 });
    expect(existsSync(join(state, 'archive/era1-world.gns.gz'))).toBe(true);
    const after = json(state, 'meta.json');
    expect(after).toMatchObject({ era: CURRENT_ERA, eraStartedAt: T0 + 2 * HOUR, simTick: 0, version: 3 });
    const events = json(state, 'events.json') as EventRow[];
    expect(events.length).toBeGreaterThan(before);
    expect(events.some((e) => e.type === 'new_era')).toBe(true);
    const ids = events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    // …and from then on it runs on as normal.
    const r2 = runDaily({ state, now: T0 + 3 * HOUR });
    expect(r2).toMatchObject({ status: 'committed', version: 4, ticks: TICKS_PER_REAL_HOUR, simTick: TICKS_PER_REAL_HOUR });
  });

  it('caps the chronicle, dropping routine events first', () => {
    const ev = (id: number, significance: number) => ({ id, significance }) as EventRow;
    const kept = capEvents([ev(1, 5), ev(2, 1), ev(3, 2), ev(4, 1), ev(5, 3)], 3);
    expect(kept.map((e) => e.id)).toEqual([1, 3, 5]);
  });

  it('thins old daily pictures to one a week', () => {
    const days = Array.from({ length: 30 }, (_, k) => ({ image: `days/${k}.png` }) as DayRow);
    const removed = thinDays(days, 10);
    expect(removed).toHaveLength(20 - 3); // days 0, 7 and 14 are kept
    expect(days.slice(20).every((d) => d.image)).toBe(true);
  });

  it('encodes valid PNGs', () => {
    const png = encodePng(2, 1, new Uint8Array([255, 0, 0, 0, 0, 255]));
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  });
});
