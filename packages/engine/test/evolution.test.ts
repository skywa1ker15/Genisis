import { describe, expect, it } from 'vitest';
import {
  Act, CAN_FLY, GENES, Gene, Life, SEA_LEVEL, TICKS_PER_DAY, Water, bodyPlan, capacity, computeStats, createWorld, dailyStep, decodeSnapshot, describeGenome,
  describeOrganism, drainEvents, encodeSnapshot, geneticDistance, lifeDaily, step, visibleAct, type World,
} from '../src/index.ts';

const hashBytes = (b: Uint8Array) => { let h = 2166136261; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619); return h >>> 0; };
const living = (w: World) => { const out: number[] = []; for (let s = 0; s < w.life.count; s++) if (w.life.id[s] !== 0) out.push(s); return out; };
const cellOf = (w: World, s: number) => (w.life.y[s] | 0) * w.size + (w.life.x[s] | 0);
const isWater = (w: World, i: number) => w.stat.water[i] === Water.Ocean || w.stat.water[i] === Water.Lake;

/** A plain small grazer, with changes. */
function genome(over: Partial<Record<number, number>> = {}): number[] {
  const g = new Array<number>(GENES).fill(128).fill(0, 24); // no novelties
  Object.assign(g, { [Gene.Size]: 80, [Gene.Diet]: 10, [Gene.Armor]: 10, [Gene.Swim]: 0, [Gene.Wing]: 0, [Gene.Neck]: 0 }, over);
  return g;
}
function body(over: Partial<Record<number, number>> = {}) {
  const L = new Life(4);
  L.genome.set(genome(over), 0);
  L.derive(0);
  return { speed: L.speed[0], basal: L.basal[0], plant: L.plantEff[0], depth: L.depth[0], glide: L.glide[0], lift: L.lift[0], reach: L.reach[0] };
}
/** Give every living creature of a seeded world the same limb genes. */
function remake(w: World, over: Partial<Record<number, number>>): void {
  const L = w.life;
  for (const s of living(w)) {
    for (const [g, v] of Object.entries(over)) L.genome[s * GENES + Number(g)] = v as number;
    L.derive(s);
    L.energy[s] = Math.min(L.energy[s], L.emax[s]);
  }
}
/** Put the first `n` creatures on chosen cells. */
function place(w: World, cells: ArrayLike<number>, n: number): number[] {
  const list = living(w).slice(0, n);
  list.forEach((s, k) => {
    const i = cells[(k * 37) % cells.length];
    w.life.x[s] = (i % w.size) + 0.5;
    w.life.y[s] = ((i / w.size) | 0) + 0.5;
    w.life.act[s] = Act.Idle;
  });
  return list;
}

describe('limbs', () => {
  it('each opens something up, a little at first, and each has its price', () => {
    const plain = body();
    expect(plain.depth).toBe(-1);
    // Swimming: deeper water with every step, and slower, dearer legs.
    const depths = [20, 60, 110, 200].map((v) => body({ [Gene.Swim]: v }).depth);
    for (let k = 1; k < depths.length; k++) expect(depths[k]).toBeGreaterThan(depths[k - 1]);
    expect(depths[3]).toBeGreaterThan(SEA_LEVEL * 0.9 * 0.5);
    expect(body({ [Gene.Swim]: 200 }).speed).toBeLessThan(plain.speed);
    // Wings: gliding long before flight, and never flight for the heavy or the armoured.
    const early = body({ [Gene.Wing]: 60 });
    expect(early.glide).toBeGreaterThan(0);
    expect(early.lift).toBe(0);
    expect(body({ [Gene.Wing]: 180 }).lift).toBeGreaterThan(CAN_FLY);
    expect(body({ [Gene.Wing]: 180, [Gene.Size]: 200 }).lift).toBeLessThan(CAN_FLY);
    expect(body({ [Gene.Wing]: 180, [Gene.Armor]: 250 }).lift).toBeLessThan(CAN_FLY);
    expect(body({ [Gene.Wing]: 180 }).plant).toBeLessThan(plain.plant);
    // Necks: into the canopy whatever the body size.
    expect(body({ [Gene.Neck]: 150 }).reach).toBeGreaterThan(plain.reach + 0.4);
    for (const g of [Gene.Swim, Gene.Wing, Gene.Neck]) expect(body({ [g]: 180 }).basal).toBeGreaterThan(plain.basal);
  });

  it('names the way of life a body is built for, and leaves plain animals as they were', () => {
    expect(bodyPlan(genome())).toBe('walker');
    expect(bodyPlan(genome().slice(0, 21))).toBe('walker'); // records from before limb genes
    expect(describeGenome(genome())).toBe('small plant-eater');
    expect(describeGenome(genome({ [Gene.Swim]: 150 }))).toBe('small swimming plant-eater');
    expect(describeGenome(genome({ [Gene.Wing]: 180, [Gene.Size]: 50, [Gene.Diet]: 125 }))).toBe('tiny winged omnivore');
    expect(describeGenome(genome({ [Gene.Neck]: 180, [Gene.Size]: 200 }))).toBe('large long-necked plant-eater');
    expect(bodyPlan(genome({ [Gene.Wing]: 180, [Gene.Size]: 220 }))).toBe('walker');
    expect(geneticDistance(genome(), 0, genome({ [Gene.Swim]: 150 }), 0)).toBeGreaterThan(14);
  });
});

describe('water', () => {
  it('sea plants settle the shallows by themselves and never the deep, and land statistics ignore them', () => {
    const w = createWorld(5, 128);
    w.lifeSeeded = true;
    const deep = new Set(Array.from({ length: w.vegetation.length }, (_, i) => i).filter((i) => w.stat.water[i] === Water.Ocean));
    for (const i of w.stat.shallow) deep.delete(i);
    step(w, TICKS_PER_DAY * 150);
    const mean = [...w.stat.shallow].reduce((a, i) => a + w.vegetation[i], 0) / w.stat.shallow.length;
    expect(mean).toBeGreaterThan(40);
    for (const i of deep) expect(w.vegetation[i]).toBe(0);
    const before = computeStats(w);
    for (const i of w.stat.shallow) {
      expect(w.vegetation[i]).toBeLessThanOrEqual(capacity(w.stat, i, 255, 0) + 6);
      w.vegetation[i] = 0;
    }
    const after = computeStats(w);
    expect([after.vegCover, after.meanBiomass]).toEqual([before.vegCover, before.meanBiomass]);
  });

  it('animals without fins never enter deep water; swimmers feed there, and flyers cross it', () => {
    const run = (over: Partial<Record<number, number>>, days: number) => {
      const w = createWorld(42, 160);
      step(w, 1);
      for (const i of w.stat.shallow) w.vegetation[i] = 150;
      // An island of nothing but this body plan, starting from the coast.
      remake(w, { [Gene.Size]: 80, [Gene.Diet]: 10, [Gene.Armor]: 5, [Gene.Mutability]: 0, ...over });
      const coast = [...w.stat.land].filter((i) => [1, -1, w.size, -w.size].some((d) => w.stat.water[i + d] === Water.Ocean));
      place(w, coast, 300);
      let wet = 0;
      let grazing = 0;
      let flying = 0;
      step(w, TICKS_PER_DAY * days, (v) => {
        for (const s of living(v)) {
          if (!isWater(v, cellOf(v, s))) continue;
          wet++;
          if (visibleAct(v, s) === Act.Graze) grazing++;
          if (visibleAct(v, s) === Act.Fly) flying++;
        }
      });
      return { wet, grazing, flying, w };
    };
    const walkers = run({}, 4);
    expect(walkers.wet).toBe(0);
    const swimmers = run({ [Gene.Swim]: 150 }, 4);
    expect(swimmers.wet).toBeGreaterThan(200);
    expect(swimmers.grazing).toBeGreaterThan(50);
    const flyers = run({ [Gene.Wing]: 190 }, 4);
    expect(flyers.flying).toBeGreaterThan(20);
    expect(flyers.grazing).toBe(0);
    const s = living(swimmers.w).find((k) => isWater(swimmers.w, cellOf(swimmers.w, k)));
    if (s !== undefined) expect(describeOrganism(swimmers.w, s)!.kind).toContain('swimming');
  });
});

describe('personal space', () => {
  it('animals heaped on one spot shuffle apart without leaving the ground they can use', () => {
    const w = createWorld(42, 160);
    step(w, 1);
    const L = w.life;
    // Twenty grazers on one lush riverside cell.
    remake(w, { [Gene.Size]: 80, [Gene.Diet]: 10 });
    const site = [...w.stat.land].find((i) => w.stat.water[i] === Water.Land && w.stat.waterDist[i] === 1 && w.vegetation[i] > 60)!;
    const heap = place(w, [site], 20);
    for (const s of living(w)) if (!heap.includes(s)) L.release(s);
    const nearest = () => heap.filter((s) => L.id[s] !== 0).map((s) => Math.min(...heap.filter((t) => t !== s && L.id[t] !== 0).map((t) => Math.hypot(L.x[s] - L.x[t], L.y[s] - L.y[t])))).sort((a, b) => a - b);
    expect(nearest()[10]).toBe(0);
    step(w, 80);
    const after = nearest();
    expect(after[Math.floor(after.length / 2)]).toBeGreaterThan(0.3);
    for (const s of heap) if (L.id[s] !== 0) expect(isWater(w, cellOf(w, s))).toBe(false);
  });
});

describe('inheritance and new kinds', () => {
  it('limb genes arise by mutation and are inherited', () => {
    const w = createWorld(21, 128);
    step(w, TICKS_PER_DAY * 60);
    const L = w.life;
    const born = living(w).filter((s) => L.gen[s] > 0);
    expect(born.length).toBeGreaterThan(20);
    for (const g of [Gene.Swim, Gene.Wing, Gene.Neck]) expect(born.some((s) => L.genome[s * GENES + g] > 0)).toBe(true);
  }, 60_000);

  it('part of a kind that has taken to the water splits off, and its adaptation is recorded once', () => {
    const w = createWorld(42, 192);
    step(w, 1);
    const sp = w.species[0];
    sp.originTick = -TICKS_PER_DAY * 60;
    const members = living(w).filter((s) => w.life.species[s] === sp.id);
    expect(members.length).toBeGreaterThan(120);
    members.forEach((s, k) => { if (k % 3 === 0) { w.life.genome[s * GENES + Gene.Swim] = 160; w.life.derive(s); } });
    drainEvents(w);
    w.tick = TICKS_PER_DAY * 4; // the check falls on every fifth day
    lifeDaily(w);
    const ev = drainEvents(w);
    const split = ev.find((e) => e.type === 'speciation')!;
    expect(split.detail.kind).toContain('swimming');
    const news = ev.filter((e) => e.type === 'adaptation');
    expect(news.length).toBe(1);
    expect(news[0].detail).toMatchObject({ species: split.detail.species, plan: 'swimmer', first: true });
    lifeDaily(w);
    expect(drainEvents(w).some((e) => e.type === 'adaptation')).toBe(false);
  });
});

describe('determinism with every body plan', () => {
  it('a mixed world resumed from a checkpoint is identical to one that never stopped', () => {
    const a = createWorld(99, 128);
    step(a, 1);
    for (const i of a.stat.shallow) a.vegetation[i] = 120;
    const L = a.life;
    living(a).forEach((s, k) => {
      if (k % 4 === 3) return;
      L.genome[s * GENES + [Gene.Swim, Gene.Wing, Gene.Neck][k % 4]] = 170;
      L.derive(s);
      L.energy[s] = Math.min(L.energy[s], L.emax[s]);
    });
    step(a, 1000); // stops mid-day, between map refreshes
    const b = decodeSnapshot(encodeSnapshot(a));
    step(a, 1500);
    step(b, 1500);
    expect(a.life.alive).toBeGreaterThan(50);
    expect(hashBytes(encodeSnapshot(b))).toBe(hashBytes(encodeSnapshot(a)));
  });

  it('dailyStep leaves cells that are neither land nor shallow untouched', () => {
    const w = createWorld(7, 96);
    w.lifeSeeded = true;
    for (let k = 0; k < 40; k++) { w.tick += TICKS_PER_DAY; dailyStep(w); }
    const shallow = new Set(w.stat.shallow);
    for (let i = 0; i < w.vegetation.length; i++) if (w.stat.water[i] === Water.Ocean && !shallow.has(i)) expect(w.vegetation[i]).toBe(0);
  });
});
