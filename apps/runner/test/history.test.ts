import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { TICKS_PER_DAY, TICKS_PER_REAL_HOUR, type DayRecord } from '@genesis/engine';
import { CURRENT_ERA, runDaily as runAt, writeSite } from '../src/github.ts';
import { HistoryStore, type HistoryIndex } from '../src/history.ts';

/** These tests count ticks at the original pace, which keeps them short. */
const runDaily = (o: Parameters<typeof runAt>[0]) => runAt({ chance: false, pace: TICKS_PER_REAL_HOUR, ...o });

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 4, 17);
const SIZE = 64;
const tmp = () => mkdtempSync(join(tmpdir(), 'genesis-hist-'));
const json = (dir: string, f: string) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const chunk = (dir: string, f: string): DayRecord[] => JSON.parse(gunzipSync(readFileSync(join(dir, 'history', f))).toString('utf8')).days;

describe('daily history', () => {
  it('records every simulated day with its full state, and carries an unfinished day into the next run', () => {
    const state = tmp();
    runDaily({ state, now: T0, seed: 11, size: SIZE });
    // 5 real hours = 3000 ticks = 20 whole days and 120 ticks of day 21.
    runDaily({ state, now: T0 + 5 * HOUR });
    const index: HistoryIndex = json(state, 'history/index.json');
    expect(index.lastDay).toBe(20);
    expect(index.years).toHaveLength(1);
    expect(index.years[0]).toMatchObject({ era: CURRENT_ERA, year: 1, records: 20, first: 1, last: 20, daily: true });
    const days = chunk(state, index.years[0].file);
    expect(days.map((d) => d.day)).toEqual(Array.from({ length: 20 }, (_, k) => k + 1));
    for (const d of days) {
      expect(d.tick).toBe(d.day * TICKS_PER_DAY);
      expect(d.span).toBe(1);
      expect(d.pop).toBe(d.species.reduce((a, s) => a + s.pop, 0));
      expect(d.births).toBe(d.species.reduce((a, s) => a + s.births, 0));
      expect(d.deaths).toBe(Object.values(d.causes).reduce((a, n) => a + n, 0));
      expect(d.diet.reduce((a, n) => a + n, 0)).toBe(d.pop);
      expect(d.land.biomes.reduce((a, n) => a + n, 0)).toBe(SIZE * SIZE);
      expect(d.veg.cover).toBeGreaterThanOrEqual(0);
      expect(d.species.every((s) => s.genes.length > 0 && (s.pop === 0 || (s.range ?? 0) > 0))).toBe(true);
    }
    // Population follows from births and deaths, day after day.
    for (let k = 1; k < days.length; k++) expect(days[k].pop).toBe(days[k - 1].pop + days[k].births + (days[k].arrived ?? 0) - days[k].deaths);
    // The run's own statistics still count every birth and death of the run.
    const run = json(state, 'stats.json').at(-1).data.census;
    const runBirths = Object.values(run.births as Record<string, number>).reduce((a, n) => a + n, 0);
    const pending = json(state, 'history/pending.json');
    const pendingBirths = (pending.births as [number, number][]).reduce((a, [, n]) => a + n, 0);
    expect(days.reduce((a, d) => a + d.births, 0) + pendingBirths).toBe(runBirths);
    expect(pending.tick).toBe(5 * TICKS_PER_REAL_HOUR);

    // The next run finishes day 21 with the carried counts and never touches days 1–20.
    const before = JSON.stringify(days);
    runDaily({ state, now: T0 + 10 * HOUR });
    const after = chunk(state, index.years[0].file);
    expect(JSON.stringify(after.slice(0, 20))).toBe(before);
    expect(after).toHaveLength(41);
    expect(after[20].partial).toBeUndefined();
    expect(after[20].pop).toBe(after[19].pop + after[20].births - after[20].deaths);
  });

  it('files each year separately, never replaces a day, and publishes the history with the site', () => {
    const state = tmp();
    runDaily({ state, now: T0, seed: 4, size: SIZE });
    runDaily({ state, now: T0 + 30 * HOUR }); // 125 days
    const index: HistoryIndex = json(state, 'history/index.json');
    expect(index.years.map((y) => [y.year, y.records])).toEqual([[1, 100], [2, 25]]);
    const y1 = readFileSync(join(state, 'history', index.years[0].file));
    const all = chunk(state, index.years[0].file);
    expect(index.years[0].births).toBe(all.reduce((a, d) => a + d.births, 0));
    expect(index.years[0].end.pop).toBe(all[99].pop);

    const store = new HistoryStore(join(state, 'history'));
    expect(store.append(CURRENT_ERA, all.slice(0, 10).map((d) => ({ ...d, pop: -1 })), T0)).toBe(0);
    runDaily({ state, now: T0 + 35 * HOUR });
    expect(readFileSync(join(state, 'history', index.years[0].file)).equals(y1)).toBe(true);
    expect(chunk(state, index.years[1].file).map((d) => d.day)).toEqual(Array.from({ length: 45 }, (_, k) => k + 101));

    const site = tmp();
    writeSite(state, site);
    expect(json(site, 'history/index.json').lastDay).toBe(145);
    expect(existsSync(join(site, 'history', index.years[1].file))).toBe(true);
    expect(existsSync(join(site, 'history/pending.json'))).toBe(false);
  });

  it('rebuilds earlier history from run snapshots when daily tracking starts on an existing world', () => {
    const state = tmp();
    runDaily({ state, now: T0, seed: 8, size: SIZE });
    runDaily({ state, now: T0 + 5 * HOUR });
    runDaily({ state, now: T0 + 10 * HOUR });
    rmSync(join(state, 'history'), { recursive: true });
    runDaily({ state, now: T0 + 15 * HOUR });
    const index: HistoryIndex = json(state, 'history/index.json');
    const days = chunk(state, index.years[0].file);
    const snaps = days.filter((d) => d.snap);
    expect(snaps.map((d) => [d.day, d.span])).toEqual([[20, 20], [41, 21]]);
    const runs = json(state, 'stats.json');
    expect(snaps[1].pop).toBe(runs[2].data.population);
    expect(snaps[1].births).toBe(Object.values(runs[2].data.census.births as Record<string, number>).reduce((a, n) => a + n, 0));
    const real = days.filter((d) => !d.snap);
    expect(real[0].day).toBe(42);
    expect(real[0].partial).toBe(true);
    expect(real.at(-1)!.day).toBe(62);
    expect(index.years[0].daily).toBe(false);
  });
});
