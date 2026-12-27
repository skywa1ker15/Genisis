/**
 * Replay: a recording of what really happened during the last stretch of a
 * simulation run. The viewer never simulates the world; it plays this back.
 *
 * Every `interval` ticks the recorder notes each creature's position and what
 * it was doing. Only the most recent `maxFrames` frames are kept.
 */
import type { World } from './world.ts';
import { GENES, Gene } from './organisms.ts';
import { visibleAct } from './life.ts';

export const REPLAY_FRAMES = 48;
export const REPLAY_INTERVAL = 5;
/** Positions are stored in 1/64ths of a cell, or on maps too wide for that in two bytes, in the finest fraction that fits. */
const scaleFor = (size: number) => Math.min(64, Math.floor(65535 / size));
/** Action byte for an empty slot. */
export const REPLAY_EMPTY = 255;
/** Set on the action byte when the slot holds a different creature than in the previous frame. */
export const REPLAY_NEW = 0x80;

interface Frame {
  tick: number;
  scale: number;
  n: number;
  x: Uint16Array;
  y: Uint16Array;
  act: Uint8Array;
  /** Appearance of every creature that first occupies its slot in this frame. */
  looks: number[];
}

/** Bytes per appearance record: slot (u32), species (u32), then size, hue, pattern, build, diet genes, growth, armour, tail, crest, swim, wing, neck, horn, venom, glow and sail. */
const LOOK_BYTES = 24;
/** Version 5 recordings had no horn, venom, glow or sail. */
const LOOK_BYTES_V5 = 20;
/** Version 4 recordings had two-byte species. */
const LOOK_BYTES_V4 = 18;
/** Version 3 recordings had no swim, wing or neck. */
const LOOK_BYTES_V3 = 15;
/** Version 2 recordings had no armour, tail or crest. */
const LOOK_BYTES_V2 = 12;
/** Numbers per appearance in a frame's `looks` list. */
const LOOK_FIELDS = 18;

/** What a creature looked like when it entered the recording. */
export interface ReplayLook {
  frame: number;
  slot: number;
  species: number;
  size: number;
  hue: number;
  pattern: number;
  build: number;
  diet: number;
  /** 0..255: how grown it was (255 = adult). */
  grown: number;
  armor: number;
  tail: number;
  crest: number;
  swim: number;
  wing: number;
  neck: number;
  horn: number;
  venom: number;
  glow: number;
  sail: number;
}

export interface Replay {
  /** Steps per cell that positions are given in. */
  scale: number;
  interval: number;
  ticks: number[];
  slots: number;
  x: Uint16Array[];
  y: Uint16Array[];
  act: Uint8Array[];
  looks: ReplayLook[];
}

export class ReplayRecorder {
  private frames: Frame[] = [];
  private lastIds = new Uint32Array(0);

  constructor(readonly maxFrames = REPLAY_FRAMES, readonly interval = REPLAY_INTERVAL) {}

  /** Call after every tick. */
  capture = (world: World): void => {
    if (world.tick % this.interval !== 0) return;
    const L = world.life;
    const n = L.count;
    const x = new Uint16Array(n);
    const y = new Uint16Array(n);
    const act = new Uint8Array(n);
    const ids = new Uint32Array(n);
    const looks: number[] = [];
    const scale = scaleFor(world.size);
    for (let s = 0; s < n; s++) {
      const id = L.id[s];
      ids[s] = id;
      if (id === 0) {
        act[s] = REPLAY_EMPTY;
        continue;
      }
      x[s] = Math.round(L.x[s] * scale);
      y[s] = Math.round(L.y[s] * scale);
      const same = s < this.lastIds.length && this.lastIds[s] === id;
      act[s] = visibleAct(world, s) | (same ? 0 : REPLAY_NEW);
      if (!same) {
        const o = s * GENES;
        const grown = Math.min(255, Math.round((L.age[s] / Math.max(1, L.maturity[s])) * 255));
        looks.push(s, L.species[s], L.genome[o + Gene.Size], L.genome[o + Gene.Hue], L.genome[o + Gene.Pattern], L.genome[o + Gene.Build], L.genome[o + Gene.Diet], grown, L.genome[o + Gene.Armor], L.genome[o + Gene.Tail], L.genome[o + Gene.Crest], L.genome[o + Gene.Swim], L.genome[o + Gene.Wing], L.genome[o + Gene.Neck], L.genome[o + Gene.Horn], L.genome[o + Gene.Venom], L.genome[o + Gene.Glow], L.genome[o + Gene.Sail]);
      }
    }
    this.lastIds = ids;
    this.frames.push({ tick: world.tick, scale, n, x, y, act, looks });
    if (this.frames.length > this.maxFrames) {
      // The oldest frame falls away: fold its appearances into the new first frame so nothing is anonymous.
      const gone = this.frames.shift()!;
      const first = this.frames[0];
      const known = new Set<number>();
      for (let i = 0; i < first.looks.length; i += LOOK_FIELDS) known.add(first.looks[i]);
      for (let i = 0; i < gone.looks.length; i += LOOK_FIELDS) {
        const slot = gone.looks[i];
        if (!known.has(slot) && slot < first.n && first.act[slot] !== REPLAY_EMPTY) first.looks.push(...gone.looks.slice(i, i + LOOK_FIELDS));
      }
    }
  };

  get length(): number {
    return this.frames.length;
  }

  /** Serialise. Bytes are grouped by kind across all frames, which compresses far better than per-frame records. */
  encode(): Uint8Array {
    const frames = this.frames;
    const slots = frames.reduce((m, f) => Math.max(m, f.n), 0);
    const lookCount = frames.reduce((a, f) => a + f.looks.length / LOOK_FIELDS, 0);
    const header = new TextEncoder().encode(JSON.stringify({ v: 7, interval: this.interval, scale: frames[0]?.scale ?? 64, ticks: frames.map((f) => f.tick), slots, looks: lookCount }));
    const plane = frames.length * slots;
    const out = new Uint8Array(8 + header.length + plane * 5 + lookCount * (LOOK_BYTES + 1));
    out.set([0x47, 0x4e, 0x52, 0x31], 0); // "GNR1"
    new DataView(out.buffer).setUint32(4, header.length, true);
    out.set(header, 8);
    const base = 8 + header.length;
    out.fill(REPLAY_EMPTY, base, base + plane);
    // Positions are kept as the step from the frame before: most animals are standing still, and nothing packs like nothing.
    const zz = (d: number) => ((d << 17) >> 16) ^ ((d << 16) >> 31); // small steps either way become small numbers
    frames.forEach((f, k) => {
      const o = k * slots;
      const p = k > 0 ? frames[k - 1] : null;
      for (let s = 0; s < f.n; s++) {
        const known = p !== null && s < p.n;
        const dx = zz((f.x[s] - (known ? p.x[s] : 0)) & 0xffff) & 0xffff;
        const dy = zz((f.y[s] - (known ? p.y[s] : 0)) & 0xffff) & 0xffff;
        out[base + o + s] = f.act[s];
        out[base + plane + o + s] = dx >> 8;
        out[base + plane * 2 + o + s] = dy >> 8;
        out[base + plane * 3 + o + s] = dx & 255;
        out[base + plane * 4 + o + s] = dy & 255;
      }
    });
    const view = new DataView(out.buffer);
    let p = base + plane * 5;
    frames.forEach((f, k) => {
      for (let i = 0; i < f.looks.length; i += LOOK_FIELDS) {
        out[p] = k;
        view.setUint32(p + 1, f.looks[i], true);
        view.setUint32(p + 5, f.looks[i + 1], true);
        for (let j = 0; j < LOOK_FIELDS - 2; j++) out[p + 9 + j] = f.looks[i + 2 + j];
        p += LOOK_BYTES + 1;
      }
    });
    return out;
  }
}

export function decodeReplay(bytes: Uint8Array): Replay {
  if (bytes[0] !== 0x47 || bytes[1] !== 0x4e || bytes[2] !== 0x52 || bytes[3] !== 0x31) throw new Error('Not a GENESIS replay');
  const len = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))) as { v?: number; interval: number; scale?: number; ticks: number[]; slots: number; looks?: number };
  const lookBytes = (h.v ?? 2) >= 6 ? LOOK_BYTES : h.v === 5 ? LOOK_BYTES_V5 : h.v === 4 ? LOOK_BYTES_V4 : h.v === 3 ? LOOK_BYTES_V3 : LOOK_BYTES_V2;
  const steps = (h.v ?? 2) >= 7;
  const base = 8 + len;
  const frames = h.ticks.length;
  const plane = frames * h.slots;
  const lookCount = h.looks ?? 0;
  if (bytes.byteLength !== base + plane * 5 + lookCount * (lookBytes + 1)) throw new Error('Replay is truncated');
  const out: Replay = { interval: h.interval, scale: h.scale ?? 64, ticks: h.ticks, slots: h.slots, x: [], y: [], act: [], looks: [] };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0, p = base + plane * 5; i < lookCount; i++, p += lookBytes + 1) {
    const old = lookBytes === LOOK_BYTES_V2;
    const limbs = lookBytes >= LOOK_BYTES_V4;
    const wide = lookBytes >= LOOK_BYTES_V5;
    const novel = lookBytes === LOOK_BYTES;
    // Where the traits begin.
    const q = p + (wide ? 9 : 7);
    out.looks.push({
      frame: bytes[p],
      slot: view.getUint32(p + 1, true),
      species: wide ? view.getUint32(p + 5, true) : view.getUint16(p + 5, true),
      size: bytes[q],
      hue: bytes[q + 1],
      pattern: bytes[q + 2],
      build: bytes[q + 3],
      diet: bytes[q + 4],
      grown: bytes[q + 5],
      // Older recordings carry no body plan: draw a plain, modest-tailed body.
      armor: old ? 0 : bytes[q + 6],
      tail: old ? 80 : bytes[q + 7],
      crest: old ? 0 : bytes[q + 8],
      swim: limbs ? bytes[q + 9] : 0,
      wing: limbs ? bytes[q + 10] : 0,
      neck: limbs ? bytes[q + 11] : 0,
      horn: novel ? bytes[q + 12] : 0,
      venom: novel ? bytes[q + 13] : 0,
      glow: novel ? bytes[q + 14] : 0,
      sail: novel ? bytes[q + 15] : 0,
    });
  }
  for (let k = 0; k < frames; k++) {
    const o = k * h.slots;
    const x = new Uint16Array(h.slots);
    const y = new Uint16Array(h.slots);
    for (let s = 0; s < h.slots; s++) {
      const vx = (bytes[base + plane + o + s] << 8) | bytes[base + plane * 3 + o + s];
      const vy = (bytes[base + plane * 2 + o + s] << 8) | bytes[base + plane * 4 + o + s];
      if (steps) {
        // An empty slot took no part: its place in the frame before is zero.
        x[s] = ((vx >>> 1) ^ -(vx & 1)) + (k > 0 ? out.x[k - 1][s] : 0);
        y[s] = ((vy >>> 1) ^ -(vy & 1)) + (k > 0 ? out.y[k - 1][s] : 0);
      } else {
        x[s] = vx;
        y[s] = vy;
      }
    }
    out.x.push(x);
    out.y.push(y);
    out.act.push(bytes.slice(base + o, base + o + h.slots));
  }
  return out;
}
