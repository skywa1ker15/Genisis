import { beforeAll, describe, expect, it } from 'vitest';
import {
  GENES, Gene, TICKS_PER_DAY, arrive, climateOffset, createWorld, decodeSnapshot, describeGenome, encodeSnapshot, expandWorld, freakOdds, spellTemp, step, stir, strike, temperatureAt,
  thermalSpells, upheavalDaily, upthrust, type Spell, type World, type WorldEvent,
} from '../src/index.ts';

const spell = (w: World, kind: Spell['kind'], over: Partial<Spell> = {}): Spell => {
  const s: Spell = { id: w.nextId++, kind, name: 'Test', startTick: w.tick - 1000, endTick: w.tick + 1000, x: w.size / 2, y: w.size / 2, r: w.size, vx: 0, vy: 0, power: 1, killed: 0, ...over };
  w.spells.push(s);
  return s;
};

describe('upheavals', () => {
  let start: Uint8Array;
  beforeAll(() => {
    const w = createWorld(21, 96);
    step(w, 300);
    start = encodeSnapshot(expandWorld(w, 128));
  });
  const world = () => decodeSnapshot(start);

  it('strike at random: every kind turns up, in no fixed order, and two stirred worlds part ways', () => {
    const futures = [1, 2].map((n) => {
      const w = world();
      stir(w, [n * 7919, n * 104729, 3, 4]);
      w.life.alive = 5000; // the dice only: nobody has to live through it
      const seen: string[] = [];
      for (let d = 0; d < 6000; d++) {
        w.tick += TICKS_PER_DAY;
        w.events = [];
        w.spells = w.spells.filter((s) => s.endTick > w.tick);
        const alive = w.life.alive;
        upheavalDaily(w);
        if (w.life.alive < 100) w.life.alive = alive;
        seen.push(...w.events.filter((e: WorldEvent) => !e.detail.over).map((e) => e.type));
      }
      return seen;
    });
    for (const kind of ['hurricane', 'blizzard', 'heatwave', 'deluge', 'thunder', 'blight', 'bloom', 'meteor', 'earthquake', 'climate_shift', 'strangers', 'swarm', 'redtide', 'radiance', 'frenzy', 'exodus', 'fissure', 'unrest', 'legend', 'new_land']) expect(futures[0], kind).toContain(kind);
    expect(futures[0].slice(0, 30)).not.toEqual(futures[1].slice(0, 30));
  }, 60_000);

  it('blizzards, heatwaves and ice ages are really felt', () => {
    const w = world();
    const i = w.stat.land[100];
    const [x, y] = [i % w.size, Math.floor(i / w.size)];
    const mild = temperatureAt(w, i);
    spell(w, 'blizzard', { x, y });
    expect(spellTemp(thermalSpells(w), x, y)).toBeLessThan(-20);
    expect(temperatureAt(w, i)).toBeLessThan(mild - 20);
    w.spells = [];
    w.climate.offset = -5;
    spell(w, 'winter');
    expect(climateOffset(w)).toBeCloseTo(-16, 0);
  });

  it('follows one legendary animal until it dies, then lets another take its place', () => {
    const w = world();
    let made: WorldEvent | undefined;
    for (let d = 0; d < 2000 && !made; d++) {
      w.events = [];
      w.spells = [];
      upheavalDaily(w);
      made = w.events.find((e) => e.type === 'legend');
    }
    const star = w.legend!;
    expect(made!.title).toContain(star.name);
    expect(w.life.id[star.slot]).toBe(star.id);
    expect(decodeSnapshot(encodeSnapshot(w)).legend).toEqual(star);
    strike(w, star.slot, 3);
    w.events = [];
    upheavalDaily(w);
    expect(w.events.find((e) => e.type === 'legend')!.title).toContain(`${star.name} of the`);
    expect(w.legend).toBeNull();
  }, 60_000);

  it('disasters can build land: a heaved coast and a new volcanic island are standing within weeks', () => {
    for (const how of ['heave', 'seamount'] as const) {
      const w = world();
      const land = w.stat.land.length;
      const at = w.stat.shallow[200];
      let up = null;
      for (let k = 0; k < 20 && !up; k++) up = upthrust(w, how, 1, at % w.size, Math.floor(at / w.size));
      expect(up, how).not.toBeNull();
      step(w, TICKS_PER_DAY * 25);
      expect(up!.form.grown).toBe(1);
      expect(w.stat.land.length, how).toBeGreaterThan(land + up!.gain * 0.4);
    }
  }, 60_000);

  it('strange light multiplies freak births, and only while it lasts', () => {
    const w = world();
    expect(freakOdds(w)).toBe(1);
    const s = spell(w, 'radiance');
    expect(freakOdds(w)).toBeGreaterThan(15);
    w.tick = s.endTick;
    expect(freakOdds(w)).toBe(1);
  });

  it('a plague kills by kinship: its host kind suffers, distant kinds do not', () => {
    const w = world();
    const L = w.life;
    const count = (sp: number) => { let n = 0; for (let s = 0; s < L.count; s++) if (L.id[s] && L.species[s] === sp) n++; return n; };
    const [host, far] = [1, 3];
    const before = [count(host), count(far)];
    const plague = spell(w, 'plague', { host: w.species[0].founder, species: host });
    let sick = 0;
    for (let d = 0; d < 12; d++) {
      upheavalDaily(w);
      step(w, TICKS_PER_DAY);
      for (let s = 0; s < L.count; s++) if (L.id[s] && L.ill[s] && L.species[s] === far) throw new Error('it took to the wrong blood');
      sick = Math.max(sick, Array.from({ length: L.count }, (_, s) => (L.id[s] && L.ill[s] ? 1 : 0)).reduce<number>((a, b) => a + b, 0));
    }
    expect(sick).toBeGreaterThan(20); // far more than were ever struck out of nowhere at once
    expect(plague.killed).toBeGreaterThan(5);
    void before;
  });

  it('castaways land as a kind of their own, and everything survives a save', () => {
    const w = world();
    const i = w.stat.land[500];
    const genome = new Array<number>(GENES).fill(120);
    arrive(w, genome, i % w.size, Math.floor(i / w.size), 12);
    const info = w.species[w.species.length - 1];
    expect(info).toMatchObject({ origin: 'sea', parent: null });
    expect(describeGenome(genome)).toContain('horned venomous glowing sail-backed');
    expect(w.events[w.events.length - 1]).toMatchObject({ type: 'strangers', significance: 5 });
    spell(w, 'hurricane');
    w.scars.push({ kind: 'crater', x: 5, y: 6, r: 7, tick: 1 });
    w.climate.offset = 2.5;
    const again = decodeSnapshot(encodeSnapshot(w));
    expect([again.spells, again.scars, again.climate, again.species]).toEqual([w.spells, w.scars, w.climate, w.species]);
    step(w, 300);
    step(again, 300);
    expect(encodeSnapshot(again)).toEqual(encodeSnapshot(w));
  }, 60_000);

  it('reads a world saved before the new genes: every animal keeps its own, and the new ones start at nothing', () => {
    const w = world();
    const L = w.life;
    const short = (a: Uint8Array) => { const out = new Uint8Array(L.count * 24); for (let s = 0; s < L.count; s++) out.set(a.subarray(s * GENES, s * GENES + 24), s * 24); return out; };
    const old = Object.assign(Object.create(Object.getPrototypeOf(L)), L) as typeof L;
    old.fieldBytes = (name) => (name === 'genome' ? short(L.genome) : name === 'mate' ? short(L.mate) : L.fieldBytes(name));
    const back = decodeSnapshot(encodeSnapshot({ ...w, life: old } as World));
    let s = 0;
    while (!L.id[s]) s++;
    expect(back.life.genome[s * GENES + Gene.Neck]).toBe(L.genome[s * GENES + Gene.Neck]);
    expect(back.life.genome[s * GENES + Gene.Hue]).toBe(L.genome[s * GENES + Gene.Hue]);
    expect(back.life.genome[s * GENES + Gene.Horn]).toBe(0);
  });
});
