import { describe, expect, it } from 'vitest';
import {
  BIOMES, TICKS_PER_DAY, TICKS_PER_YEAR, Water, computeStats, createWorld, decodeSnapshot, describeCell,
  drainEvents, encodeSnapshot, formatWorldDate, generateStaticWorld, step, worldDate,
} from '../src/index.ts';

const hashBytes = (b: Uint8Array) => { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619); return h >>> 0; };

describe('world generation', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = generateStaticWorld(42, 96);
    const b = generateStaticWorld(42, 96);
    const c = generateStaticWorld(43, 96);
    expect(hashBytes(new Uint8Array(a.height.buffer))).toBe(hashBytes(new Uint8Array(b.height.buffer)));
    expect(hashBytes(new Uint8Array(a.height.buffer))).not.toBe(hashBytes(new Uint8Array(c.height.buffer)));
  });
  it('produces oceans, land, lakes or rivers, mountains and a range of biomes', () => {
    const w = createWorld(7, 192);
    const s = computeStats(w);
    const n = 192 * 192;
    const ocean = s.biomes['Ocean'] / n;
    expect(ocean).toBeGreaterThan(0.3);
    expect(ocean).toBeLessThan(0.55);
    expect(s.biomes['River']).toBeGreaterThan(0);
    let maxH = 0; for (const h of w.stat.height) maxH = Math.max(maxH, h);
    expect(maxH).toBeGreaterThan(0.85);
    const present = BIOMES.filter((b) => s.biomes[b] > 0);
    expect(present.length).toBeGreaterThanOrEqual(8);
    // The border of the map is always ocean, so nothing can walk off the world.
    for (let x = 0; x < 192; x++) expect(w.stat.water[x]).toBe(Water.Ocean);
  });
});

describe('time', () => {
  it('maps ticks to the world calendar', () => {
    expect(formatWorldDate(0)).toBe('Year 1, Day 1 (Spring) 00:00');
    expect(worldDate(TICKS_PER_YEAR).year).toBe(2);
    expect(worldDate(TICKS_PER_DAY * 30 + 73).season).toBe('Summer');
  });
});

describe('simulation', () => {
  it('is deterministic and resumes exactly from a snapshot', () => {
    const a = createWorld(99, 96);
    step(a, 900);
    const snap = encodeSnapshot(a);
    const b = decodeSnapshot(snap);
    step(a, 900);
    step(b, 900);
    expect(hashBytes(encodeSnapshot(b))).toBe(hashBytes(encodeSnapshot(a)));
    // …and an uninterrupted run gives the same world as the interrupted one.
    const c = createWorld(99, 96);
    step(c, 1800);
    expect(hashBytes(encodeSnapshot(c))).toBe(hashBytes(encodeSnapshot(a)));
  });
  it('rejects corrupt snapshots', () => {
    const snap = encodeSnapshot(createWorld(5, 64));
    expect(() => decodeSnapshot(snap.subarray(0, snap.length - 10))).toThrow();
    const bad = snap.slice(); bad[0] = 0;
    expect(() => decodeSnapshot(bad)).toThrow();
  });
  it('records calendar events and keeps fields in range over two years', () => {
    const w = createWorld(3, 96);
    const before = computeStats(w);
    step(w, TICKS_PER_YEAR * 2);
    const ev = drainEvents(w);
    expect(ev.filter((e) => e.type === 'season').length).toBe(8);
    expect(ev.filter((e) => e.type === 'new_year').length).toBe(2);
    expect(ev[0].type).toBe('genesis');
    for (const e of ev) { expect(e.tick).toBeLessThanOrEqual(w.tick); expect(e.significance).toBeGreaterThanOrEqual(1); }
    const after = computeStats(w);
    expect(after.vegCover).toBeGreaterThan(0.15);
    expect(after.vegCover).toBeLessThan(0.98);
    expect(Math.abs(after.meanMoisture - before.meanMoisture)).toBeLessThan(80);
  });
  it('destroyed vegetation does not reappear without living neighbours', () => {
    const w = createWorld(11, 64);
    w.lifeSeeded = true; // plants alone: no animals to carry seeds in
    // Sterilise a block and a lone cell inside it.
    for (let y = 20; y < 44; y++) for (let x = 20; x < 44; x++) w.vegetation[y * 64 + x] = 0;
    step(w, TICKS_PER_DAY * 3);
    // After three days the centre of the cleared block is still bare.
    for (let y = 28; y < 36; y++) for (let x = 28; x < 36; x++) expect(w.vegetation[y * 64 + x]).toBe(0);
  });
  it('describes cells for the inspector', () => {
    const w = createWorld(7, 96);
    const c = describeCell(w, 48, 48);
    expect(BIOMES).toContain(c.biome);
    expect(c.region.length).toBeGreaterThan(3);
  });
});
