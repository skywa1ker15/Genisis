import { describe, expect, it } from 'vitest';
import {
  Life, SEA_LEVEL, TICKS_PER_DAY, Water, createWorld, decodeSnapshot, encodeSnapshot, expandWorld, foldForms, generateStaticWorld,
  geologyDaily, seaDue, step, widenMap, ReplayRecorder, decodeReplay, type StaticWorld, type World,
} from '../src/index.ts';

const hashBytes = (b: Uint8Array) => { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619); return h >>> 0; };
const hash = (a: { buffer: ArrayBufferLike; byteOffset: number; byteLength: number }) => hashBytes(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const terrain = (s: StaticWorld) => [s.height, s.waterLevel, s.water, s.river, s.slope, s.rainBase, s.baseTemp, s.waterProx, s.land, s.waterDist, s.volcanic, s.shallow].map(hash);

/** A living world moved onto a larger map. */
const grown = (seed = 21, from = 96, to = 128, ticks = 200): World => {
  const w = createWorld(seed, from);
  step(w, ticks);
  return expandWorld(w, to);
};
const borderIsSea = (s: StaticWorld) => {
  for (let k = 0; k < s.size; k++) for (const i of [k, (s.size - 1) * s.size + k, k * s.size, k * s.size + s.size - 1]) if (s.water[i] !== Water.Ocean) return false;
  return true;
};

describe('growing island', () => {
  it('leaves the terrain of older worlds exactly as it was', () => {
    expect(terrain(generateStaticWorld(42, 96))).toEqual(GOLDEN);
  });

  it('carries a living world onto a larger map without losing anything', () => {
    const w = createWorld(21, 96);
    step(w, 200);
    const old = w.stat;
    const L = w.life;
    const at = Array.from({ length: L.count }, (_, s) => [L.id[s], L.x[s], L.y[s], L.memX[s], L.memY[s], L.species[s]]);
    const veg = w.vegetation;
    const [tick, alive, rng] = [w.tick, L.alive, w.rng.state()];
    expandWorld(w, 128);
    expect([w.size, w.tick, w.life.alive]).toEqual([128, tick, alive]);
    expect(w.rng.state()).toEqual(rng);
    const { ox, oy } = w.geo!.base;
    expect([ox, oy]).toEqual([16, 16]);
    let moved = 0;
    at.forEach(([id, x, y, mx, my, sp], s) => {
      expect([L.id[s], L.species[s]]).toEqual([id, sp]);
      if (!id) return;
      if (Math.abs(L.x[s] - x - ox) + Math.abs(L.y[s] - y - oy) > 0.01) moved++; // only where the ground beneath it went under
      expect([L.memX[s], L.memY[s]]).toEqual(mx ? [mx + ox, my + oy] : [0, 0]);
      expect([Water.Land, Water.River]).toContain(w.stat.water[(L.y[s] | 0) * 128 + (L.x[s] | 0)]);
    });
    expect(moved).toBeLessThan(alive * 0.02);
    // More land, the sea still all round, and the founding country hardly touched.
    expect(w.stat.land.length).toBeGreaterThan(old.land.length * 1.15);
    expect(w.stat.land.length).toBeLessThan(old.land.length * 1.45);
    expect(w.geo).toMatchObject({ foundedLand: old.land.length, landCells: w.stat.land.length });
    expect(borderIsSea(w.stat)).toBe(true);
    let same = 0;
    let kept = 0;
    for (const i of old.land) {
      const x = i % 96;
      const j = ((i - x) / 96 + oy) * 128 + x + ox;
      if (Math.abs(w.stat.height[j] - old.height[i]) < 1e-6) {
        same++;
        expect(w.stat.baseTemp[j]).toBeCloseTo(old.baseTemp[i], 4);
        expect(w.stat.rainBase[j]).toBeCloseTo(old.rainBase[i], 4);
      }
      if (w.vegetation[j] === veg[i]) kept++;
    }
    expect(same / old.land.length).toBeGreaterThan(0.75);
    expect(kept / old.land.length).toBeGreaterThan(0.9);
  });

  it('resumes exactly, whatever stage the ground is at', () => {
    const w = grown();
    step(w, TICKS_PER_DAY * 7 + 31); // between two rebuilds
    const copy = decodeSnapshot(encodeSnapshot(w));
    expect(terrain(copy.stat)).toEqual(terrain(w.stat));
    const [a, b] = [w, copy].map((v) => {
      step(v, TICKS_PER_DAY * 12);
      return v;
    });
    expect(a.geo!.revision).toBeGreaterThan(2);
    expect(b.geo).toEqual(a.geo);
    expect(hashBytes(encodeSnapshot(b))).toBe(hashBytes(encodeSnapshot(a)));
    expect(terrain(b.stat)).toEqual(terrain(a.stat));
  });

  it('folds finished landforms away without moving the ground', () => {
    const w = grown();
    const before = terrain(w.stat);
    const count = w.geo!.forms.length;
    foldForms(w.geo!, w.seed, w.size, 5);
    expect(w.geo!.forms.length).toBeLessThan(count);
    expect(terrain(generateStaticWorld(w.seed, w.size, w.geo))).toEqual(before);
  });

  it('gets creatures, fires and carcasses off ground that sinks', () => {
    const w = grown();
    // Set fire to the new shores and crowd them, then take away what holds them up.
    const { size: from, ox, oy } = w.geo!.base;
    const founding = generateStaticWorld(w.seed, from).height;
    const wasSea = (i: number) => {
      const x = (i % 128) - ox;
      const y = Math.floor(i / 128) - oy;
      return x < 0 || y < 0 || x >= from || y >= from || founding[y * from + x] <= SEA_LEVEL - 0.1;
    };
    const fresh = [...w.stat.land].filter((i) => w.stat.water[i] === Water.Land && wasSea(i)).slice(0, 40);
    expect(fresh.length).toBeGreaterThan(20);
    const alive = w.life.alive;
    w.fires.push({ id: 9999, startTick: w.tick, ox: 1, oy: 1, burned: 0, active: fresh.length });
    fresh.forEach((i, k) => {
      w.vegetation[i] = 200;
      w.carrion[i] = 50;
      w.burnFlag[i] = 1;
      w.burnCells.push(i);
      w.burnFire.push(9999);
      let s = k;
      while (w.life.id[s] === 0) s++;
      w.life.x[s] = (i % 128) + 0.5;
      w.life.y[s] = Math.floor(i / 128) + 0.5;
    });
    w.geo!.forms = [];
    w.tick = TICKS_PER_DAY * 5;
    geologyDaily(w);
    const sunk = fresh.filter((i) => w.stat.water[i] === Water.Ocean);
    expect(sunk.length).toBeGreaterThan(10);
    for (const i of sunk) expect([w.vegetation[i], w.carrion[i], w.soil[i]]).toEqual([0, 0, 0]);
    expect(w.life.alive).toBe(alive);
    for (let s = 0; s < w.life.count; s++) {
      if (w.life.id[s]) expect([Water.Land, Water.River]).toContain(w.stat.water[(w.life.y[s] | 0) * 128 + (w.life.x[s] | 0)]);
    }
    step(w, 12);
    expect(w.burnCells.some((i) => w.stat.water[i] !== Water.Land)).toBe(false);
  });

  it('keeps growing for years, with news of it, but never reaches the edge of the map', () => {
    const w = createWorld(5, 96);
    w.life = new Life();
    expandWorld(w, 128);
    const start = w.geo!.landCells;
    const land = [start];
    const seen = new Set<string>();
    for (let year = 0; year < 12; year++) {
      for (let d = 0; d < 100; d++) {
        w.tick += TICKS_PER_DAY;
        geologyDaily(w);
      }
      land.push(w.geo!.landCells);
      const news = w.events.filter((e) => e.type === 'land_growth');
      expect(news.length).toBeLessThanOrEqual(4);
      for (const e of news) expect(e.detail).toMatchObject({ gained: expect.any(Number), total: expect.any(Number), kind: expect.any(String) });
      for (const e of w.events) seen.add(e.type);
      w.events = [];
      expect(borderIsSea(w.stat)).toBe(true);
      expect(w.geo!.forms.length).toBeLessThanOrEqual(140);
    }
    expect(land[12]).toBeGreaterThan(start * 1.1);
    expect(land[12]).toBeLessThan(128 * 128 * 0.75);
    expect(seen.has('land_growth')).toBe(true);
    expect(seen.has('islet')).toBe(true);
  });

  it('widens the sea around the island without disturbing anything on it', () => {
    const w = grown();
    const m = 8;
    const twin = decodeSnapshot(encodeSnapshot(w));
    const [old, alive, land] = [w.stat, w.life.alive, w.stat.land.length];
    widenMap(w, m);
    expect([w.size, w.life.alive, w.geo!.base.ox]).toEqual([144, alive, twin.geo!.base.ox + m]);
    expect(borderIsSea(w.stat)).toBe(true);
    let changed = 0;
    for (const i of old.land) if (w.stat.water[(Math.floor(i / 128) + m) * 144 + (i % 128) + m] !== old.water[i]) changed++;
    expect(changed / land).toBeLessThan(0.005);
    expect(Math.abs(w.stat.land.length - land) / land).toBeLessThan(0.01); // no coast springs up at once
    let moved = 0;
    for (let s = 0; s < w.life.count; s++) if (w.life.id[s] && Math.abs(w.life.x[s] - twin.life.x[s] - m) > 0.01) moved++;
    expect(moved / alive).toBeLessThan(0.01);

    // A widened world saves, resumes and goes on exactly like any other.
    const again = decodeSnapshot(encodeSnapshot(w));
    expect(terrain(again.stat)).toEqual(terrain(w.stat));
    step(w, TICKS_PER_DAY * 11);
    step(again, TICKS_PER_DAY * 11);
    expect(hashBytes(encodeSnapshot(again))).toBe(hashBytes(encodeSnapshot(w)));
  }, 60_000);

  it('asks for more sea once land covers half the map, however large it already is', () => {
    const w = grown();
    const full = { ...w, stat: { ...w.stat, land: new Uint32Array(Math.ceil(128 * 128 * 0.6)) } } as unknown as World;
    const m = seaDue(full);
    expect(m).toBeGreaterThan(0);
    expect(full.stat.land.length / (128 + 2 * m) ** 2).toBeLessThan(0.5);
    expect(seaDue({ ...w, stat: { ...w.stat, land: new Uint32Array(100) } } as unknown as World)).toBe(0);
  });

  it('records positions on maps wider than 1,024 cells and kinds past number 65,535', () => {
    const w = grown();
    const s = w.life.id.findIndex((id) => id !== 0);
    w.life.species[s] = 70_001;
    w.life.sireSp[s] = 70_002;
    const kept = decodeSnapshot(encodeSnapshot(w));
    expect([kept.life.species[s], kept.life.sireSp[s]]).toEqual([70_001, 70_002]);
    w.life.x[s] = 2900.5;
    const wide = { ...w, size: 3000, tick: 5 } as World;
    const rec = new ReplayRecorder();
    // Only what the recorder itself reads: where it stands does not matter to the format.
    wide.stat = { ...w.stat, water: new Uint8Array(3000 * 3000) } as StaticWorld;
    rec.capture(wide);
    const r = decodeReplay(rec.encode());
    expect(r.looks.find((l) => l.slot === s)!.species).toBe(70_001);
    expect(r.x[0][s] / r.scale).toBeCloseTo(2900.5, 1);
  });
});

/** Terrain of seed 42 at 96 cells, from before islands could grow. */
const GOLDEN = [723032514, 3791083147, 1905854688, 1451622026, 885761726, 881283042, 3993746905, 3559332618, 3763441771, 876354752, 2463659911, 596633228];
