/** Readings: everything the experiments compare, counted from the world itself and never fed back into it. */
import { ACT_NAMES, GENES, Gene, TECHNIQUES, describeGenome, drainCensus, drainEvents, type World } from '../../../packages/engine/src/index.ts';
import { TECHS } from '../../../packages/engine/src/organisms.ts';
import type { Kind, Sample } from './plan.ts';

const ACTS = ACT_NAMES.length;
/** Activities are looked at every this many ticks, so day and night both count. */
const LOOK = 6;
const MINDS = ['bold', 'curious', 'temper', 'warmth'] as const;
export const MEAT = 0.6 * 255;
export const PLANT = 0.25 * 255;

/** Founding line of every kind: follow the parents back. */
export function rootsOf(world: World): Map<number, number> {
  const parent = new Map(world.species.map((sp) => [sp.id, sp.parent]));
  const root = new Map<number, number>();
  for (const sp of world.species) {
    let r = sp.id;
    for (let hops = 0; hops < 100_000; hops++) {
      const known = root.get(r);
      if (known !== undefined) { r = known; break; }
      const p = parent.get(r);
      if (p === null || p === undefined || !parent.has(p)) break;
      r = p;
    }
    root.set(sp.id, r);
  }
  return root;
}
/** `kind` and every kind descended from it. */
function lineOf(world: World, kind: number): Set<number> {
  const line = new Set([kind]);
  for (const sp of [...world.species].sort((a, b) => a.id - b.id)) if (sp.parent !== null && line.has(sp.parent)) line.add(sp.id);
  return line;
}

/** Keeps the tallies between two readings. Holds nothing across a reading, so a run can stop and resume at any of them. */
export class Meter {
  private acts = new Float64Array(ACTS);
  private lineActs = new Float64Array(ACTS);
  private seen = 0;
  private lineSeen = 0;
  private animalDays = 0;
  private days = 0;
  private markId = new Uint32Array(0);
  private markX = new Float32Array(0);
  private markY = new Float32Array(0);
  private line: Set<number> | null = null;
  readonly notable: [number, string][] = [];

  /** `kind`: the kind whose line is also measured on its own (0 = none). */
  constructor(private world: World, private every: number, private startTick: number, private kind = 0) {
    this.reset();
  }

  private reset(): void {
    this.acts.fill(0);
    this.lineActs.fill(0);
    this.seen = this.lineSeen = this.animalDays = this.days = 0;
    this.line = this.kind ? lineOf(this.world, this.kind) : null;
    if (this.every <= 10) this.mark();
  }
  private mark(): void {
    const L = this.world.life;
    this.markId = L.id.slice(0, L.count);
    this.markX = L.x.slice(0, L.count);
    this.markY = L.y.slice(0, L.count);
  }

  /** Pass to `step` as its after-tick hook. */
  readonly look = (): void => {
    if (this.world.tick % LOOK !== 0) return;
    const L = this.world.life;
    for (let s = 0; s < L.count; s++) {
      if (L.id[s] === 0) continue;
      this.acts[L.act[s]]++;
      this.seen++;
      if (this.line?.has(L.species[s])) this.lineActs[L.act[s]]++, this.lineSeen++;
    }
  };

  endDay(): void {
    this.animalDays += this.world.life.alive;
    this.days++;
    if (this.every > 10 && this.days === this.every - 10) this.mark();
    if (this.kind) this.line = lineOf(this.world, this.kind);
  }

  read(): Sample {
    const { world, line } = this;
    const L = world.life;
    const roots = rootsOf(world);
    const sea = new Set(world.species.filter((sp) => sp.origin === 'sea').map((sp) => sp.id));
    const pops = new Map<number, number>();
    const byRoot = new Map<number, number>();
    const genes = new Float64Array(GENES);
    const lineGenes = new Float64Array(GENES);
    const mind = [0, 0, 0, 0];
    const lineMind = [0, 0, 0, 0];
    const holders = new Array<number>(TECHS).fill(0);
    const lineHolders = new Array<number>(TECHS).fill(0);
    const gens: number[] = [];
    let linePop = 0, plant = 0, mixed = 0, meat = 0, nativeSum = 0, natives = 0, moved = 0, tracked = 0, mothers = 0, motherAges = 0;
    for (let s = 0; s < L.count; s++) {
      if (L.id[s] === 0) continue;
      const sp = L.species[s];
      const root = roots.get(sp) ?? sp;
      const mine = line?.has(sp) ?? false;
      if (mine) linePop++;
      pops.set(sp, (pops.get(sp) ?? 0) + 1);
      byRoot.set(root, (byRoot.get(root) ?? 0) + 1);
      gens.push(L.gen[s]);
      if (L.age[s] < this.days * 144) {
        const mother = world.ledger.get(L.motherId[s] || (world.ledger.get(L.id[s])?.mother ?? 0));
        const born = world.tick - L.age[s];
        if (mother && mother.born < born) mothers++, motherAges += (born - mother.born) / 144;
      }
      if (!sea.has(root)) nativeSum += L.gen[s], natives++;
      for (let g = 0; g < GENES; g++) {
        const v = L.genome[s * GENES + g];
        genes[g] += v;
        if (mine) lineGenes[g] += v;
      }
      const diet = L.genome[s * GENES + Gene.Diet];
      if (diet < PLANT) plant++;
      else if (diet < MEAT) mixed++;
      else meat++;
      MINDS.forEach((m, k) => {
        mind[k] += L[m][s];
        if (mine) lineMind[k] += L[m][s];
      });
      for (let k = 0; k < TECHS; k++) if (L.know[s * TECHS + k]) {
        holders[k]++;
        if (mine) lineHolders[k]++;
      }
      if (s < this.markId.length && this.markId[s] === L.id[s]) moved += Math.hypot(L.x[s] - this.markX[s], L.y[s] - this.markY[s]), tracked++;
    }
    const n = L.alive;
    const land = world.stat.land;
    let veg = 0, soil = 0, green = 0;
    for (let k = 0; k < land.length; k++) {
      const v = world.vegetation[land[k]];
      veg += v;
      soil += world.soil[land[k]];
      if (v >= 40) green++;
    }
    const census = drainCensus(world);
    const events = drainEvents(world);
    const counts: Record<string, number> = {};
    const day = Math.round((world.tick - this.startTick) / 144);
    for (const e of events) {
      counts[e.type] = (counts[e.type] ?? 0) + 1;
      if (e.significance >= 4) this.notable.push([Math.round((e.tick - this.startTick) / 144), e.title]);
    }
    if (this.notable.length > 400) this.notable.splice(0, this.notable.length - 400);
    const deaths = new Array<number>(7).fill(0);
    for (const list of census.deaths.values()) list.forEach((v, k) => (deaths[k] = (deaths[k] ?? 0) + v));
    let shannon = 0;
    for (const p of pops.values()) shannon -= (p / n) * Math.log(p / n);
    gens.sort((a, b) => a - b);
    const mean = (a: ArrayLike<number>, by: number) => Array.from(a, (v) => (by ? round(v / by, 2) : 0));
    const craft = (key: 'found' | 'taught') => Array.from({ length: TECHS }, (_, t) => world.watch.crafts.find((c) => c.tech === t)?.[key] ?? 0);
    const out: Sample = {
      day, pop: n, kinds: pops.size, firmKinds: [...pops.values()].filter((p) => p >= 10).length, shannon: round(shannon, 3), plant, mixed, meat,
      veg: round(veg / land.length, 2), cover: round(green / land.length, 4), soil: round(soil / land.length, 2), land: land.length,
      animalDays: this.animalDays, births: [...census.births.values()].reduce((a, b) => a + b, 0), deaths, kills: census.kills, hybrids: census.hybrids, arrived: census.arrived ?? 0, events: counts,
      gen: { mean: n ? round(gens.reduce((a, b) => a + b, 0) / n, 2) : 0, median: gens[gens.length >> 1] ?? 0, max: gens[gens.length - 1] ?? 0, native: natives ? round(nativeSum / natives, 2) : 0 },
      motherAge: mothers ? round(motherAges / mothers, 2) : 0,
      mind: mean(mind, n), genes: mean(genes, n), acts: Array.from(this.acts, (v) => (this.seen ? round(v / this.seen, 5) : 0)), moved: tracked ? round(moved / tracked, 2) : 0,
      holders, found: craft('found'), taught: craft('taught'), society: { ...world.watch.society },
      top: [...pops].sort((a, b) => b[1] - a[1]).slice(0, 40), roots: [...byRoot].sort((a, b) => b[1] - a[1]),
      ...(line ? { line: { pop: linePop, genes: mean(lineGenes, linePop), mind: mean(lineMind, linePop), acts: Array.from(this.lineActs, (v) => (this.lineSeen ? round(v / this.lineSeen, 5) : 0)), holders: lineHolders } } : {}),
    };
    this.reset();
    return out;
  }
}

export const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

export function kindsOf(world: World): Kind[] {
  return world.species.map((sp) => ({ id: sp.id, name: sp.name, kind: describeGenome(sp.founder), origin: sp.origin === 'sea' ? 'sea' : sp.hybridOf ? 'hybrid' : sp.parent === null ? 'founder' : 'split', parent: sp.parent, from: Math.round(sp.originTick / 144), until: sp.extinctTick === null ? null : Math.round(sp.extinctTick / 144), peak: sp.peak }));
}

export const names = { techs: TECHNIQUES.map((t) => t.name as string) };
