/**
 * Binary checkpoint format.
 *
 *   "GNS1" | u32 headerLength | header JSON (utf-8) | sections…
 *
 * The header lists named byte sections in order, so later phases can add
 * sections (organisms, genomes, structures) without breaking older readers.
 * The static terrain is not stored: it is rebuilt from the seed.
 */
import { Rng } from './core.ts';
import { generateStaticWorld, type StaticWorld } from './worldgen.ts';
import { SNAPSHOT_SCHEMA, rebuildDerived, type Fire, type Storm, type World } from './world.ts';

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
  sections: { name: string; bytes: number }[];
}

const MAGIC = [0x47, 0x4e, 0x53, 0x31]; // "GNS1"

export function encodeSnapshot(world: World): Uint8Array {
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
  if (stat && (stat.seed !== header.seed || stat.size !== header.size)) stat = undefined;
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
    stat: stat ?? generateStaticWorld(header.seed, header.size),
    vegetation: need('vegetation', n),
    soil: need('soil', n),
    moisture: need('moisture', n),
    burnCells: [],
    burnFire: [],
    burnFlag: new Uint8Array(n),
    storms: header.storms,
    fires: header.fires,
    drought: header.drought,
    nextId: header.nextId,
    heightDelta: new Map(),
    events: [],
  };
  for (let i = 0; i < burn.length; i += 2) {
    world.burnCells.push(burn[i]);
    world.burnFire.push(burn[i + 1]);
  }
  for (let i = 0; i < delta.length; i += 2) world.heightDelta.set(delta[i], delta[i + 1]);
  rebuildDerived(world);
  return world;
}
