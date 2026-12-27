import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEATH_NAMES, FLOW_CELLS, createWorld, newWatch, step } from '@genesis/engine';
import { runDaily, writeSite } from '../src/github.ts';
import { READING_COLUMNS, observatoryFile, type ObservatoryFile } from '../src/site-extras.ts';

const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

describe('observatory.json', () => {
  it('is published with the site, with maps that match the living world', () => {
    const state = mkdtempSync(join(tmpdir(), 'genesis-obs-'));
    const site = mkdtempSync(join(tmpdir(), 'genesis-obs-site-'));
    runDaily({ state, now: Date.UTC(2026, 11, 1), seed: 11, size: 64, chance: false });
    runDaily({ state, now: Date.UTC(2026, 11, 1, 2), chance: false });
    writeSite(state, site);
    const f = JSON.parse(readFileSync(join(site, 'observatory.json'), 'utf8')) as ObservatoryFile;
    const species = JSON.parse(readFileSync(join(site, 'species.json'), 'utf8')) as { tick: number; species: { population: number }[] };
    const alive = species.species.reduce((a, s) => a + s.population, 0);
    expect(f.tick).toBe(species.tick);
    expect(f.maps.side).toBe(64);
    for (const k of ['habitat', 'vegetation', 'moisture', 'soil', 'animals'] as const) expect(bytes(f.maps[k])).toHaveLength(64 * 64);
    expect(bytes(f.maps.animals).reduce((a, n) => a + n, 0)).toBe(alive);
    expect(f.acts.reduce((a, [, n]) => a + n, 0)).toBe(alive);
  });

  it('keeps the largest links and crossings, says how many there were in all, and stays small', () => {
    const world = createWorld(5, 128);
    step(world, 1);
    const living = world.species[0].id;
    world.watch = {
      ...newWatch(),
      web: Array.from({ length: 5000 }, (_, k): [number, number, number] => [k % 70, k >> 6, k + 1]),
      flows: Array.from({ length: 5000 }, (_, k): [number, number, number, number] => [k % 4, (k + 1) % 4, k, k + 1]),
      flowSide: 128 / FLOW_CELLS,
      readings: [[living, Array.from({ length: 200 }, (_, k) => ({ tick: k * 1440, pop: 9, births: 1, deaths: DEATH_NAMES.map(() => 1), energy: 0.51234, plants: 80.4, x: 3, y: 4, moved: 0.25 }))], [999_999, []]],
    };
    const f = observatoryFile(world);
    const all = (5000 * 5001) / 2;
    expect(f.web.total).toBe(all);
    expect(f.web.links[0][2]).toBe(5000);
    expect(f.web.links.length).toBeLessThan(5000);
    expect(f.flows.total).toBe(all);
    expect(Object.keys(f.regions).sort()).toEqual(['0', '1', '2', '3']);
    // Only the living have readings, the latest ones, one number per column and cause of death.
    expect(f.readings.map(([sp]) => sp)).toEqual([living]);
    expect(f.readings[0][1].at(-1)).toHaveLength(READING_COLUMNS.length + DEATH_NAMES.length);
    expect(f.readings[0][1].at(-1)![0]).toBe(199 * 1440);
    expect(JSON.stringify(f).length).toBeLessThan(400_000);
  });
});
