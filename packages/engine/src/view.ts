/**
 * The world as its visitors need it, in pieces that are fetched when somebody asks for them:
 *
 *   view     the land, its weather and its news: enough to draw the island, and small
 *   detail   exact fields, every animal's whereabouts and kind, the census of kinds
 *   block    everything about the animals of PAGE neighbouring slots
 *   ledger   the family records
 *
 * The terrain travels ready-made in the view, so no visitor has to grow the planet from its seed.
 */
import { Rng } from './core.ts';
import { LIFE_FIELDS, LIFE_LOG_FIELDS, Life, TECHS, type SpeciesInfo } from './organisms.ts';
import { SEA_LEVEL, SHALLOW_DEPTH, Water, type StaticWorld } from './worldgen.ts';
import { rebuildDerived, type World } from './world.ts';
import { newCensus, newLifeCache } from './life.ts';
import { speciesStats, type SpeciesStats } from './describe.ts';
import { Ledger } from './annals.ts';
import { newCustoms, reckon } from './customs.ts';
import { newWatch } from './observatory.ts';

/** Slots to a block of animals. */
export const PAGE = 2048;

/** What a world loaded piece by piece has so far. */
export interface Pieces {
  detail: boolean;
  blocks: Set<number>;
  ledger: boolean;
  /** Where the animal known by name stands in memory, or -1. */
  legendSlot: number;
}

// ------------------------------------------------------------------ packing ---
type Part = [name: string, bytes: Uint8Array];
const bytesOf = (a: ArrayBufferView): Uint8Array => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

/** u32 header length | header JSON | sections, in the order the header lists them. */
function pack(header: object, parts: Part[]): Uint8Array {
  const head = new TextEncoder().encode(JSON.stringify({ ...header, sections: parts.map(([name, b]) => [name, b.byteLength]) }));
  const out = new Uint8Array(4 + head.length + parts.reduce((a, [, b]) => a + b.byteLength, 0));
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  let o = 4 + head.length;
  for (const [, b] of parts) {
    out.set(b, o);
    o += b.byteLength;
  }
  return out;
}
function unpack<T>(bytes: Uint8Array): { head: T; get: (name: string) => Uint8Array<ArrayBuffer> } {
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + len))) as T & { sections: [string, number][] };
  const at = new Map<string, [number, number]>();
  let o = 4 + len;
  for (const [name, n] of head.sections) {
    at.set(name, [o, n]);
    o += n;
  }
  if (o !== bytes.byteLength) throw new Error('The file is truncated');
  return {
    head,
    get: (name) => {
      const p = at.get(name);
      if (!p) throw new Error(`The file has no "${name}"`);
      return bytes.slice(p[0], p[0] + p[1]) as Uint8Array<ArrayBuffer>;
    },
  };
}

/** Each value as its step from what its neighbours to the west and north foretell. */
function foretell(v: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] - (i % size ? (i >= size ? v[i - 1] + v[i - size] - v[i - size - 1] : v[i - 1]) : i >= size ? v[i - size] : 0);
  return out;
}
function retell(v: Uint8Array, size: number): void {
  for (let x = 1; x < size; x++) v[x] += v[x - 1];
  for (let i = size; i < v.length; ) {
    v[i] += v[i - size];
    i++;
    for (const end = i + size - 1; i < end; i++) v[i] += v[i - 1] + v[i - size] - v[i - size - 1];
  }
}
/** The same for two-byte values, whose high and low bytes are kept apart. */
function foretell16(v: Uint16Array, size: number): Uint8Array {
  const n = v.length;
  const out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) {
    const d = ((v[i] - (i % size ? (i >= size ? v[i - 1] + v[i - size] - v[i - size - 1] : v[i - 1]) : i >= size ? v[i - size] : 0)) << 16) >> 16;
    const z = ((d << 1) ^ (d >> 15)) & 0xffff;
    out[i] = z >> 8;
    out[n + i] = z & 255;
  }
  return out;
}
function retell16(b: Uint8Array, size: number): Uint16Array<ArrayBuffer> {
  const n = b.length / 2;
  const v = new Uint16Array(n);
  const step = (i: number): number => {
    const z = (b[i] << 8) | b[n + i];
    return (z >>> 1) ^ -(z & 1);
  };
  v[0] = step(0);
  for (let x = 1; x < size; x++) v[x] = step(x) + v[x - 1];
  for (let i = size; i < n; ) {
    v[i] = step(i) + v[i - size];
    i++;
    for (const end = i + size - 1; i < end; i++) v[i] = step(i) + v[i - 1] + v[i - size] - v[i - size - 1];
  }
  return v;
}

// --------------------------------------------------------------------- view ---
/** Steps to one unit of height; eight times coarser under the sea, whose deepest floor nobody can see. */
const HEIGHT_STEPS = 16383;
const SEEN_DEPTH = 0.19;
const TEMP_FROM = -22;
const TEMP_STEPS = 4;

interface ViewHead {
  v: 1;
  schema: number;
  seed: number;
  size: number;
  tick: number;
  storms: World['storms'];
  fires: World['fires'];
  drought: World['drought'];
  volcano: World['volcano'];
  geo: World['geo'];
  spells: World['spells'];
  climate: World['climate'];
  scars: World['scars'];
  legend: World['legend'];
  legendSlot: number;
  alive: number;
  slots: number;
  nextOrgId: number;
  kinds: [number, string][];
  cone: StaticWorld['volcano'];
  revision: number;
}

export function encodeView(world: World): Uint8Array {
  const { size, stat, life: L } = world;
  const n = size * size;
  const height = new Uint16Array(n);
  const floor = SEA_LEVEL - SEEN_DEPTH;
  const sea = Math.round(SEA_LEVEL * HEIGHT_STEPS);
  for (let i = 0; i < n; i++) {
    const wet = stat.water[i] === Water.Ocean;
    const h = Math.round(Math.max(wet ? floor : 0, stat.height[i]) * HEIGHT_STEPS);
    // Rounding must not lift the sea bed over the shallows' edge, nor drop a beach below the sea.
    height[i] = wet ? sea - Math.round((sea - h) / 8) * 8 : h;
  }
  const lakes: number[] = [];
  const byte = (f: (i: number) => number): Uint8Array => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = f(i);
    return out;
  };
  for (let i = 0; i < n; i++) if (stat.water[i] === Water.Lake) lakes.push(Math.round(stat.waterLevel[i] * 65535));
  const dry = (i: number) => stat.water[i] !== Water.Ocean;
  const head: ViewHead = {
    v: 1,
    schema: world.schema,
    seed: world.seed,
    size,
    tick: world.tick,
    storms: world.storms,
    fires: world.fires,
    drought: world.drought,
    volcano: world.volcano,
    geo: world.geo,
    spells: world.spells,
    climate: world.climate,
    scars: world.scars,
    legend: world.legend ?? null,
    legendSlot: world.legend ? L.id.subarray(0, L.count).indexOf(world.legend.id) : -1,
    alive: L.alive,
    slots: L.count,
    nextOrgId: world.nextOrgId,
    kinds: world.species.map((s) => [s.id, s.name]),
    cone: stat.volcano,
    revision: stat.revision,
  };
  return pack(head, [
    ['height', foretell16(height, size)],
    ['water', stat.water],
    ['river', stat.river],
    ['lakes', bytesOf(Uint16Array.from(lakes))],
    ['rain', foretell(byte((i) => (dry(i) ? Math.round(stat.rainBase[i] * 63) : 0)), size)],
    ['temp', foretell(byte((i) => Math.min(255, Math.max(0, Math.round((stat.baseTemp[i] - TEMP_FROM) * TEMP_STEPS)))), size)],
    ['prox', byte((i) => (stat.waterProx[i] > 60 ? 2 : stat.waterProx[i] > 40 ? 1 : 0))],
    ['bank', byte((i) => Math.min(3, stat.waterDist[i]))],
    ['volcanic', foretell(stat.volcanic, size)],
    ['vegetation', byte((i) => Math.min(255, Math.round(world.vegetation[i] / 4) * 4))],
    ['moisture', foretell(byte((i) => Math.min(255, Math.round(world.moisture[i] / 8) * 8)), size)],
    ['burning', bytesOf(Uint32Array.from(world.burnCells.flatMap((c, k) => [c, world.burnFire[k]])))],
  ]);
}

/** A world to look at: it has its land and weather, but of its animals only how many there are. */
export function decodeView(bytes: Uint8Array): World {
  const { head: h, get } = unpack<ViewHead>(bytes);
  const { size } = h;
  const n = size * size;
  const steps = retell16(get('height'), size);
  const height = new Float32Array(n);
  for (let i = 0; i < n; i++) height[i] = steps[i] / HEIGHT_STEPS;
  const water = get('water');
  const lakes = new Uint16Array(get('lakes').buffer);
  const waterLevel = height.slice();
  const rainBase = new Float32Array(n);
  const rain = get('rain');
  retell(rain, size);
  const baseTemp = new Float32Array(n);
  const temp = get('temp');
  retell(temp, size);
  const waterProx = get('prox');
  const waterDist = get('bank');
  let lake = 0;
  let dry = 0;
  let shallows = 0;
  for (let i = 0; i < n; i++) {
    if (water[i] === Water.Lake) waterLevel[i] = lakes[lake++] / 65535;
    else if (water[i] !== Water.Ocean) dry++;
    else {
      waterLevel[i] = SEA_LEVEL;
      if (height[i] > SEA_LEVEL - SHALLOW_DEPTH) shallows++;
    }
    rainBase[i] = rain[i] / 63;
    baseTemp[i] = temp[i] / TEMP_STEPS + TEMP_FROM;
    waterProx[i] *= 50; // 0, 50 and 100 fall on the same sides of every line that is drawn through it
  }
  const land = new Uint32Array(dry);
  const shallow = new Uint32Array(shallows);
  for (let i = 0, a = 0, b = 0; i < n; i++) {
    if (water[i] === Water.Ocean) {
      if (height[i] > SEA_LEVEL - SHALLOW_DEPTH) shallow[b++] = i;
    } else if (water[i] !== Water.Lake) land[a++] = i;
  }
  const volcanic = get('volcanic');
  retell(volcanic, size);
  const moisture = get('moisture');
  retell(moisture, size);
  const burn = new Uint32Array(get('burning').buffer);
  const life = new Life(1);
  life.alive = h.alive;
  const world: World = {
    schema: h.schema,
    seed: h.seed,
    size,
    tick: h.tick,
    rng: Rng.fromSeed(h.seed),
    stat: { seed: h.seed, size, height, waterLevel, water, river: get('river'), slope: slopes(height, size, h.geo?.base.size ?? size), rainBase, baseTemp, waterProx, land, waterDist, volcano: h.cone, volcanic, shallow, revision: h.revision },
    vegetation: get('vegetation'),
    soil: new Uint8Array(0),
    moisture,
    burnCells: [],
    burnFire: [],
    burnFlag: new Uint8Array(n),
    storms: h.storms,
    fires: h.fires,
    drought: h.drought,
    volcano: h.volcano,
    geo: h.geo,
    spells: h.spells,
    climate: h.climate,
    scars: h.scars,
    legend: h.legend,
    ledger: new Ledger(),
    watch: newWatch(),
    customs: newCustoms(),
    nextId: 1,
    heightDelta: new Map(),
    events: [],
    life,
    species: h.kinds.map(([id, name]): SpeciesInfo => ({ id, name, founder: [], originTick: 0, parent: null, extinctTick: null, peak: 0, markPop: 0, markTick: 0 })),
    carrion: new Uint8Array(0),
    nextOrgId: h.nextOrgId,
    lifeSeeded: true,
    census: newCensus(),
    cache: newLifeCache(1),
    pieces: { detail: false, blocks: new Set(), ledger: false, legendSlot: h.legendSlot },
  };
  for (let i = 0; i < burn.length; i += 2) {
    world.burnCells.push(burn[i]);
    world.burnFire.push(burn[i + 1]);
  }
  rebuildDerived(world);
  return world;
}

/** Give a view back its workings after it has passed between threads, which carry numbers but not methods. */
export function reviveView(world: World): World {
  const life = new Life(1);
  life.alive = world.life.alive;
  world.life = life;
  world.ledger = new Ledger();
  world.rng = Rng.fromSeed(world.seed);
  return world;
}

/** Steepness, as world generation works it out. */
function slopes(height: Float32Array, size: number, base: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(size * size);
  const scale = base / 6;
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const h = height[i];
      let m = 0;
      if (x > 0) m = Math.abs(h - height[i - 1]);
      if (x < size - 1) m = Math.max(m, Math.abs(h - height[i + 1]));
      if (y > 0) m = Math.max(m, Math.abs(h - height[i - size]));
      if (y < size - 1) m = Math.max(m, Math.abs(h - height[i + size]));
      out[i] = Math.min(1, m * scale);
    }
  }
  return out;
}

// ------------------------------------------------------------------- detail ---
/** What is known of every animal at once: who it is, where, and what the maps and family pages count. */
const ROSTER = ['id', 'species', 'x', 'y', 'age', 'leaderId', 'motherId', 'fatherId', 'ill'] as const;
type Column = Uint8Array | Uint32Array | Float32Array;

interface DetailHead {
  tick: number;
  count: number;
  species: Omit<SpeciesInfo, 'founder'>[];
  kinds: SpeciesStats[];
  watch: World['watch'];
  customs: World['customs'];
}

export function encodeDetail(world: World): Uint8Array {
  const { stat, life: L, size } = world;
  const n = size * size;
  const level = new Uint16Array(n);
  const warm = new Uint16Array(n);
  const rain = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    level[i] = Math.round(Math.min(1, Math.max(0, stat.height[i])) * 65535);
    warm[i] = Math.round((stat.baseTemp[i] + 100) * 100);
    rain[i] = Math.round(Math.min(1, stat.rainBase[i]) * 255);
  }
  const column = (name: (typeof ROSTER)[number]): Uint8Array => {
    const b = L.fieldBytes(name, true);
    const wide = L[name].BYTES_PER_ELEMENT;
    if (wide === 1) return b;
    // Bytes of one rank together: the high ones are nearly all alike.
    const out = new Uint8Array(b.length);
    const rows = b.length / wide;
    for (let k = 0; k < wide; k++) for (let s = 0; s < rows; s++) out[k * rows + s] = b[s * wide + k];
    return out;
  };
  // One bit for each technique known, and one for living by the hunt.
  const marks = new Uint32Array(L.count);
  for (let s = 0; s < L.count; s++) {
    if (!L.id[s]) continue;
    let m = L.hunts[s] ? 0x80000000 : 0;
    for (let t = 0; t < TECHS; t++) if (L.know[s * TECHS + t]) m |= 1 << t;
    marks[s] = m >>> 0;
  }
  const kinds = speciesStats(world);
  const head: DetailHead = { tick: world.tick, count: L.count, species: world.species.map(({ founder: _, ...s }) => s), kinds, watch: world.watch, customs: world.customs };
  return pack(head, [
    ['height', foretell16(level, size)],
    ['temp', foretell16(warm, size)],
    ['rain', foretell(rain, size)],
    ['prox', stat.waterProx],
    ['vegetation', world.vegetation],
    ['moisture', world.moisture],
    ['soil', world.soil],
    ['marks', bytesOf(marks)],
    ['meat', bytesOf(L.meatEff.subarray(0, L.count))],
    ...ROSTER.map((name): Part => [name, column(name)]),
  ]);
}

/** Give a world made by `decodeView` its exact fields and its roll of animals. False if the file is from another moment. */
export function attachDetail(world: World, bytes: Uint8Array): boolean {
  const { head, get } = unpack<DetailHead>(bytes);
  if (!world.pieces || head.tick !== world.tick) return false;
  const { size, stat } = world;
  const n = size * size;
  const level = retell16(get('height'), size);
  const warm = retell16(get('temp'), size);
  const rain = get('rain');
  retell(rain, size);
  for (let i = 0; i < n; i++) {
    stat.height[i] = level[i] / 65535;
    if (stat.water[i] !== Water.Ocean && stat.water[i] !== Water.Lake) stat.waterLevel[i] = stat.height[i];
    stat.baseTemp[i] = warm[i] / 100 - 100;
    stat.rainBase[i] = rain[i] / 255;
  }
  stat.slope = slopes(stat.height, size, world.geo?.base.size ?? size);
  stat.waterProx = get('prox');
  world.vegetation = get('vegetation');
  world.moisture = get('moisture');
  world.soil = get('soil');
  const L = new Life(Math.max(1, head.count));
  L.count = head.count;
  L.alive = world.life.alive;
  const self = L as unknown as Record<string, Column>;
  for (const name of ROSTER) {
    const b = get(name);
    const to = new Uint8Array(self[name].buffer);
    const wide = self[name].BYTES_PER_ELEMENT;
    const rows = head.count;
    if (wide === 1) to.set(b);
    else for (let k = 0; k < wide; k++) for (let s = 0; s < rows; s++) to[s * wide + k] = b[k * rows + s];
  }
  const marks = new Uint32Array(get('marks').buffer);
  L.meatEff.set(new Float32Array(get('meat').buffer));
  for (let s = 0; s < head.count; s++) {
    L.hunts[s] = marks[s] >>> 31;
    if (marks[s] & 0x7fffffff) for (let t = 0; t < TECHS; t++) if (marks[s] & (1 << t)) L.know[s * TECHS + t] = 1;
  }
  world.life = L;
  world.species = head.species.map((s) => ({ ...s, founder: [] }));
  world.digest = head.kinds;
  world.watch = head.watch;
  world.customs = reckon(head.customs);
  world.pieces.detail = true;
  return true;
}

// ------------------------------------------------------------------- blocks ---
export const blockOf = (slot: number): number => Math.floor(slot / PAGE);
export const blockCount = (slots: number): number => Math.ceil(slots / PAGE);

/** Everything recorded about the animals of one block. */
export function encodeBlock(world: World, block: number): Uint8Array {
  const L = world.life;
  const from = block * PAGE;
  const to = Math.min(L.count, from + PAGE);
  const parts = [...LIFE_FIELDS, ...LIFE_LOG_FIELDS].map((name): Part => {
    const all = L.fieldBytes(name);
    const per = all.byteLength / Math.max(1, L.count);
    return [name, all.subarray(from * per, to * per)];
  });
  return pack({ tick: world.tick, from, to, mindless: L.mindless, tame: L.tame }, parts);
}

export function attachBlock(world: World, bytes: Uint8Array): boolean {
  const { head, get } = unpack<{ tick: number; from: number; to: number; mindless: boolean; tame: boolean }>(bytes);
  if (!world.pieces?.detail || head.tick !== world.tick) return false;
  const L = world.life;
  const self = L as unknown as Record<string, Uint8Array>;
  for (const name of [...LIFE_FIELDS, ...LIFE_LOG_FIELDS]) {
    const b = get(name);
    new Uint8Array(self[name].buffer).set(b, (b.byteLength / Math.max(1, head.to - head.from)) * head.from);
  }
  L.mindless = head.mindless;
  L.tame = head.tame;
  for (let s = head.from; s < head.to; s++) if (L.id[s]) L.derive(s);
  world.pieces.blocks.add(head.from / PAGE);
  return true;
}

// ------------------------------------------------------------------- ledger ---
export const encodeLedger = (world: World): Uint8Array => pack({ tick: world.tick }, [['ledger', world.ledger.toBytes()]]);

export function attachLedger(world: World, bytes: Uint8Array): boolean {
  const { head, get } = unpack<{ tick: number }>(bytes);
  if (head.tick !== world.tick) return false;
  world.ledger = Ledger.fromBytes(get('ledger'));
  if (world.pieces) world.pieces.ledger = true;
  return true;
}
