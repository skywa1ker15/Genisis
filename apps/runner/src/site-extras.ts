/**
 * Two small files the reading pages need beyond the daily records:
 *
 *   data/species.json   every kind the current world has ever held, with its lineage and genomes
 *   data/geology.json   how the island has grown (null for an island whose terrain never changes)
 *
 * Both are read straight from the published checkpoint; nothing here is estimated.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodeSnapshot, describeGenome, speciesStats, type Landform, type World } from '@genesis/engine';

export interface SpeciesFile {
  tick: number;
  species: {
    id: number;
    name: string;
    parent: number | null;
    /** 'sea' for castaways from beyond the map. */
    origin?: 'sea';
    hybridOf: [number, number] | null;
    originTick: number;
    extinctTick: number | null;
    peak: number;
    /** Typical genome when the kind was first recorded. */
    founder: number[];
    /** Mean genome of the living, or null once the kind is gone. */
    genes: number[] | null;
    population: number;
    generation: number;
    kind: string;
    /** 'swimmer', 'flyer' or 'long-necked'; empty for a walker. */
    plan: string[];
  }[];
}

export interface GeologyFile {
  tick: number;
  size: number;
  base: { size: number; ox: number; oy: number };
  foundedLand: number;
  landCells: number;
  landforms: Omit<Landform, 'amp' | 'rate'>[];
}

/** Body plans by the word the engine describes them with, so this file never judges a body for itself. */
const PLAN_WORDS: [RegExp, string][] = [[/\bswimming\b/, 'swimmer'], [/\bwinged\b/, 'flyer'], [/\blong-necked\b/, 'long-necked'], [/\bhorned\b/, 'horned'], [/\bvenomous\b/, 'venomous'], [/\bglowing\b/, 'glowing'], [/\bsail-backed\b/, 'sail-backed']];
const plansIn = (kind: string) => PLAN_WORDS.filter(([word]) => word.test(kind)).map(([, plan]) => plan);

export function speciesFile(world: World): SpeciesFile {
  const now = new Map(speciesStats(world).map((s) => [s.id, s]));
  return {
    tick: world.tick,
    species: world.species.map((sp) => {
      const s = now.get(sp.id);
      const alive = !!s && s.population > 0;
      const genes = alive ? s.genes : null;
      const kind = describeGenome(genes ?? sp.founder);
      return {
        id: sp.id,
        name: sp.name,
        parent: sp.parent,
        ...(sp.origin ? { origin: sp.origin } : {}),
        hybridOf: sp.hybridOf ?? null,
        originTick: sp.originTick,
        extinctTick: sp.extinctTick,
        peak: Math.max(sp.peak, s?.population ?? 0),
        founder: Array.from(sp.founder),
        genes,
        population: s?.population ?? 0,
        generation: s?.maxGeneration ?? 0,
        kind,
        plan: plansIn(kind),
      };
    }),
  };
}

export function geologyFile(world: World): GeologyFile | null {
  const geo = world.geo;
  if (!geo) return null;
  return {
    tick: world.tick,
    size: world.size,
    base: geo.base,
    foundedLand: geo.foundedLand,
    landCells: geo.landCells,
    landforms: geo.forms.map(({ id, kind, name, x, y, r, grown, bornTick, risen, joined }) => ({ id, kind, name, x, y, r, grown, bornTick, risen, joined })),
  };
}

export function writeExtras(stateDir: string, site: string): void {
  const file = join(stateDir, 'world.gns.gz');
  if (!existsSync(file)) return;
  const world = decodeSnapshot(new Uint8Array(gunzipSync(readFileSync(file))));
  writeFileSync(join(site, 'species.json'), JSON.stringify(speciesFile(world)));
  writeFileSync(join(site, 'geology.json'), JSON.stringify(geologyFile(world)));
}
