import { describe, expect, it } from 'vitest';
import {
  Act, GENES, Gene, REPLAY_EMPTY, REPLAY_NEW, ReplayRecorder, TICKS_PER_DAY, Water, computeStats, createWorld, decodeReplay, decodeSnapshot,
  describeGenome, describeOrganism, drainCensus, drainEvents, encodeSnapshot, grazeRate, speciesStats, step, type World,
} from '../src/index.ts';

const hashBytes = (b: Uint8Array) => { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619); return h >>> 0; };
const living = (w: World) => { const out: number[] = []; for (let s = 0; s < w.life.count; s++) if (w.life.id[s] !== 0) out.push(s); return out; };
const popOf = (w: World, pred: (s: number) => boolean) => living(w).filter(pred).length;
const sumVeg = (w: World) => { let t = 0; for (const i of w.stat.land) t += w.vegetation[i]; return t; };

describe('founding', () => {
  it('seeds a lifeless planet with several kinds of animal, each an individual', () => {
    const w = createWorld(42, 128);
    expect(w.life.alive).toBe(0);
    step(w, 1);
    expect(w.species.length).toBe(5);
    expect(w.life.alive).toBeGreaterThan(100);
    const ev = drainEvents(w).find((e) => e.type === 'life_begins');
    expect(ev?.significance).toBe(5);
    const kinds = new Set(w.species.map((s) => describeGenome(s.founder)));
    expect(kinds.size).toBeGreaterThanOrEqual(4);
    // Unique identities, standing on land, and no two founders of a kind genetically identical.
    const ids = new Set(living(w).map((s) => w.life.id[s]));
    expect(ids.size).toBe(w.life.alive);
    for (const s of living(w)) {
      const cell = w.stat.water[(w.life.y[s] | 0) * 128 + (w.life.x[s] | 0)];
      expect(cell === Water.Land || cell === Water.River).toBe(true);
    }
    const first = living(w).filter((s) => w.life.species[s] === 1).slice(0, 30).map((s) => Array.from(w.life.genome.subarray(s * GENES, s * GENES + 15)).join(','));
    expect(new Set(first).size).toBeGreaterThan(20);
  });

  it('gives life to a planet saved before creatures existed', () => {
    const w = createWorld(7, 96);
    step(w, 300);
    // Rewrite the checkpoint as phase 1 wrote it: no life fields, no life sections.
    const bytes = encodeSnapshot(w);
    const len = new DataView(bytes.buffer).getUint32(4, true);
    const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len)));
    const keep = ['vegetation', 'soil', 'moisture', 'burning', 'heightDelta'];
    let off = 8 + len;
    const parts: Uint8Array[] = [];
    const sections: { name: string; bytes: number }[] = [];
    for (const s of header.sections) {
      if (keep.includes(s.name)) { parts.push(bytes.slice(off, off + s.bytes)); sections.push(s); }
      off += s.bytes;
    }
    const old = { schema: 1, seed: header.seed, size: header.size, tick: header.tick, rng: header.rng, storms: header.storms, fires: header.fires, drought: header.drought, nextId: header.nextId, sections };
    const hb = new TextEncoder().encode(JSON.stringify(old));
    const out = new Uint8Array(8 + hb.length + parts.reduce((a, p) => a + p.length, 0));
    out.set(bytes.subarray(0, 4), 0);
    new DataView(out.buffer).setUint32(4, hb.length, true);
    out.set(hb, 8);
    let o = 8 + hb.length;
    for (const p of parts) { out.set(p, o); o += p.length; }

    const restored = decodeSnapshot(out);
    expect(restored.life.alive).toBe(0);
    expect(restored.lifeSeeded).toBe(false);
    step(restored, 10);
    expect(restored.life.alive).toBeGreaterThan(50);
    expect(restored.tick).toBe(header.tick + 10);
  });
});

describe('determinism with life', () => {
  it('a world resumed from a checkpoint is identical to one that never stopped', () => {
    const a = createWorld(99, 128);
    step(a, 1500);
    const b = decodeSnapshot(encodeSnapshot(a));
    step(a, 1500);
    step(b, 1500);
    expect(a.life.alive).toBeGreaterThan(50);
    expect(hashBytes(encodeSnapshot(b))).toBe(hashBytes(encodeSnapshot(a)));
    const c = createWorld(99, 128);
    step(c, 3000);
    expect(hashBytes(encodeSnapshot(c))).toBe(hashBytes(encodeSnapshot(a)));
  });
});

describe('biology', () => {
  it('keeps every body within physical bounds over a simulated season', () => {
    const w = createWorld(5, 128);
    step(w, TICKS_PER_DAY * 25);
    const L = w.life;
    expect(L.alive).toBeGreaterThan(50);
    for (const s of living(w)) {
      expect(Number.isFinite(L.x[s]) && Number.isFinite(L.y[s])).toBe(true);
      expect(L.energy[s]).toBeGreaterThanOrEqual(0);
      expect(L.energy[s]).toBeLessThanOrEqual(L.emax[s] + 1e-3);
      expect(L.water[s]).toBeGreaterThanOrEqual(0);
      expect(L.water[s]).toBeLessThanOrEqual(100);
      expect(L.health[s]).toBeGreaterThan(0);
      const cell = w.stat.water[(L.y[s] | 0) * 128 + (L.x[s] | 0)];
      expect(cell === Water.Land || cell === Water.River).toBe(true);
      expect(L.act[s]).toBeLessThanOrEqual(Act.Mob);
    }
  });

  it('creatures with nothing to eat starve, and the deaths are recorded by cause', () => {
    const w = createWorld(11, 96);
    step(w, 1);
    const before = w.life.alive;
    w.vegetation.fill(0); // no plants anywhere, so no recolonisation either
    drainCensus(w);
    step(w, TICKS_PER_DAY * 30);
    const census = drainCensus(w);
    const starved = [...census.deaths.values()].reduce((a, d) => a + d[0], 0);
    expect(starved).toBeGreaterThan(before * 0.5);
    expect(w.life.alive).toBeLessThan(before * 0.3);
  });

  it('creatures cut off from water die of thirst', () => {
    const w = createWorld(13, 96);
    step(w, 1);
    w.stat.waterDist.fill(255); // no fresh water within reach
    drainCensus(w);
    // Keep the ground dry too (rain would otherwise leave puddles they remember and return to).
    for (let t = 0; t < TICKS_PER_DAY * 12; t += 12) {
      w.moisture.fill(60);
      step(w, 12);
    }
    const thirst = [...drainCensus(w).deaths.values()].reduce((a, d) => a + d[1], 0);
    expect(thirst).toBeGreaterThan(20);
  });

  it('traits come from genes and have real effects', () => {
    const w = createWorld(3, 96);
    step(w, 1);
    const L = w.life;
    const s = living(w)[0];
    const base = { mass: L.mass[s], speed: L.speed[s], sense: L.sense[s], basal: L.basal[s], life: L.lifespan[s] };
    const o = s * GENES;
    L.genome[o + Gene.Size] = 255; L.genome[o + Gene.Speed] = 255; L.genome[o + Gene.Sense] = 255; L.genome[o + Gene.Lifespan] = 255;
    L.derive(s);
    expect(L.mass[s]).toBeGreaterThan(base.mass);
    expect(L.speed[s]).toBeGreaterThan(base.speed);
    expect(L.sense[s]).toBeGreaterThan(base.sense);
    expect(L.lifespan[s]).toBeGreaterThan(base.life);
    expect(L.basal[s]).toBeGreaterThan(base.basal); // nothing is free: every advantage costs energy
    // Diet: a specialist digests its food better than a generalist digests either.
    L.genome[o + Gene.Diet] = 0; L.derive(s); const herb = L.plantEff[s];
    L.genome[o + Gene.Diet] = 128; L.derive(s); const omni = { p: L.plantEff[s], m: L.meatEff[s] };
    L.genome[o + Gene.Diet] = 255; L.derive(s); const carn = L.meatEff[s];
    expect(herb).toBeGreaterThan(omni.p);
    expect(carn).toBeGreaterThan(omni.m);
    expect(L.plantEff[s]).toBe(0);
    // Small grazers cannot feed under a closed canopy; tall browsers can.
    expect(grazeRate(0.4, 200)).toBe(0);
    expect(grazeRate(1.8, 200)).toBeGreaterThan(grazeRate(1.8, 80));
    expect(grazeRate(0.4, 100)).toBeGreaterThan(grazeRate(0.4, 30));
  });
});

describe('reproduction and inheritance', () => {
  it('young are born to parents and every gene comes from one of them', () => {
    const w = createWorld(21, 128);
    step(w, TICKS_PER_DAY * 30);
    const L = w.life;
    const births = [...drainCensus(w).births.values()].reduce((a, b) => a + b, 0);
    expect(births).toBeGreaterThan(20);
    const byId = new Map<number, number>();
    for (const s of living(w)) byId.set(L.id[s], s);
    let checked = 0;
    let mutated = 0;
    for (const s of living(w)) {
      if (L.gen[s] === 0) continue;
      const m = byId.get(L.motherId[s]);
      const f = byId.get(L.fatherId[s]);
      if (m === undefined || f === undefined) continue;
      // Its mother's kind, or (for a cross between distinct kinds) a hybrid kind descended from it.
      const kind = w.species.find((sp) => sp.id === L.species[s])!;
      expect(L.species[s] === L.species[m] || kind.hybridOf?.includes(L.species[m])).toBe(true);
      expect(L.gen[s]).toBe(L.gen[m] + 1);
      for (let g = 0; g < GENES; g++) {
        const v = L.genome[s * GENES + g];
        if (v !== L.genome[m * GENES + g] && v !== L.genome[f * GENES + g]) mutated++;
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(5);
    // Copying errors are real but rare: almost every gene is one parent's or the other's.
    expect(mutated / (checked * GENES)).toBeLessThan(0.05);
    expect(living(w).some((s) => L.gen[s] >= 1)).toBe(true);
  });
});

describe('ecological consequences', () => {
  it('grazers reduce the vegetation they feed on', () => {
    const withLife = createWorld(31, 96);
    const without = createWorld(31, 96);
    without.lifeSeeded = true; // never seeded
    step(withLife, TICKS_PER_DAY * 20);
    step(without, TICKS_PER_DAY * 20);
    expect(withLife.life.alive).toBeGreaterThan(30);
    expect(sumVeg(withLife)).toBeLessThan(sumVeg(without));
  });

  it('removing the meat-eaters lets their prey multiply', () => {
    const run = (cull: boolean) => {
      const w = createWorld(8, 160);
      step(w, 1);
      // Hunters can also be born, or wash ashore: the culled island is kept clear of them.
      for (let d = 0; d < 120; d++) {
        if (cull) for (const s of living(w)) if (w.life.meatEff[s] > 0.3) w.life.release(s);
        step(w, TICKS_PER_DAY / 2);
      }
      const census = drainCensus(w);
      return { prey: popOf(w, (s) => w.life.plantEff[s] > 0.6), predation: [...census.deaths.values()].reduce((a, d) => a + d[2], 0) };
    };
    const natural = run(false);
    const culled = run(true);
    expect(natural.predation).toBeGreaterThan(20);
    expect(culled.predation).toBeLessThan(natural.predation * 0.3);
    expect(culled.prey).toBeGreaterThan(natural.prey);
  }, 120_000);

  it('the dead return to the land as carrion', () => {
    const w = createWorld(17, 96);
    step(w, 1);
    w.vegetation.fill(0);
    step(w, TICKS_PER_DAY * 12);
    let carrion = 0;
    for (const c of w.carrion) carrion += c;
    expect(carrion).toBeGreaterThan(0);
  });
});

describe('observation', () => {
  it('reports a census and inspectable individuals', () => {
    const w = createWorld(42, 128);
    step(w, 200);
    const stats = computeStats(w);
    expect(stats.population).toBe(w.life.alive);
    expect(stats.species.reduce((a, s) => a + s.population, 0)).toBe(w.life.alive);
    expect(speciesStats(w)[0].genes.length).toBe(GENES);
    const info = describeOrganism(w, living(w)[0])!;
    expect(info.speciesName.length).toBeGreaterThan(1);
    expect(['female', 'male']).toContain(info.sex);
    expect(describeOrganism(w, 99999)).toBeNull();
  });

  it('records a replay of what actually happened', () => {
    const w = createWorld(42, 128);
    step(w, 50);
    const rec = new ReplayRecorder(10, 5);
    step(w, 100, rec.capture);
    expect(rec.length).toBe(10);
    const r = decodeReplay(rec.encode());
    expect(r.ticks).toEqual([105, 110, 115, 120, 125, 130, 135, 140, 145, 150]);
    expect(r.slots).toBe(w.life.count);
    // The last frame is the live world.
    const last = r.ticks.length - 1;
    for (const s of living(w)) {
      expect(r.act[last][s] & 0x7f).toBe(w.life.act[s]);
      expect(r.x[last][s]).toBe(Math.round(w.life.x[s] * 64));
    }
    for (let s = 0; s < w.life.count; s++) if (w.life.id[s] === 0) expect(r.act[last][s]).toBe(REPLAY_EMPTY);
    // Creatures move between frames.
    let moved = 0;
    for (const s of living(w)) if (r.act[0][s] !== REPLAY_EMPTY && (r.x[0][s] !== r.x[last][s] || r.y[0][s] !== r.y[last][s])) moved++;
    expect(moved).toBeGreaterThan(10);
    expect(REPLAY_NEW).toBe(0x80);
    // Every creature seen in the recording has a known appearance from the frame it first appears in.
    const known = new Set<string>();
    for (const l of r.looks) known.add(`${l.slot}`);
    for (let k = 0; k < r.ticks.length; k++) for (let s = 0; s < r.slots; s++) if (r.act[k][s] !== REPLAY_EMPTY) expect(known.has(`${s}`)).toBe(true);
    const firstLooks = r.looks.filter((l) => l.frame === 0).length;
    let firstAlive = 0;
    for (let s = 0; s < r.slots; s++) if (r.act[0][s] !== REPLAY_EMPTY) firstAlive++;
    expect(firstLooks).toBe(firstAlive);
  });
});
