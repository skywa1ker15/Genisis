/**
 * The growing island. The founding terrain is a pure function of the seed; everything that has
 * risen since is a short list of landforms laid over it. The terrain is always rebuilt from
 * (seed, size, geology), so a checkpoint stores only this list.
 */
import type { World } from './world.ts';

/** uplift = sea floor rising along a coast; delta = river silt; islet = a new island offshore; lava = eruption flows reaching the sea. */
export type LandformKind = 'uplift' | 'delta' | 'islet' | 'lava';

export interface Landform {
  id: number;
  kind: LandformKind;
  /** Islets are named; other landforms usually are not. */
  name: string | null;
  /** Centre and reach, in cells of the current map. */
  x: number;
  y: number;
  r: number;
  /** Height added at the centre once fully grown. */
  amp: number;
  /** 0..1: how much of it has risen so far. */
  grown: number;
  /** Share risen per world day. */
  rate: number;
  bornTick: number;
}

export interface Geology {
  /** The founding island: its map size, and where that map sits inside the current one. */
  base: { size: number; ox: number; oy: number };
  forms: Landform[];
  nextFormId: number;
  /** Increases every time the terrain must be rebuilt. */
  revision: number;
  /** Land cells (rivers included) when the island began to grow, and now. */
  foundedLand: number;
  landCells: number;
}

/** Carry a living world onto a larger map, keeping every creature, plant and record of it, and let its island grow from then on. */
export function expandWorld(_world: World, _size: number): World {
  throw new Error('not implemented');
}

/** One day of geology: landforms rise, new ones begin, and the terrain is rebuilt when enough has changed. */
export function geologyDaily(_world: World): void {}
