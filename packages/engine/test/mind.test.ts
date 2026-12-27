import { beforeAll, describe, expect, it } from 'vitest';
import {
  Act, BONDS, GENES, INSTINCTS, LOG, TECHS, TICKS_PER_DAY, attachAnnals, bond, bondOf, choose, createWorld, decodeSnapshot, describeMind, discover, dread, encodeAnnals, encodeSnapshot,
  fear, lifeStory, newMind, step, watchOther, type World,
} from '../src/index.ts';

const living = (w: World) => Array.from({ length: w.life.count }, (_, s) => s).filter((s) => w.life.id[s] !== 0);

describe('minds', () => {
  let saved: Uint8Array;
  beforeAll(() => {
    const w = createWorld(33, 112);
    step(w, TICKS_PER_DAY * 12);
    saved = encodeSnapshot(w);
  });
  const world = () => decodeSnapshot(saved);

  it('two animals with the same genes are different characters', () => {
    const w = world();
    const L = w.life;
    const [a, b] = living(w);
    L.genome.copyWithin(b * GENES, a * GENES, a * GENES + GENES);
    let differ = 0;
    for (let k = 0; k < 20; k++) {
      newMind(w, a);
      newMind(w, b);
      if (Math.abs(L.bold[a] - L.bold[b]) + Math.abs(L.curious[a] - L.curious[b]) > 20) differ++;
    }
    expect(differ).toBeGreaterThan(12);
  });

  it('the same needs lead different characters to different choices', () => {
    const w = world();
    const L = w.life;
    const s = living(w)[0];
    L.instinct.fill(128, s * INSTINCTS, (s + 1) * INSTINCTS); // character alone: no inherited leanings, and nobody to follow
    L.leaderId[s] = 0;
    const share = (warm: number, curious: number) => {
      L.warmth[s] = warm;
      L.curious[s] = L.bold[s] = curious;
      const seen = new Map<number, number>();
      for (let k = 0; k < 400; k++) { const g = choose(w, s, { ef: 0.97, water: 0.95, grazer: true, strain: 0, mate: false, pal: true, rival: false, young: false, dark: false }); seen.set(g, (seen.get(g) ?? 0) + 1); }
      return seen;
    };
    const warm = share(250, 20);
    const bold = share(10, 250);
    expect(warm.get(3) ?? 0).toBeGreaterThan(300); // company
    expect(bold.get(6) ?? 0).toBeGreaterThan(200); // exploring
  });

  it('nobody is born knowing a technique; it is invented, copied imperfectly, and dies with those who hold it', () => {
    const w = world();
    const L = w.life;
    expect(living(w).filter((s) => L.age[s] < 100).every((s) => L.forage[s] <= 12)).toBe(true);
    for (const s of living(w)) L.know.fill(0, s * TECHS, s * TECHS + TECHS);
    const [a, b] = living(w).filter((s) => L.plantEff[s] > 0.5);
    L.species[b] = L.species[a];
    w.events = [];
    discover(w, a, 0);
    expect(L.know[a * TECHS]).toBeGreaterThan(0);
    expect(w.events.some((e) => e.type === 'discovery')).toBe(true);
    L.doing[a] = 1;
    L.curious[b] = 255;
    for (let k = 0; k < 2000 && !L.know[b * TECHS]; k++) watchOther(w, b, a);
    expect(L.know[b * TECHS]).toBeGreaterThan(0);
    expect(Math.abs(L.way[b * TECHS] - L.way[a * TECHS])).toBeLessThanOrEqual(46);
    expect(lifeStory(w, b).some((e) => e.kind === 'learned')).toBe(true);
    // Those who only live near it, and never see it done, learn nothing.
    expect(living(w).filter((s) => L.know[s * TECHS]).length).toBe(2);
  });

  it('places of danger are remembered and dreaded, more by the timid', () => {
    const w = world();
    const s = living(w)[0];
    newMind(w, s);
    fear(w.life, s, 40, 40, 150);
    w.life.bold[s] = 30;
    const timid = dread(w.life, s, 42, 41);
    w.life.bold[s] = 230;
    expect(timid).toBeGreaterThan(dread(w.life, s, 42, 41) * 2);
    expect(dread(w.life, s, 90, 90)).toBe(0);
  });

  it('knows individuals: friends and rivals are kept apart, and strangers do not push out friends', () => {
    const w = world();
    const L = w.life;
    const [a, ...rest] = living(w);
    L.bondId.fill(0, a * BONDS, a * BONDS + BONDS);
    L.bondV.fill(128, a * BONDS, a * BONDS + BONDS);
    for (let k = 0; k < 20; k++) bond(w, a, rest[0], 5);
    for (let k = 0; k < 6; k++) bond(w, a, rest[1], -20);
    for (const t of rest.slice(2, 12)) bond(w, a, t, 2);
    expect(bondOf(L, a, L.id[rest[0]])).toBeGreaterThan(200);
    expect(bondOf(L, a, L.id[rest[1]])).toBeLessThan(60);
    expect(describeMind(w, a)!.bonds[0].id).toBe(L.id[rest[0]]);
  });

  it('lives leave records: births and parents in the ledger, deaths with their cause, and a story that fits on a page', () => {
    const w = world();
    const L = w.life;
    expect(w.ledger.size).toBeGreaterThanOrEqual(L.alive);
    const born = living(w).find((s) => L.motherId[s] !== 0 && w.ledger.get(L.id[s])!.mother !== 0)!;
    const p = w.ledger.get(L.id[born])!;
    expect(p.species).toBeGreaterThan(0);
    const mother = w.ledger.get(p.mother);
    if (mother) expect(w.ledger.children(p.mother).some((c) => c.id === p.id)).toBe(true);
    for (const s of living(w)) expect(lifeStory(w, s).length).toBeLessThanOrEqual(LOG);
    const lean = decodeSnapshot(encodeSnapshot(w, { annals: false }));
    expect(lean.ledger.size).toBe(0);
    expect(attachAnnals(lean, encodeAnnals(w))).toBe(true);
    expect(lifeStory(lean, born)).toEqual(lifeStory(w, born));
    expect(lean.ledger.get(p.id)).toEqual(p);
  });

  it('a world of minds saves and resumes exactly, and is really using them', () => {
    const w = world();
    const again = decodeSnapshot(encodeSnapshot(w));
    const seen = new Set<number>();
    for (let k = 0; k < 6; k++) {
      step(w, 100);
      step(again, 100);
      for (const s of living(w)) seen.add(w.life.act[s]);
    }
    expect(encodeSnapshot(again)).toEqual(encodeSnapshot(w));
    for (const act of [Act.Bond, Act.Trek]) expect(seen.has(act)).toBe(true);
    expect(w.watch.readings.length).toBeGreaterThan(0);
    expect(w.watch.society.followers).toBeGreaterThan(0);
  }, 60_000);
});
