/**
 * Small files the reading pages need beyond the daily records:
 *
 *   data/species.json       every kind the current world has ever held, with its lineage and genomes
 *   data/geology.json       how the island has grown (null for an island whose terrain never changes)
 *   data/observatory.json   who eats whom, societies, techniques, movements, and small maps of the land
 *
 * All are read straight from the published checkpoint; nothing here is estimated.
 */
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBig } from './files.ts';
import { gunzipSync } from 'node:zlib';
import { ACT_NAMES, BIOMES, BONDS, DEATH_NAMES, FLOW_CELLS, decodeSnapshot, describeGenome, biomeAt, regionName, speciesStats, visibleAct, describeCustom, CUSTOMS, INSTINCTS, INSTINCT_NAMES, STRIKES, STRIKE_NAMES, type Custom, type Strike, type Craft, type Landform, type Watch, type World } from '@genesis/engine';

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

// ------------------------------------------------------------- observatory ---
/** The columns of one reading of a kind, in order; `causes` columns of deaths follow them. */
export const READING_COLUMNS = ['tick', 'pop', 'births', 'energy', 'plants', 'moved'] as const;
/** Limits that keep the file small. Whatever is left out is counted, so a page can say so. */
const KINDS_READ = 48;
const READINGS_KEPT = 40;
const LINKS_KEPT = 700;
const FLOWS_KEPT = 900;
const LEADERS_KEPT = 12;
/** Side of the small maps, in squares. */
export const MAP_SIDE = 160;

export interface ObservatoryFile {
  tick: number;
  size: number;
  causes: readonly string[];
  /** The latest readings of the most numerous living kinds. */
  columns: readonly string[];
  readings: [species: number, rows: number[][]][];
  crafts: Craft[];
  /** Kills as [hunter kind, prey kind, number], most first, and the number of kills in all. */
  webTick: number;
  web: { links: [number, number, number][]; total: number };
  lastWeb: { links: [number, number, number][]; total: number };
  /** Crossings between regions as [from, to, kind, number], most first. */
  flowCells: number;
  flowSide: number;
  flows: { rows: [number, number, number, number][]; total: number };
  lastFlows: { rows: [number, number, number, number][]; total: number };
  /** Plain names of the regions the crossings mention. */
  regions: Record<number, string>;
  /** One entry a reading, newest last: societies, and the state of the land with the number of hunters. */
  societies: Watch['societies'];
  land: Watch['land'];
  /** Counted from the living at this moment; null for a world saved before animals had minds. */
  minds: {
    /** [kind, followers, leaders, friendships felt, rivalries felt, mean boldness, curiosity, temper, warmth (0..100)] */
    kinds: number[][];
    leaders: { id: number; species: number; followers: number; x: number; y: number; where: string }[];
  } | null;
  /** The world's own dice: how many times likelier than at the founding each upheaval is now, and how strongly one brings on another. */
  wild: { odds: [kind: string, name: string, times: number][]; links: [from: string, to: string, chance: number][] } | null;
  customs: { invented: number; changed: number; keepers: number; live: CustomRow[]; past: CustomRow[] };
  /** Mean inherited leanings (-100..100, 0 neutral) of the most numerous kinds, in the order of `names`; null before instincts were inherited. */
  instincts: { names: readonly string[]; all: number[]; kinds: [species: number, values: number[]][] } | null;
  /** What the living are doing: [activity, animals]. */
  acts: [string, number][];
  /** Square maps of side × side bytes, row by row from the north-west, base64. */
  maps: { side: number; biomes: readonly string[]; habitat: string; vegetation: string; moisture: string; soil: string; animals: string };
}

export interface CustomRow {
  name: string;
  what: string;
  parent: string | null;
  depth: number;
  firstTick: number;
  species: number;
  holders: number;
  peak: number;
  taught: number;
  by: [number, number][];
  lostTick: number | null;
}
const CUSTOMS_KEPT = 18;
const customRow = (c: Custom): CustomRow => ({ name: c.name, what: describeCustom(c), parent: c.parent, depth: c.depth, firstTick: c.firstTick, species: c.species, holders: c.holders, peak: c.peak, taught: c.taught, by: c.by.slice(0, 4), lostTick: c.lostTick ?? null });

function wildNow(world: World): ObservatoryFile['wild'] {
  const d = world.climate.dice;
  if (!d) return null;
  return {
    odds: STRIKES.filter((k) => k !== 'legend').map((k): [string, string, number] => [k, STRIKE_NAMES[k], Math.round(Math.exp(d.odds[k] ?? 0) * 100) / 100]).sort((a, b) => b[2] - a[2]),
    links: Object.entries(d.links).map(([key, p]): [string, string, number] => { const [a, b] = key.split('>') as [Strike, Strike]; return [STRIKE_NAMES[a], STRIKE_NAMES[b], p]; }).filter((l) => l[2] >= 0.1).sort((a, b) => b[2] - a[2]).slice(0, 10),
  };
}
function customsNow(world: World): ObservatoryFile['customs'] {
  const { life: L, customs } = world;
  let keepers = 0;
  for (let s = 0; s < L.count; s++) if (L.id[s] && (L.custom[s * CUSTOMS] || L.custom[s * CUSTOMS + 1])) keepers++;
  const live = customs.live.filter((c): c is Custom => c !== null && c.holders > 0).sort((a, b) => b.holders - a.holders);
  return { invented: customs.invented, changed: customs.changed, keepers, live: live.slice(0, CUSTOMS_KEPT).map(customRow), past: customs.past.slice(-8).reverse().map(customRow) };
}
function instinctsNow(world: World): ObservatoryFile['instincts'] {
  const L = world.life;
  if (L.tame) return null;
  const sums = new Map<number, { n: number; v: Float64Array }>();
  const all = { n: 0, v: new Float64Array(INSTINCTS) };
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    let k = sums.get(L.species[s]);
    if (!k) sums.set(L.species[s], (k = { n: 0, v: new Float64Array(INSTINCTS) }));
    for (const q of [k, all]) {
      q.n++;
      for (let g = 0; g < INSTINCTS; g++) q.v[g] += L.instinct[s * INSTINCTS + g];
    }
  }
  const mean = (q: { n: number; v: Float64Array }) => Array.from(q.v, (v) => Math.round(((v / Math.max(1, q.n) - 128) / 128) * 100));
  return { names: INSTINCT_NAMES, all: mean(all), kinds: [...sums].sort((a, b) => b[1].n - a[1].n).slice(0, 12).map(([sp, q]) => [sp, mean(q)]) };
}

const top = <T extends number[]>(rows: T[], keep: number) => {
  const n = (r: T) => r[r.length - 1];
  return { rows: rows.slice().sort((a, b) => n(b) - n(a)).slice(0, keep), total: rows.reduce((a, r) => a + n(r), 0) };
};
const base64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

/** The land in small: the commonest habitat of each square, means over its ground, and the animals standing in it. */
export function smallMaps(world: World): ObservatoryFile['maps'] {
  const { size, stat, life: L } = world;
  const side = Math.min(MAP_SIDE, size);
  const n = side * side;
  const at = Array.from({ length: size }, (_, i) => Math.floor((i * side) / size));
  const seen = new Uint16Array(n * BIOMES.length);
  const sums = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const ground = new Uint16Array(n);
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      const c = at[y] * side + at[x];
      seen[c * BIOMES.length + biomeAt(world, i)]++;
      if (stat.water[i] !== 0) continue; // Water.Land
      ground[c]++;
      sums[0][c] += world.vegetation[i];
      sums[1][c] += world.moisture[i];
      sums[2][c] += world.soil[i];
    }
  }
  const habitat = new Uint8Array(n);
  const [vegetation, moisture, soil] = sums.map((s) => Uint8Array.from(s, (v, c) => (ground[c] ? Math.round(v / ground[c]) : 0)));
  for (let c = 0; c < n; c++) for (let b = 1; b < BIOMES.length; b++) if (seen[c * BIOMES.length + b] > seen[c * BIOMES.length + habitat[c]]) habitat[c] = b;
  const animals = new Uint8Array(n);
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const c = at[Math.floor(L.y[s])] * side + at[Math.floor(L.x[s])];
    if (animals[c] < 255) animals[c]++;
  }
  return { side, biomes: BIOMES, habitat: base64(habitat), vegetation: base64(vegetation), moisture: base64(moisture), soil: base64(soil), animals: base64(animals) };
}

/** Who follows, likes and dislikes whom, counted from the living. */
function mindsNow(world: World): ObservatoryFile['minds'] {
  const L = world.life;
  if (L.mindless) return null;
  const slot = new Map<number, number>();
  for (let s = 0; s < L.count; s++) if (L.id[s]) slot.set(L.id[s], s);
  const kinds = new Map<number, { n: number; v: number[] }>();
  const following = new Map<number, number>();
  for (const s of slot.values()) {
    let k = kinds.get(L.species[s]);
    if (!k) kinds.set(L.species[s], (k = { n: 0, v: [0, 0, 0, 0, 0, 0, 0, 0] }));
    k.n++;
    if (L.leaderId[s] && slot.has(L.leaderId[s])) {
      k.v[0]++;
      following.set(L.leaderId[s], (following.get(L.leaderId[s]) ?? 0) + 1);
    }
    for (let b = s * BONDS; b < (s + 1) * BONDS; b++) {
      if (!L.bondId[b] || !slot.has(L.bondId[b])) continue;
      // The same lines the simulation draws between a friend, an acquaintance and a rival.
      if (L.bondV[b] >= 180) k.v[2]++;
      else if (L.bondV[b] <= 70) k.v[3]++;
    }
    [L.bold[s], L.curious[s], L.temper[s], L.warmth[s]].forEach((v, i) => (k.v[4 + i] += v));
  }
  for (const id of following.keys()) kinds.get(L.species[slot.get(id)!])!.v[1]++;
  return {
    kinds: [...kinds].sort((a, b) => b[1].n - a[1].n).map(([sp, k]) => [sp, ...k.v.map((v, i) => (i < 4 ? v : Math.round((v / k.n / 255) * 100)))]),
    leaders: [...following]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, LEADERS_KEPT)
      .map(([id, followers]) => {
        const s = slot.get(id)!;
        const [x, y] = [Math.floor(L.x[s]), Math.floor(L.y[s])];
        return { id, species: L.species[s], followers, x, y, where: regionName(world, x, y) };
      }),
  };
}

export function observatoryFile(world: World): ObservatoryFile {
  const { watch, life: L } = world;
  const pops = new Map<number, number>();
  const acts = new Map<string, number>();
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    pops.set(L.species[s], (pops.get(L.species[s]) ?? 0) + 1);
    const act = ACT_NAMES[visibleAct(world, s)];
    acts.set(act, (acts.get(act) ?? 0) + 1);
  }
  const flows = top(watch.flows, FLOWS_KEPT);
  const lastFlows = top(watch.lastFlows, FLOWS_KEPT);
  const web = top(watch.web, LINKS_KEPT);
  const lastWeb = top(watch.lastWeb, LINKS_KEPT);
  const regions: Record<number, string> = {};
  const mid = (k: number) => Math.min(world.size - 1, k * FLOW_CELLS + FLOW_CELLS / 2);
  for (const [from, to] of [...flows.rows, ...lastFlows.rows]) for (const r of [from, to]) regions[r] ??= regionName(world, mid(r % watch.flowSide), mid(Math.floor(r / watch.flowSide)));
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    tick: world.tick,
    size: world.size,
    causes: DEATH_NAMES,
    columns: READING_COLUMNS,
    readings: watch.readings
      .filter(([sp]) => pops.has(sp))
      .sort((a, b) => pops.get(b[0])! - pops.get(a[0])!)
      .slice(0, KINDS_READ)
      .map(([sp, rows]) => [sp, rows.slice(-READINGS_KEPT).map((r) => [r.tick, r.pop, r.births, r2(r.energy), Math.round(r.plants), Math.round(r.moved * 1000) / 1000, ...r.deaths])]),
    crafts: watch.crafts.map((c) => ({ ...c, way: Math.round(c.way), by: c.by.slice().sort((a, b) => b[1] - a[1]) })),
    webTick: watch.webTick,
    web: { links: web.rows, total: web.total },
    lastWeb: { links: lastWeb.rows, total: lastWeb.total },
    flowCells: FLOW_CELLS,
    flowSide: watch.flowSide,
    flows,
    lastFlows,
    regions,
    societies: watch.societies,
    land: watch.land,
    minds: mindsNow(world),
    wild: wildNow(world),
    customs: customsNow(world),
    instincts: instinctsNow(world),
    acts: [...acts].sort((a, b) => b[1] - a[1]),
    maps: smallMaps(world),
  };
}

export function writeExtras(stateDir: string, site: string): void {
  const file = join(stateDir, 'world.gns.gz');
  if (!existsSync(file)) return;
  const world = decodeSnapshot(new Uint8Array(gunzipSync(readBig(file))));
  writeFileSync(join(site, 'species.json'), JSON.stringify(speciesFile(world)));
  writeFileSync(join(site, 'geology.json'), JSON.stringify(geologyFile(world)));
  writeFileSync(join(site, 'observatory.json'), JSON.stringify(observatoryFile(world)));
}
