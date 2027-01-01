import { describe, expect, it } from 'vitest';
import {
  GENES, PAGE, REPLAY_ACT, REPLAY_EMPTY, ReplayReader, ReplayRecorder, Water, attachBlock, attachDetail, attachLedger, biomeAt, blockCount, createWorld, decodeReplay, decodeView, describeCell, describeMind, describeOrganism,
  encodeBlock, encodeDetail, encodeLedger, encodeView, recordingOf, speciesStats, step, type World,
} from '../src/index.ts';

function grown(): { world: World; rec: ReplayRecorder } {
  const world = createWorld(42, 128);
  const rec = new ReplayRecorder(8, 5);
  step(world, 300, rec.capture);
  return { world, rec };
}
const { world, rec } = grown();

describe('the world in pieces', () => {
  it('draws the same land from the small file', () => {
    const v = decodeView(encodeView(world));
    expect([v.tick, v.size, v.life.alive, v.pieces!.detail]).toEqual([world.tick, world.size, world.life.alive, false]);
    expect(v.stat.water).toEqual(world.stat.water);
    expect(Array.from(v.stat.land)).toEqual(Array.from(world.stat.land));
    expect(Array.from(v.stat.shallow).length / world.stat.shallow.length).toBeCloseTo(1, 1);
    let same = 0;
    for (let i = 0; i < world.stat.height.length; i++) {
      if (biomeAt(v, i) === biomeAt(world, i)) same++;
      if (world.stat.water[i] === Water.Ocean) continue;
      expect(Math.abs(v.stat.height[i] - world.stat.height[i])).toBeLessThan(1e-4);
      expect(Math.abs(v.stat.slope[i] - world.stat.slope[i])).toBeLessThan(0.02);
    }
    expect(same / world.stat.height.length).toBeGreaterThan(0.96);
  });

  it('tells exactly the same story once the rest is fetched', () => {
    const v = decodeView(encodeView(world));
    expect(attachDetail(v, encodeDetail(world))).toBe(true);
    expect(v.vegetation).toEqual(world.vegetation);
    expect(v.soil).toEqual(world.soil);
    expect(speciesStats(v)).toEqual(speciesStats(world));
    for (const i of [500, 5000, 9000]) {
      const [a, b] = [describeCell(v, i % 128, i >> 7), describeCell(world, i % 128, i >> 7)];
      expect(Math.abs(a.elevationM - b.elevationM)).toBeLessThanOrEqual(1); // kept to a tenth of a metre, then rounded
      expect(Math.abs(a.capacity - b.capacity)).toBeLessThanOrEqual(1);
      expect({ ...a, elevationM: 0, capacity: 0 }).toEqual({ ...b, elevationM: 0, capacity: 0 });
    }
    for (let k = 0; k < blockCount(world.life.count); k++) expect(attachBlock(v, encodeBlock(world, k))).toBe(true);
    expect(attachLedger(v, encodeLedger(world))).toBe(true);
    expect(v.ledger.size).toBe(world.ledger.size);
    for (let s = 0; s < world.life.count; s += 7) {
      expect(describeOrganism(v, s)).toEqual(describeOrganism(world, s));
      expect(describeMind(v, s)).toEqual(describeMind(world, s));
    }
    expect(v.life.genome.subarray(0, GENES)).toEqual(world.life.genome.subarray(0, GENES));
    expect(PAGE).toBeGreaterThan(0);
  });

  it('refuses pieces of another moment', () => {
    const v = decodeView(encodeView(world));
    v.tick++;
    expect(attachDetail(v, encodeDetail(world))).toBe(false);
  });
});

describe('a recording that plays while it arrives', () => {
  it('comes out the same in small bits as in one go', () => {
    const bytes = rec.encode();
    const whole = decodeReplay(bytes);
    const reader = new ReplayReader();
    const seen: number[] = [];
    for (let i = 0; i < bytes.length; i += 1777) for (const f of reader.push(bytes.subarray(i, i + 1777))) seen.push(f.tick);
    reader.end();
    expect(seen).toEqual(whole.ticks);
    const r = reader.recording!;
    const again = recordingOf(whole);
    r.frames.forEach((f, k) => {
      expect(f.x).toEqual(whole.x[k]);
      expect(f.y).toEqual(whole.y[k]);
      expect(f.looks).toEqual(again.frames[k].looks);
      for (let s = 0; s < f.act.length; s++) if (f.act[s] !== REPLAY_EMPTY) expect(f.act[s] & REPLAY_ACT).toBe(whole.act[k][s] & REPLAY_ACT);
    });
  });

  it('gets shorter as the crowd grows, and never anonymous', () => {
    const r = new ReplayRecorder(3, 5);
    const w = createWorld(7, 96);
    step(w, 120, r.capture);
    const out = decodeReplay(r.encode());
    expect(out.ticks.length).toBe(3);
    const known = new Set(out.looks.map((l) => l.slot));
    out.act[0].forEach((a, s) => a !== REPLAY_EMPTY && expect(known.has(s)).toBe(true));
  });
});
