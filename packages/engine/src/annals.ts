/**
 * Lives on record. Every living animal carries the latest events of its own life (LOG of them, oldest
 * dropped first; milestones like its birth are never dropped), and a ledger keeps who was born to whom,
 * when, and how they died: for all the living, and for as many generations of their forebears as are kept.
 */
import type { World } from './world.ts';
import { LOG } from './organisms.ts';

export const enum LifeNote {
  None = 0,
  Born = 1, // a: mother id
  Orphaned = 2, // a: mother id
  Grown = 3,
  Mated = 4, // a: partner id
  Young = 5, // a: number born
  Discovered = 6, // a: technique
  Learned = 7, // a: technique × 2^24 + low bits of the teacher's id
  Escaped = 8, // a: species of the hunter
  Hurt = 9, // a: species that did it
  Befriended = 10, // a: friend id
  FriendLost = 11, // a: friend id
  Rival = 12, // a: rival id
  Won = 13, // a: loser id
  Lost = 14, // a: winner id
  Trek = 15, // a: cells travelled
  Settled = 16, // a: x × 65536 + y
  Sick = 17, // a: strain
  Recovered = 18, // a: strain
  Starving = 19,
  Disaster = 20, // a: what it would have died of (index into DEATH_NAMES)
  Led = 21, // a: followers
  Kill = 22, // a: species of the prey
  Washed = 23, // came ashore as a castaway
  Invented = 24, // fell into a habit of its own (see customs.ts)
}
export const LIFE_EVENTS = ['', 'born', 'orphaned', 'grown', 'mated', 'young', 'discovered', 'learned', 'escaped', 'hurt', 'befriended', 'friend-lost', 'rival', 'won', 'lost', 'trek', 'settled', 'sick', 'recovered', 'starving', 'disaster', 'led', 'kill', 'washed', 'invented'] as const;
/** Milestones: pushed out only when nothing lesser is left. */
const KEEP = new Set<number>([LifeNote.Born, LifeNote.Washed, LifeNote.Discovered, LifeNote.Orphaned]);

export interface LifeEvent {
  tick: number;
  kind: (typeof LIFE_EVENTS)[number];
  a: number;
}

/** Note an event in an animal's life. */
export function note(world: World, s: number, kind: LifeNote, a = 0): void {
  const L = world.life;
  const o = s * LOG;
  let at = -1;
  for (let k = 0; k < LOG; k++) if (L.logK[o + k] === 0) { at = k; break; }
  if (at < 0) {
    // Full: the oldest passing event makes room.
    at = 0;
    while (at < LOG - 1 && KEEP.has(L.logK[o + at])) at++;
    for (let k = at; k < LOG - 1; k++) {
      L.logT[o + k] = L.logT[o + k + 1];
      L.logK[o + k] = L.logK[o + k + 1];
      L.logA[o + k] = L.logA[o + k + 1];
    }
    at = LOG - 1;
  }
  L.logT[o + at] = world.tick;
  L.logK[o + at] = kind;
  L.logA[o + at] = a >>> 0;
}

export function lifeStory(world: World, s: number): LifeEvent[] {
  const L = world.life;
  const out: LifeEvent[] = [];
  for (let k = s * LOG; k < (s + 1) * LOG; k++) if (L.logK[k]) out.push({ tick: L.logT[k], kind: LIFE_EVENTS[L.logK[k]], a: L.logA[k] });
  return out;
}

export interface Person {
  id: number;
  mother: number;
  father: number;
  species: number;
  born: number;
  /** 0 while alive. */
  died: number;
  /** Index into DEATH_NAMES, once dead. */
  cause: number;
  young: number;
}
const COLS = 8;
/** Generations of dead forebears kept for every living animal. */
export const FOREBEARS = 5;

/** The family ledger: a row per animal, found by identity. */
export class Ledger {
  private rows = new Uint32Array(COLS * 1024);
  private n = 0;
  private at = new Map<number, number>();

  get size(): number {
    return this.n;
  }
  add(id: number, mother: number, father: number, species: number, born: number): void {
    if (this.n * COLS === this.rows.length) {
      const more = new Uint32Array(this.rows.length * 2);
      more.set(this.rows);
      this.rows = more;
    }
    this.rows.set([id, mother, father, species, born, 0, 0, 0], this.n * COLS);
    this.at.set(id, this.n++);
    for (const p of [mother, father]) {
      const r = this.at.get(p);
      if (p && r !== undefined) this.rows[r * COLS + 7]++;
    }
  }
  die(id: number, tick: number, cause: number): void {
    const r = this.at.get(id);
    if (r === undefined) return;
    this.rows[r * COLS + 5] = tick;
    this.rows[r * COLS + 6] = cause;
  }
  get(id: number): Person | null {
    const r = this.at.get(id);
    if (r === undefined) return null;
    const v = this.rows.subarray(r * COLS, (r + 1) * COLS);
    return { id: v[0], mother: v[1], father: v[2], species: v[3], born: v[4], died: v[5], cause: v[6], young: v[7] };
  }
  /** Everyone on record born to this animal, eldest first. */
  children(id: number): Person[] {
    const out: Person[] = [];
    for (let r = 0; r < this.n; r++) if (this.rows[r * COLS + 1] === id || this.rows[r * COLS + 2] === id) out.push(this.get(this.rows[r * COLS])!);
    return out;
  }
  /** Drop the dead that no living animal descends from within FOREBEARS generations. */
  prune(): void {
    const keep = new Uint8Array(this.n);
    let front: number[] = [];
    for (let r = 0; r < this.n; r++) if (this.rows[r * COLS + 5] === 0) keep[r] = 1, front.push(r);
    for (let g = 0; g < FOREBEARS; g++) {
      const next: number[] = [];
      for (const r of front) for (const c of [1, 2]) {
        const p = this.at.get(this.rows[r * COLS + c]);
        if (p !== undefined && !keep[p]) keep[p] = 1, next.push(p);
      }
      front = next;
    }
    let m = 0;
    for (let r = 0; r < this.n; r++) if (keep[r]) this.rows.copyWithin(m++ * COLS, r * COLS, (r + 1) * COLS);
    this.n = m;
    this.index();
  }
  private index(): void {
    this.at = new Map();
    for (let r = 0; r < this.n; r++) this.at.set(this.rows[r * COLS], r);
  }
  toBytes(): Uint8Array {
    return new Uint8Array(this.rows.buffer, 0, this.n * COLS * 4);
  }
  static fromBytes(b?: Uint8Array): Ledger {
    const l = new Ledger();
    if (!b?.byteLength) return l;
    l.rows = new Uint32Array(b.slice().buffer);
    l.n = l.rows.length / COLS;
    l.index();
    return l;
  }
}
