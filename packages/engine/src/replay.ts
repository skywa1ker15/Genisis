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
/** Set on the action byte of a recording while the creature is sick. */
export const REPLAY_ILL = 0x40;
/** What is left of the action byte once the marks above are taken off. */
export const REPLAY_ACT = 0x3f;
/** Most animal-moments in one recording: the more animals there are, the shorter it gets, down to MIN_FRAMES. Keeps it quick to fetch and small in memory. */
const MOMENTS = 12e6;
const MIN_FRAMES = 12;

/** Genes and growth kept per appearance, in this order. */
export const LOOK_GENES = ['size', 'hue', 'pattern', 'build', 'diet', 'grown', 'armor', 'tail', 'crest', 'swim', 'wing', 'neck', 'horn', 'venom', 'glow', 'sail'] as const;
const LOOKS = LOOK_GENES.length;

/** The appearance of every creature that first takes its slot in one frame, in rows of LOOK_GENES. */
export interface RecordedLooks {
  n: number;
  slot: Uint32Array;
  species: Uint32Array;
  genes: Uint8Array;
}
export interface RecordedFrame {
  tick: number;
  x: Uint16Array;
  y: Uint16Array;
  act: Uint8Array;
  looks: RecordedLooks;
}
/** A recording as the 3D view plays it: packed numbers only, and frames may still be arriving at its end. */
export interface Recording {
  /** Steps per cell that positions are given in. */
  scale: number;
  interval: number;
  slots: number;
  /** When each frame was taken, those still to arrive included. */
  ticks: number[];
  frames: RecordedFrame[];
}

const newLooks = (n: number): RecordedLooks => ({ n, slot: new Uint32Array(n), species: new Uint32Array(n), genes: new Uint8Array(n * LOOKS) });

/** Bytes per appearance record: slot (u32), species (u32), then the LOOK_GENES. */
const LOOK_BYTES = 24;
/** Version 5 recordings had no horn, venom, glow or sail. */
const LOOK_BYTES_V5 = 20;
/** Version 4 recordings had two-byte species. */
const LOOK_BYTES_V4 = 18;
/** Version 3 recordings had no swim, wing or neck. */
const LOOK_BYTES_V3 = 15;
/** Version 2 recordings had no armour, tail or crest. */
const LOOK_BYTES_V2 = 12;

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
  private frames: RecordedFrame[] = [];
  private scale = 64;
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
    const ids = L.id.slice(0, n);
    const scale = scaleFor(world.size);
    // The map has widened: what was recorded before no longer fits it.
    if (this.frames.length && scale !== this.scale) {
      this.frames = [];
      this.lastIds = new Uint32Array(0);
    }
    this.scale = scale;
    const last = this.lastIds;
    let fresh = 0;
    for (let s = 0; s < n; s++) {
      const id = ids[s];
      if (id === 0) {
        act[s] = REPLAY_EMPTY;
        continue;
      }
      x[s] = Math.round(L.x[s] * scale);
      y[s] = Math.round(L.y[s] * scale);
      const same = s < last.length && last[s] === id;
      act[s] = visibleAct(world, s) | (L.ill[s] > 0 ? REPLAY_ILL : 0) | (same ? 0 : REPLAY_NEW);
      if (!same) fresh++;
    }
    const looks = newLooks(fresh);
    for (let s = 0, k = 0; s < n; s++) if (ids[s] !== 0 && act[s] & REPLAY_NEW) writeLook(looks, k++, world, s);
    this.lastIds = ids;
    this.frames.push({ tick: world.tick, x, y, act, looks });
    while (this.frames.length > Math.min(this.maxFrames, Math.max(MIN_FRAMES, Math.floor(MOMENTS / Math.max(1, n))))) this.drop();
  };

  /** The oldest frame falls away: fold its appearances into the new first frame so nothing is anonymous. */
  private drop(): void {
    const gone = this.frames.shift()!;
    const first = this.frames[0];
    if (!first) return;
    const known = new Uint8Array(first.act.length);
    for (let i = 0; i < first.looks.n; i++) known[first.looks.slot[i]] = 1;
    const keep: number[] = [];
    for (let i = 0; i < gone.looks.n; i++) {
      const slot = gone.looks.slot[i];
      if (slot < first.act.length && !known[slot] && first.act[slot] !== REPLAY_EMPTY) keep.push(i);
    }
    const all = newLooks(first.looks.n + keep.length);
    all.slot.set(first.looks.slot);
    all.species.set(first.looks.species);
    all.genes.set(first.looks.genes);
    keep.forEach((i, k) => {
      const at = first.looks.n + k;
      all.slot[at] = gone.looks.slot[i];
      all.species[at] = gone.looks.species[i];
      all.genes.set(gone.looks.genes.subarray(i * LOOKS, (i + 1) * LOOKS), at * LOOKS);
    });
    first.looks = all;
  }

  get length(): number {
    return this.frames.length;
  }

  recording(): Recording {
    return { scale: this.scale, interval: this.interval, slots: this.frames.reduce((m, f) => Math.max(m, f.act.length), 0), ticks: this.frames.map((f) => f.tick), frames: this.frames };
  }

  encode(): Uint8Array {
    return encodeRecording(this.recording());
  }
}

function writeLook(out: RecordedLooks, k: number, world: World, s: number): void {
  const L = world.life;
  const g = L.genome;
  const o = s * GENES;
  out.slot[k] = s;
  out.species[k] = L.species[s];
  const grown = Math.min(255, Math.round((L.age[s] / Math.max(1, L.maturity[s])) * 255));
  out.genes.set([g[o + Gene.Size], g[o + Gene.Hue], g[o + Gene.Pattern], g[o + Gene.Build], g[o + Gene.Diet], grown, g[o + Gene.Armor], g[o + Gene.Tail], g[o + Gene.Crest], g[o + Gene.Swim], g[o + Gene.Wing], g[o + Gene.Neck], g[o + Gene.Horn], g[o + Gene.Venom], g[o + Gene.Glow], g[o + Gene.Sail]], k * LOOKS);
}

/** One still moment: everyone where the world has them now. */
export function stillRecording(world: World): Recording {
  const rec = new ReplayRecorder(1, 1);
  rec.capture(world);
  return rec.recording();
}

const zigzag = (d: number): number => (((d << 17) >> 16) ^ ((d << 16) >> 31)) & 0xffff; // small steps either way become small numbers

/** Serialise, frame after frame so that it can be played while the rest is still arriving; within a frame, bytes of one sort stand together, which packs far better. */
export function encodeRecording(r: Recording): Uint8Array {
  const { slots, frames } = r;
  const header = new TextEncoder().encode(JSON.stringify({ v: 8, interval: r.interval, scale: r.scale, ticks: r.ticks, slots, looks: frames.map((f) => f.looks.n) }));
  const out = new Uint8Array(8 + header.length + frames.reduce((a, f) => a + slots * 5 + f.looks.n * LOOK_BYTES, 0));
  out.set([0x47, 0x4e, 0x52, 0x31], 0); // "GNR1"
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let p = 8 + header.length;
  frames.forEach((f, k) => {
    const was = k > 0 ? frames[k - 1] : null;
    const n = f.act.length;
    out.fill(REPLAY_EMPTY, p, p + slots);
    out.set(f.act, p);
    // Positions are kept as the step from the frame before: most animals are standing still, and nothing packs like nothing.
    for (let s = 0; s < n; s++) {
      const known = was !== null && s < was.act.length;
      const dx = zigzag(f.x[s] - (known ? was.x[s] : 0));
      const dy = zigzag(f.y[s] - (known ? was.y[s] : 0));
      out[p + slots + s] = dx >> 8;
      out[p + slots * 2 + s] = dy >> 8;
      out[p + slots * 3 + s] = dx & 255;
      out[p + slots * 4 + s] = dy & 255;
    }
    if (was) for (let s = n; s < was.act.length; s++) { // gone from the end of memory: back to nought
      const dx = zigzag(-was.x[s]);
      const dy = zigzag(-was.y[s]);
      out[p + slots + s] = dx >> 8;
      out[p + slots * 2 + s] = dy >> 8;
      out[p + slots * 3 + s] = dx & 255;
      out[p + slots * 4 + s] = dy & 255;
    }
    p += slots * 5;
    const { n: m, slot, species, genes } = f.looks;
    for (let i = 0; i < m; i++) {
      for (let b = 0; b < 4; b++) {
        out[p + m * b + i] = slot[i] >>> (b * 8);
        out[p + m * (4 + b) + i] = species[i] >>> (b * 8);
      }
      for (let g = 0; g < LOOKS; g++) out[p + m * (8 + g) + i] = genes[i * LOOKS + g];
    }
    p += m * LOOK_BYTES;
  });
  return out;
}

/** Reads a recording as its bytes arrive. Older recordings cannot be cut up and come out whole at the end. */
export class ReplayReader {
  /** Set as soon as the header has been read. */
  recording: Recording | null = null;
  private held: Uint8Array[] = [];
  private size = 0;
  private looks: number[] | null = null;

  /** Returns the frames that became complete. */
  push(bytes: Uint8Array): RecordedFrame[] {
    this.held.push(bytes);
    this.size += bytes.byteLength;
    if (!this.recording) this.start();
    const out: RecordedFrame[] = [];
    const r = this.recording;
    if (!r || !this.looks) return out;
    while (r.frames.length < r.ticks.length) {
      const m = this.looks[r.frames.length];
      const need = r.slots * 5 + m * LOOK_BYTES;
      if (this.size < need) break;
      const all = this.take(need);
      const f = readFrame(all, r.slots, m, r.ticks[r.frames.length], r.frames[r.frames.length - 1] ?? null);
      r.frames.push(f);
      out.push(f);
    }
    return out;
  }

  /** Nothing more is coming. */
  end(): RecordedFrame[] {
    if (!this.looks) {
      this.recording = recordingOf(decodeReplay(this.take(this.size)));
      return this.recording.frames;
    }
    if (this.recording!.frames.length !== this.recording!.ticks.length || this.size) throw new Error('Replay is truncated');
    return [];
  }

  private take(n: number): Uint8Array {
    const all = this.held.length === 1 ? this.held[0] : new Uint8Array(this.size);
    if (this.held.length !== 1) {
      let o = 0;
      for (const b of this.held) {
        all.set(b, o);
        o += b.byteLength;
      }
    }
    this.held = n < all.byteLength ? [all.subarray(n)] : [];
    this.size -= n;
    return all.subarray(0, n);
  }

  private start(): void {
    if (this.size < 8) return;
    const all = this.take(this.size);
    this.held = [all];
    this.size = all.byteLength;
    const len = headerLength(all);
    if (all.byteLength < 8 + len) return;
    const h = JSON.parse(new TextDecoder().decode(all.subarray(8, 8 + len))) as { v?: number; interval: number; scale: number; ticks: number[]; slots: number; looks: number[] };
    if ((h.v ?? 2) < 8) return;
    this.take(8 + len);
    this.looks = h.looks;
    this.recording = { scale: h.scale, interval: h.interval, slots: h.slots, ticks: h.ticks, frames: [] };
  }
}

function headerLength(bytes: Uint8Array): number {
  if (bytes[0] !== 0x47 || bytes[1] !== 0x4e || bytes[2] !== 0x52 || bytes[3] !== 0x31) throw new Error('Not a GENESIS replay');
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
}

function readFrame(b: Uint8Array, slots: number, m: number, tick: number, was: RecordedFrame | null): RecordedFrame {
  const x = new Uint16Array(slots);
  const y = new Uint16Array(slots);
  for (let s = 0; s < slots; s++) {
    const vx = (b[slots + s] << 8) | b[slots * 3 + s];
    const vy = (b[slots * 2 + s] << 8) | b[slots * 4 + s];
    x[s] = ((vx >>> 1) ^ -(vx & 1)) + (was ? was.x[s] : 0);
    y[s] = ((vy >>> 1) ^ -(vy & 1)) + (was ? was.y[s] : 0);
  }
  const looks = newLooks(m);
  const p = slots * 5;
  for (let i = 0; i < m; i++) {
    looks.slot[i] = b[p + i] | (b[p + m + i] << 8) | (b[p + m * 2 + i] << 16) | (b[p + m * 3 + i] << 24);
    looks.species[i] = b[p + m * 4 + i] | (b[p + m * 5 + i] << 8) | (b[p + m * 6 + i] << 16) | (b[p + m * 7 + i] << 24);
  }
  for (let g = 0; g < LOOKS; g++) for (let i = 0, q = p + m * (8 + g); i < m; i++) looks.genes[i * LOOKS + g] = b[q + i];
  return { tick, x, y, act: b.slice(0, slots), looks };
}

/** The same recording, packed for the 3D view. */
export function recordingOf(r: Replay): Recording {
  const by: ReplayLook[][] = r.ticks.map(() => []);
  for (const l of r.looks) by[l.frame]?.push(l);
  return {
    scale: r.scale,
    interval: r.interval,
    slots: r.slots,
    ticks: r.ticks,
    frames: r.ticks.map((tick, k) => {
      const looks = newLooks(by[k].length);
      by[k].forEach((l, i) => {
        looks.slot[i] = l.slot;
        looks.species[i] = l.species;
        LOOK_GENES.forEach((g, j) => (looks.genes[i * LOOKS + j] = l[g]));
      });
      return { tick, x: r.x[k], y: r.y[k], act: r.act[k], looks };
    }),
  };
}

/** …and the other way round: one plain record per appearance, with the marks of sickness taken off. */
function replayOf(r: Recording): Replay {
  const out: Replay = { scale: r.scale, interval: r.interval, ticks: r.ticks, slots: r.slots, x: [], y: [], act: [], looks: [] };
  r.frames.forEach((f, frame) => {
    out.x.push(f.x);
    out.y.push(f.y);
    out.act.push(f.act.map((a) => (a === REPLAY_EMPTY ? a : a & ~REPLAY_ILL)));
    for (let i = 0; i < f.looks.n; i++) {
      const l = { frame, slot: f.looks.slot[i], species: f.looks.species[i] } as ReplayLook;
      LOOK_GENES.forEach((g, j) => (l[g] = f.looks.genes[i * LOOKS + j]));
      out.looks.push(l);
    }
  });
  return out;
}

export function decodeReplay(bytes: Uint8Array): Replay {
  const len = headerLength(bytes);
  const h = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + len))) as { v?: number; interval: number; scale?: number; ticks: number[]; slots: number; looks?: number };
  if ((h.v ?? 2) >= 8) {
    const reader = new ReplayReader();
    reader.push(bytes);
    reader.end();
    return replayOf(reader.recording!);
  }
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
