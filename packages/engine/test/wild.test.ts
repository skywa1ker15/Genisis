import { describe, expect, it } from 'vitest';
import { CUSTOMS, GENES, INSTINCTS, Instinct, STRIKES, TICKS_PER_DAY, WAYS, createWorld, customsDaily, decodeSnapshot, describeCustom, describeFx, dice, drawFx, driftDaily, encodeSnapshot, habit, inheritInstincts, invent, step, type World } from '../src/index.ts';

const born = (seed: number, size = 192): World => {
  const w = createWorld(seed, size);
  step(w, 1);
  return w;
};
const first = (w: World) => { let s = 0; while (!w.life.id[s]) s++; return s; };

describe('the world’s own dice', () => {
  it('lets every rate go its own way, within bounds, differently in every world', () => {
    const runs = [1, 2].map((seed) => {
      const w = born(seed);
      for (let d = 0; d < 2000; d++) driftDaily(w);
      return STRIKES.map((k) => dice(w).odds[k]);
    });
    for (const r of runs) {
      expect(Math.max(...r) - Math.min(...r)).toBeGreaterThan(0.5);
      for (const v of r) expect(v).toBeGreaterThanOrEqual(-3), expect(v).toBeLessThanOrEqual(2.3);
    }
    expect(runs[0]).not.toEqual(runs[1]);
  });
  it('draws anomalies that are not alike, and can say what each does', () => {
    const w = born(3);
    const all = Array.from({ length: 40 }, () => drawFx(w.rng));
    expect(new Set(all.map((f) => JSON.stringify(f))).size).toBe(40);
    for (const f of all) expect(describeFx(f).length).toBeGreaterThan(5), expect(describeFx(f)).not.toMatch(/undefined|, $|and $/);
  });
});

describe('instincts', () => {
  it('come from either parent, with errors', () => {
    const w = born(4);
    const L = w.life;
    const m = first(w);
    L.instinct.fill(100, m * INSTINCTS, (m + 1) * INSTINCTS);
    L.sireInstinct.fill(150, m * INSTINCTS, (m + 1) * INSTINCTS);
    const seen = new Set<number>();
    const s = L.alloc();
    L.genome.set(L.genome.subarray(m * GENES, (m + 1) * GENES), s * GENES);
    for (let n = 0; n < 200; n++) {
      inheritInstincts(w, s, m, 1);
      for (let k = 0; k < INSTINCTS; k++) seen.add(L.instinct[s * INSTINCTS + k]);
    }
    expect(seen.has(100) && seen.has(150)).toBe(true);
    expect(seen.size).toBeGreaterThan(10);
  });
  it('decide which bodies turn to killing', () => {
    const w = born(5);
    const L = w.life;
    const s = Array.from({ length: L.count }, (_, k) => k).find((k) => L.id[k] && L.meatEff[k] > 0.3 && L.meatEff[k] < 0.6)!;
    L.instinct[s * INSTINCTS + Instinct.Kill] = 0;
    L.derive(s);
    expect(L.hunts[s]).toBe(0);
    L.instinct[s * INSTINCTS + Instinct.Kill] = 255;
    L.derive(s);
    expect(L.hunts[s]).toBe(1);
  });
});

describe('customs', () => {
  it('are invented, kept, counted and forgotten', () => {
    const w = born(6);
    const s = first(w);
    invent(w, s);
    const k = w.life.custom[s * CUSTOMS];
    const c = w.customs.live[k]!;
    expect(c.fx).toHaveLength(WAYS);
    expect(c.fx.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0.36);
    expect(describeCustom(c)).not.toMatch(/undefined/);
    c.where = 0;
    expect(habit(w, s, 0, 0)).toBeCloseTo(c.fx[0]);
    w.life.custom[s * CUSTOMS] = 0;
    customsDaily(w);
    expect(w.customs.live[k]).toBeNull();
  });
});

describe('a wild world', () => {
  it('carries on exactly from a checkpoint', () => {
    const a = born(7);
    for (let s = 0; s < a.life.count; s += 3) if (a.life.id[s]) invent(a, s);
    step(a, TICKS_PER_DAY * 6 + 40);
    const b = decodeSnapshot(encodeSnapshot(a));
    step(a, TICKS_PER_DAY * 3);
    step(b, TICKS_PER_DAY * 3);
    expect(Buffer.from(encodeSnapshot(b)).equals(Buffer.from(encodeSnapshot(a)))).toBe(true);
    expect(a.customs.live.some((c) => c && c.taught > 0)).toBe(true);
  });
});
