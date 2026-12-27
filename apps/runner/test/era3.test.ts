import { beforeAll, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  MS_PER_TICK, TICKS_PER_DAY, TICKS_PER_REAL_HOUR, captureDay, createWorld, decodeSnapshot, drainCensus, drainEvents, encodeSnapshot, newCensus, step,
  type DayRecord,
} from '@genesis/engine';
import { FileStore, runDaily as runAt, type EventRow } from '../src/github.ts';
import { HistoryStore, type HistoryIndex } from '../src/history.ts';

/** These tests count ticks at the original pace, which keeps them short. */
const runDaily = (o: Parameters<typeof runAt>[0]) => runAt({ chance: false, pace: TICKS_PER_REAL_HOUR, ...o });

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 4, 17);
const SIZE = 72;
const tmp = () => mkdtempSync(join(tmpdir(), 'genesis-era3-'));
const json = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const load = (dir: string, f = 'world.gns.gz') => decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(join(dir, f)))));
const chunk = (dir: string, f: string): DayRecord[] => JSON.parse(gunzipSync(readFileSync(join(dir, 'history', f))).toString('utf8')).days;

/** A state directory as the era 2 runner left it: `hours` real hours in, its last day unfinished. */
function era2State(hours: number): string {
  const dir = tmp();
  const store = new FileStore(dir);
  const world = createWorld(17, SIZE);
  const ticks = hours * TICKS_PER_REAL_HOUR;
  const days: DayRecord[] = [];
  let census = newCensus();
  while (world.tick < ticks) {
    step(world, Math.min(ticks - world.tick, TICKS_PER_DAY));
    if (world.tick % TICKS_PER_DAY !== 0) break;
    days.push(captureDay(world, drainCensus(world), [], T0 + world.tick * MS_PER_TICK));
  }
  census = drainCensus(world);
  drainEvents(world);
  const history = new HistoryStore(join(dir, 'history'));
  history.append(2, days, T0, SIZE);
  history.savePending(2, world.tick, census, []);
  const event = (id: number, realTime: number, x: number | null) => ({ id, simTick: 10, realTime, type: 'storm', significance: 2, title: 't', detail: {}, x, y: x, refKind: null, refId: null });
  store.write('events.json', [event(1, T0 - HOUR, 30), event(2, T0 + HOUR, 30), event(3, T0 + HOUR, null)]);
  writeFileSync(join(dir, 'world.gns.gz'), gzipSync(encodeSnapshot(world)));
  store.write('meta.json', { seed: 17, size: SIZE, genesisAt: T0, version: 9, simTick: world.tick, lastRunAt: T0 + hours * HOUR, nextEventId: 4, era: 2, eraStartedAt: T0 });
  return dir;
}

describe('carrying an era 2 island into era 3', () => {
  let state: string;
  let before: string;
  beforeAll(() => {
    before = era2State(5); // 3000 ticks: 20 days and 120 ticks
    state = tmp();
    cpSync(before, state, { recursive: true });
  });

  it('goes straight on with the same clock and creatures, on a larger map', () => {
    const old = load(state);
    const r = runDaily({ state, now: T0 + 8 * HOUR });
    expect(r).toMatchObject({ status: 'committed', version: 10, ticks: 3 * TICKS_PER_REAL_HOUR, simTick: 8 * TICKS_PER_REAL_HOUR });
    expect(json(state, 'meta.json')).toMatchObject({ era: 3, size: 96, genesisAt: T0, eraStartedAt: T0 + 8 * HOUR, simTick: 8 * TICKS_PER_REAL_HOUR });
    const world = load(state);
    expect(world.size).toBe(96);
    expect(world.geo!.base).toEqual({ size: SIZE, ox: 12, oy: 12 });
    expect(world.stat.land.length).toBeGreaterThan(old.stat.land.length * 1.1);
    expect(world.species.slice(0, old.species.length).map((s) => s.id)).toEqual(old.species.map((s) => s.id));
    // The era 2 checkpoint is kept as it was.
    expect(readFileSync(join(state, 'archive/era2-world.gns.gz')).equals(readFileSync(join(before, 'world.gns.gz')))).toBe(true);

    const events = json(state, 'events.json') as EventRow[];
    const news = events.filter((e) => e.type === 'new_era');
    expect(news).toHaveLength(1);
    expect(news[0]).toMatchObject({ simTick: old.tick, significance: 5, detail: { continues: true, era: 3, previousEra: 2 } });
    // Places on this island moved with it; the island before it, and events with no place, are left alone.
    expect(events.slice(0, 3).map((e) => [e.x, e.y])).toEqual([[30, 30], [42, 42], [null, null]]);
    expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
  });

  it('keeps the daily history whole: no day missing, repeated or half counted', () => {
    const index: HistoryIndex = json(state, 'history/index.json');
    expect(index.sizes).toMatchObject({ 2: SIZE, 3: 96 });
    const [a, b] = [2, 3].map((era) => index.years.filter((y) => y.era === era).flatMap((y) => chunk(state, y.file)));
    expect(a.map((d) => d.day)).toEqual(Array.from({ length: 20 }, (_, k) => k + 1));
    expect(b.map((d) => d.day)).toEqual(Array.from({ length: 13 }, (_, k) => k + 21));
    const e2 = index.years.find((y) => y.era === 2)!.file;
    expect(readFileSync(join(state, 'history', e2)).equals(readFileSync(join(before, 'history', e2)))).toBe(true);
    const all = [...a, ...b];
    for (let k = 1; k < all.length; k++) expect(all[k].pop).toBe(all[k - 1].pop + all[k].births + (all[k].arrived ?? 0) - all[k].deaths);
    expect(b[0].partial).toBeUndefined();
    expect(b[0].events.some((e) => e.type === 'new_era')).toBe(true);
  });

  it('can fall back on the previous checkpoint straight after the move', () => {
    const dir = tmp();
    cpSync(state, dir, { recursive: true });
    const whole = tmp();
    cpSync(state, whole, { recursive: true });
    writeFileSync(join(dir, 'world.gns.gz'), 'damaged');
    const r = runDaily({ state: dir, now: T0 + 10 * HOUR });
    expect(r).toMatchObject({ status: 'committed', simTick: 10 * TICKS_PER_REAL_HOUR });
    // Re-lived from the moment of the move, it is the same world.
    runDaily({ state: whole, now: T0 + 10 * HOUR });
    expect(encodeSnapshot(load(dir))).toEqual(encodeSnapshot(load(whole)));
    const days = json(dir, 'history/index.json').years.filter((y: { era: number }) => y.era === 3).flatMap((y: { file: string }) => chunk(dir, y.file)).map((d: DayRecord) => d.day);
    expect(days).toEqual(Array.from({ length: 21 }, (_, k) => k + 21));
  });

  it('moves even when no time is due, and only once', () => {
    const dir = tmp();
    cpSync(before, dir, { recursive: true });
    const r = runDaily({ state: dir, now: T0 + 5 * HOUR });
    expect(r).toMatchObject({ status: 'committed', ticks: 0, simTick: 5 * TICKS_PER_REAL_HOUR });
    expect(json(dir, 'meta.json')).toMatchObject({ era: 3, size: 96 });
    expect(json(dir, 'history/pending.json')).toMatchObject({ era: 3, tick: 5 * TICKS_PER_REAL_HOUR, births: json(before, 'history/pending.json').births });
    runDaily({ state: dir, now: T0 + 8 * HOUR });
    // However the time is split into runs, the island ends up the same.
    expect(encodeSnapshot(load(dir))).toEqual(encodeSnapshot(load(state)));
    expect((json(dir, 'events.json') as EventRow[]).filter((e) => e.type === 'new_era')).toHaveLength(1);
    expect(existsSync(join(dir, 'archive/era3-world.gns.gz'))).toBe(false);
  });

  it('a brand-new world is a growing island from the start', () => {
    const dir = tmp();
    runDaily({ state: dir, now: T0, seed: 3, size: 64 });
    const world = load(dir);
    expect(world.size).toBe(64);
    expect(world.geo!.base.size).toBe(48);
    expect(world.life.alive).toBeGreaterThan(0);
  });
});
