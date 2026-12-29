/**
 * Binary checkpoint format.
 *
 *   "GNS1" | u32 headerLength | header JSON (utf-8) | sections…
 *
 * The header lists named byte sections in order, so later phases can add
 * sections (organisms, genomes, structures) without breaking older readers.
 * The static terrain is not stored: it is rebuilt from the seed and, on a growing island, its geology.
 */
import { Rng } from './core.ts';
import { generateStaticWorld, type StaticWorld } from './worldgen.ts';
import { SNAPSHOT_SCHEMA, rebuildDerived, type Fire, type Storm, type World } from './world.ts';
import { LIFE_FIELDS, LIFE_LOG_FIELDS, Life, type SpeciesInfo } from './organisms.ts';
import { newCensus, newLifeCache, refreshMaps } from './life.ts';
import { newClimate, type Climate, type Legend, type Scar, type Spell } from './upheaval.ts';
import { Ledger } from './annals.ts';
import { newCustoms, reckon, type Customs } from './customs.ts';
import { newWatch, type Watch } from './observatory.ts';
import type { Geology } from './geology.ts';
import { newVolcano, type VolcanoState } from './volcano.ts';

interface Header {
  schema: number;
  seed: number;
  size: number;
  tick: number;
  rng: number[];
  storms: Storm[];
  fires: Fire[];
  drought: World['drought'];
  nextId: number;
  // Added in schema 2 (absent in older checkpoints).
  lifeSeeded?: boolean;
  lifeCount?: number;
  nextOrgId?: number;
  species?: SpeciesInfo[];
  // Added in schema 3.
  volcano?: VolcanoState;
  // Added in schema 4.
  geo?: Geology | null;
  // Added in schema 6.
  spells?: Spell[];
  climate?: Climate;
  scars?: Scar[];
  legend?: Legend | null;
  // Added in schema 7.
  watch?: Watch;
  // Added in schema 8.
  customs?: Customs;
  sections: { name: string; bytes: number }[];
}

const MAGIC = [0x47, 0x4e, 0x53, 0x31]; // "GNS1"

/** `annals: false` leaves out every animal's life record and the family ledger, for viewers that load those apart (see encodeAnnals). */
export function encodeSnapshot(world: World, { annals = true } = {}): Uint8Array {
  const burn = new Uint32Array(world.burnCells.length * 2);
  for (let i = 0; i < world.burnCells.length; i++) {
    burn[i * 2] = world.burnCells[i];
    burn[i * 2 + 1] = world.burnFire[i];
  }
  const delta = new Int32Array(world.heightDelta.size * 2);
  let k = 0;
  for (const [cell, d] of [...world.heightDelta].sort((a, b) => a[0] - b[0])) {
    delta[k++] = cell;
    delta[k++] = d;
  }
  const sections: [string, Uint8Array][] = [
    ['vegetation', world.vegetation],
    ['soil', world.soil],
    ['moisture', world.moisture],
    ['burning', new Uint8Array(burn.buffer)],
    ['heightDelta', new Uint8Array(delta.buffer)],
    ['carrion', world.carrion],
    ...LIFE_FIELDS.map((f): [string, Uint8Array] => [`life.${f}`, world.life.fieldBytes(f, true)]),
    // State that looks derived but is only refreshed periodically, so it must be saved for a
    // resumed world to behave exactly like one that never stopped.
    ...(annals ? annalSections(world) : []),
    ['life.free', bytesOf(Int32Array.from(world.life.free))],
    ['cache.food', bytesOf(world.cache.foodMap)],
    ['cache.low', bytesOf(world.cache.lowFoodMap)],
    ['cache.prey', bytesOf(world.cache.preyMap)],
    ['cache.sea', bytesOf(world.cache.seaMap)],
    ['cache.pollen', bytesOf(world.cache.pollen)],
    ...[...world.cache.maleMap].sort((a, b) => a[0] - b[0]).map(([id, m]): [string, Uint8Array] => [`cache.male.${id}`, bytesOf(m)]),
  ];
  const header: Header = {
    schema: SNAPSHOT_SCHEMA,
    seed: world.seed,
    size: world.size,
    tick: world.tick,
    rng: world.rng.state(),
    storms: world.storms,
    fires: world.fires,
    drought: world.drought,
    nextId: world.nextId,
    lifeSeeded: world.lifeSeeded,
    lifeCount: world.life.count,
    nextOrgId: world.nextOrgId,
    species: world.species,
    volcano: world.volcano,
    geo: world.geo,
    spells: world.spells,
    climate: world.climate,
    scars: world.scars,
    legend: world.legend ?? null,
    watch: world.watch,
    customs: world.customs,
    sections: sections.map(([name, b]) => ({ name, bytes: b.byteLength })),
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const total = 8 + headerBytes.length + sections.reduce((a, [, b]) => a + b.byteLength, 0);
  const out = new Uint8Array(total);
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(4, headerBytes.length, true);
  out.set(headerBytes, 8);
  let off = 8 + headerBytes.length;
  for (const [, b] of sections) {
    out.set(b, off);
    off += b.byteLength;
  }
  return out;
}

const annalSections = (world: World): [string, Uint8Array][] => [...LIFE_LOG_FIELDS.map((f): [string, Uint8Array] => [`life.${f}`, world.life.fieldBytes(f)]), ['ledger', world.ledger.toBytes()]];

/** Every living animal's life record and the family ledger, on their own: loaded beside a snapshot made without them. */
export function encodeAnnals(world: World): Uint8Array {
  const parts = annalSections(world);
  const head = new TextEncoder().encode(JSON.stringify({ tick: world.tick, count: world.life.count, sections: parts.map(([name, b]) => ({ name, bytes: b.byteLength })) }));
  const out = new Uint8Array(4 + head.length + parts.reduce((a, [, b]) => a + b.byteLength, 0));
  new DataView(out.buffer).setUint32(0, head.length, true);
  out.set(head, 4);
  let off = 4 + head.length;
  for (const [, b] of parts) {
    out.set(b, off);
    off += b.byteLength;
  }
  return out;
}

/** Put a file made by `encodeAnnals` back into the world it belongs to. False if it is from another moment. */
export function attachAnnals(world: World, bytes: Uint8Array): boolean {
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + len))) as { tick: number; count: number; sections: { name: string; bytes: number }[] };
  if (head.tick !== world.tick || head.count !== world.life.count) return false;
  let off = 4 + len;
  for (const s of head.sections) {
    const part = bytes.slice(off, off + s.bytes);
    off += s.bytes;
    if (s.name === 'ledger') world.ledger = Ledger.fromBytes(part);
    else new Uint8Array((world.life as unknown as Record<string, Uint8Array>)[s.name.slice(5)].buffer).set(part);
  }
  return true;
}

function bytesOf(a: Int32Array | Float32Array | Uint16Array): Uint8Array {
  return new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
}

export function peekSnapshot(bytes: Uint8Array): { schema: number; seed: number; size: number; tick: number } {
  const h = readHeader(bytes).header;
  return { schema: h.schema, seed: h.seed, size: h.size, tick: h.tick };
}

function readHeader(bytes: Uint8Array): { header: Header; bodyOffset: number } {
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('Not a GENESIS snapshot');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))) as Header;
  if (header.schema > SNAPSHOT_SCHEMA) throw new Error(`Snapshot schema ${header.schema} is newer than this engine`);
  return { header, bodyOffset: 8 + len };
}

/** Rebuild a World from a checkpoint. Pass `stat` to reuse already-generated terrain. */
export function decodeSnapshot(bytes: Uint8Array, stat?: StaticWorld): World {
  const { header, bodyOffset } = readHeader(bytes);
  const sec = new Map<string, Uint8Array>();
  let off = bodyOffset;
  for (const s of header.sections) {
    sec.set(s.name, bytes.slice(off, off + s.bytes));
    off += s.bytes;
  }
  if (off !== bytes.byteLength) throw new Error('Snapshot is truncated or has trailing data');
  const n = header.size * header.size;
  const need = (name: string, len: number): Uint8Array => {
    const b = sec.get(name);
    if (!b || b.byteLength !== len) throw new Error(`Snapshot section "${name}" is missing or the wrong size`);
    return b;
  };
  if (stat && (stat.seed !== header.seed || stat.size !== header.size || stat.revision !== (header.geo?.revision ?? 0))) stat = undefined;
  const burnBytes = sec.get('burning') ?? new Uint8Array(0);
  const burn = new Uint32Array(burnBytes.buffer, burnBytes.byteOffset, burnBytes.byteLength / 4);
  const deltaBytes = sec.get('heightDelta') ?? new Uint8Array(0);
  const delta = new Int32Array(deltaBytes.buffer, deltaBytes.byteOffset, deltaBytes.byteLength / 4);
  const world: World = {
    schema: header.schema,
    seed: header.seed,
    size: header.size,
    tick: header.tick,
    rng: new Rng(header.rng),
    stat: stat ?? generateStaticWorld(header.seed, header.size, header.geo ?? null),
    vegetation: need('vegetation', n),
    soil: need('soil', n),
    moisture: need('moisture', n),
    burnCells: [],
    burnFire: [],
    burnFlag: new Uint8Array(n),
    storms: header.storms,
    fires: header.fires,
    drought: header.drought,
    volcano: header.volcano ?? newVolcano(header.seed),
    geo: header.geo ?? null,
    spells: header.spells ?? [],
    climate: header.climate ?? newClimate(),
    scars: header.scars ?? [],
    legend: header.legend ?? null,
    ledger: Ledger.fromBytes(sec.get('ledger')),
    watch: header.watch ?? newWatch(),
    customs: header.customs ? reckon(header.customs) : newCustoms(),
    nextId: header.nextId,
    heightDelta: new Map(),
    events: [],
    // A checkpoint from before creatures existed simply has no life yet.
    life: header.lifeCount ? Life.fromSections(header.lifeCount, (name) => sec.get(name)) : new Life(),
    species: header.species ?? [],
    carrion: sec.get('carrion') ?? new Uint8Array(n),
    nextOrgId: header.nextOrgId ?? 1,
    lifeSeeded: header.lifeSeeded ?? false,
    census: newCensus(),
    cache: newLifeCache(header.size),
  };
  if (world.carrion.byteLength !== n) throw new Error('Snapshot section "carrion" is the wrong size');
  for (let i = 0; i < burn.length; i += 2) {
    world.burnCells.push(burn[i]);
    world.burnFire.push(burn[i + 1]);
  }
  for (let i = 0; i < delta.length; i += 2) world.heightDelta.set(delta[i], delta[i + 1]);
  rebuildDerived(world);
  const aligned = (name: string): ArrayBuffer | null => {
    const b = sec.get(name);
    return b ? b.slice().buffer : null;
  };
  const free = aligned('life.free');
  if (free) world.life.free = Array.from(new Int32Array(free));
  const food = aligned('cache.food');
  const low = aligned('cache.low');
  const prey = aligned('cache.prey');
  if (food && low && prey && food.byteLength === world.cache.foodMap.byteLength) {
    world.cache.foodMap.set(new Float32Array(food));
    world.cache.lowFoodMap.set(new Float32Array(low));
    world.cache.preyMap.set(new Float32Array(prey));
    // Absent before sea plants existed: it fills at the next day's refresh.
    const sea = aligned('cache.sea');
    if (sea) world.cache.seaMap.set(new Float32Array(sea));
    const pollen = aligned('cache.pollen');
    if (pollen) world.cache.pollen.set(new Float32Array(pollen));
    for (const [name] of sec) {
      if (!name.startsWith('cache.male.')) continue;
      world.cache.maleMap.set(Number(name.slice(11)), new Uint16Array(aligned(name)!));
    }
  } else refreshMaps(world, true);
  return world;
}
