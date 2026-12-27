/**
 * The growing island. The founding terrain is a pure function of the seed; everything that has
 * risen since is a short list of landforms laid over it. The terrain is always rebuilt from
 * (seed, size, geology), so a checkpoint stores only this list (and,
 * for landforms long finished, a coarse grid of how much they lifted).
 *
 * Land only moves on every fifth day, all at once, so the terrain in memory is always exactly
 * the one the stored geology describes and a resumed world cannot differ from one that never stopped.
 */
import { DAYS_PER_YEAR, Rng, TICKS_PER_DAY, fbm, hash2, smoothstep, valueNoise } from './core.ts';
import { SEA_LEVEL, SHALLOW_DEPTH, Water, generateStaticWorld, reliefMap, type StaticWorld } from './worldgen.ts';
import { eachNode, reliefGrid, reliefNodes, wearNodes, type ReliefMap } from './relief.ts';
import { capacity, restingMoisture, tempSuit, type World } from './world.ts';
import { canEnter, newLifeCache, refreshMaps } from './life.ts';
import { inventName } from './organisms.ts';
import { regionName } from './describe.ts';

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
  /** Islets: it has broken the surface, and it has since been joined to the main island. */
  risen?: boolean;
  joined?: boolean;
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
  /** Lift of every landform that has finished rising (whole units at the nodes of a coarse grid; empty = none). */
  relief: number[];
  /** Cells between those nodes (absent until the map first widens: 1/128 of the map's side). */
  step?: number;
  /** Cells of deep sea still ringing the map since it last widened. It silts up a cell at a time, and land can rise there afterwards. */
  deep?: number;
  /** Cells of growth the island is due but no landform has started on yet. */
  due: number;
  /** Land and time at the last growth report. */
  reported: { tick: number; land: number };
}

/** World days between terrain rebuilds. */
export const REBUILD_DAYS = 5;
/** Days between growth reports: at most one a season. */
const REPORT_DAYS = DAYS_PER_YEAR / 4;
// Areas and distances below are for a founding map of this size and scale with it.
const REF = 768;
/** Land already risen when an island first begins to grow, in cells. */
const FIRST_RISE = 93_000;
/** New land per world year while the island is young, in cells. */
const GROWTH_PER_YEAR = 10_500;
/** From this many times its founding land on, the island grows ever more slowly, as the sea around it deepens. It never stops: the map widens with it. */
const SLOWS_AT = 1.75;
/** Share of the map that may be land before the sea around it is widened, and the share to leave it with. */
const CROWDED = 0.5;
const ROOMY = 0.46;
/** Chance at each rebuild that the deep sea around a widened map retreats by a cell. */
const SILTING = 0.3;
/** Finished landforms are folded into the relief grid, oldest first, once the list is this long. */
const KEEP_FORMS = 60;
export const MAX_FORMS = 140;

const areaScale = (geo: Geology) => (geo.base.size / REF) ** 2;
const lengthScale = (geo: Geology) => geo.base.size / REF;

// ------------------------------------------------------- where land rises ---

/** Share of land in a disc, on the terrain as it will be once everything has risen. */
function landShare(map: ReliefMap, cx: number, cy: number, r: number): number {
  let land = 0;
  let n = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (dx * dx + dy * dy > 6) continue;
      const x = Math.round(cx + (dx * r) / 2.3);
      const y = Math.round(cy + (dy * r) / 2.3);
      n++;
      if (x >= 0 && y >= 0 && x < map.size && y < map.size && map.at(x, y) > SEA_LEVEL) land++;
    }
  }
  return land / n;
}

/** Lay a landform (fully grown) over a reader's nodes, or take it off again. */
function lay(map: ReliefMap, f: Landform, sign: 1 | -1): void {
  eachNode(map.seed, map.grid, f, 1, (n, u) => (map.nodes[n] += sign * u));
  map.refresh();
}

/** Sea cells a landform will turn into land once fully grown, estimated on a coarse sample. Leaves the landform laid on the map. */
function gainOf(map: ReliefMap, f: Landform): number {
  const stride = Math.max(1, Math.round(f.r / 14));
  const reach = f.r * 1.5;
  const x0 = Math.max(0, Math.floor(f.x - reach));
  const y0 = Math.max(0, Math.floor(f.y - reach));
  const x1 = Math.min(map.size - 1, f.x + reach);
  const y1 = Math.min(map.size - 1, f.y + reach);
  const count = () => {
    let land = 0;
    for (let y = y0; y <= y1; y += stride) for (let x = x0; x <= x1; x += stride) if (map.at(x, y) > SEA_LEVEL) land++;
    return land;
  };
  const before = count();
  lay(map, f, 1);
  return (count() - before) * stride * stride;
}

function newForm(geo: Geology, tick: number, kind: LandformKind, x: number, y: number, r: number, amp: number, rate: number): Landform {
  return { id: geo.nextFormId++, kind, name: null, x: Math.round(x), y: Math.round(y), r: +r.toFixed(1), amp: +amp.toFixed(3), grown: 0, rate: +rate.toFixed(4), bornTick: tick };
}

/** Sea floor starting to rise beside an existing shore. */
function findUplift(geo: Geology, map: ReliefMap, rng: Rng, tick: number): Landform | null {
  const L = lengthScale(geo);
  const r = (48 + 80 * rng.next() * (0.4 + 0.6 * rng.next())) * L;
  for (let k = 0; k < 160; k++) {
    const x = rng.next() * map.size;
    const y = rng.next() * map.size;
    if (map.at(Math.floor(x), Math.floor(y)) > SEA_LEVEL) continue;
    const share = landShare(map, x, y, r);
    if (share < 0.14 || share > 0.6) continue;
    return newForm(geo, tick, 'uplift', x, y, r, 0.17 + 0.11 * rng.next(), 0.007 + 0.013 * rng.next());
  }
  return null;
}

/** Silt settling off the mouth of a real river. */
function findDelta(geo: Geology, world: World, rng: Rng): Landform | null {
  const { stat, size } = world;
  const L = lengthScale(geo);
  const mouths: number[] = [];
  for (let k = 0; k < stat.land.length; k++) {
    const i = stat.land[k];
    if (stat.water[i] !== Water.River) continue;
    if (stat.water[i - 1] === Water.Ocean || stat.water[i + 1] === Water.Ocean || stat.water[i - size] === Water.Ocean || stat.water[i + size] === Water.Ocean) mouths.push(i);
  }
  for (let k = 0; k < 12 && mouths.length; k++) {
    const i = mouths[rng.int(mouths.length)];
    // Bigger rivers carry more silt.
    if (rng.next() * 255 > stat.river[i]) continue;
    const mx = i % size;
    const my = (i - mx) / size;
    const near = 34 * L;
    if (geo.forms.some((f) => f.kind === 'delta' && f.grown < 1 && (f.x - mx) ** 2 + (f.y - my) ** 2 < near * near)) continue;
    // Out to sea: away from the land around the mouth.
    const reach = Math.max(2, Math.round(9 * L));
    let ox = 0;
    let oy = 0;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = mx + dx;
        const y = my + dy;
        if (x >= 0 && y >= 0 && x < size && y < size && stat.water[y * size + x] === Water.Ocean) {
          ox += dx;
          oy += dy;
        }
      }
    }
    const d = Math.sqrt(ox * ox + oy * oy) || 1;
    const r = (15 + (16 * stat.river[i]) / 255 + 6 * rng.next()) * L;
    return newForm(geo, world.tick, 'delta', mx + (ox / d) * r * 0.5, my + (oy / d) * r * 0.5, r, 0.18 + 0.06 * rng.next(), 0.01 + 0.01 * rng.next());
  }
  return null;
}

/** A sea-floor hill far enough from any shore to become an island of its own. */
function findIslet(geo: Geology, map: ReliefMap, rng: Rng, tick: number): Landform | null {
  const L = lengthScale(geo);
  const r = (24 + 18 * rng.next()) * L;
  for (let k = 0; k < 120; k++) {
    const x = rng.next() * map.size;
    const y = rng.next() * map.size;
    const edge = Math.min(x, y, map.size - x, map.size - y) - (geo.deep ?? 0);
    if (edge < 0.1 * geo.base.size + r * 0.4) continue;
    if (landShare(map, x, y, r + 16 * L) > 0 || landShare(map, x, y, r * 0.5) > 0) continue;
    const f = newForm(geo, tick, 'islet', x, y, r, 0.5 + 0.25 * rng.next(), 0.008 + 0.01 * rng.next());
    const isle = inventName(() => rng.next());
    f.name = rng.next() < 0.5 ? `${isle} Isle` : `Isle of ${isle}`;
    return f;
  }
  return null;
}

/** Begin one new landform. Returns the land it should add, or 0 if no place was found. */
function begin(world: World, geo: Geology, map: ReliefMap): number {
  const rng = world.rng;
  const roll = rng.next();
  const lone = geo.forms.reduce((n, f) => n + (f.kind === 'islet' && !f.joined ? 1 : 0), 0);
  let f: Landform | null = null;
  if (roll < 0.1 && lone < 7 * (map.size / (geo.base.size / 0.75)) ** 2) f = findIslet(geo, map, rng, world.tick);
  else if (roll < 0.38) f = findDelta(geo, world, rng);
  f ??= findUplift(geo, map, rng, world.tick);
  if (!f) return 0;
  const gain = gainOf(map, f);
  if (gain < 60 * areaScale(geo)) {
    lay(map, f, -1); // hemmed in by the edge of the map, or already dry: nothing would show
    return 0;
  }
  geo.forms.push(f);
  return gain;
}

/**
 * Sudden land: an upheaval raises the sea floor within days instead of years, on top of the island's
 * ordinary growth. `seamount` finds open sea for a new volcanic island; `heave` lifts the coast nearest to
 * (x, y). Returns the landform and the land it will add, or null where nothing can rise.
 */
export function upthrust(world: World, how: 'seamount' | 'heave', power: number, x = 0, y = 0): { form: Landform; gain: number } | null {
  const { geo, size, rng, tick } = world;
  if (!geo) return null;
  const L = lengthScale(geo);
  const map = reliefMap(world.seed, size, geo, true);
  let f: Landform | null = null;
  if (how === 'seamount') {
    f = findIslet(geo, map, rng, tick);
    if (f) {
      f.r = +((34 + 62 * power) * L).toFixed(1);
      f.amp = +(0.75 + 0.35 * rng.next()).toFixed(3);
    }
  } else {
    const r = (55 + 105 * power) * L;
    for (let k = 0; k < 60 && !f; k++) {
      const a = rng.next() * Math.PI * 2;
      const d = rng.next() * (40 + 6 * k) * L;
      const [px, py] = [x + Math.cos(a) * d, y + Math.sin(a) * d];
      if (px < 0 || py < 0 || px >= size || py >= size) continue;
      const share = landShare(map, px, py, r);
      if (share > 0.08 && share < 0.65) f = newForm(geo, tick, 'uplift', px, py, r, 0.24 + 0.16 * power, 0);
    }
  }
  if (!f) return null;
  f.rate = +(0.06 + 0.14 * rng.next()).toFixed(4); // up within one to three weeks
  const gain = gainOf(map, f);
  if (gain < 150 * areaScale(geo)) return null;
  geo.forms.push(f);
  return { form: f, gain };
}

/** Lava that runs far enough builds new ground where it meets the sea. Returns whether it did. */
export function lavaToSea(world: World, reach: number): boolean {
  const { geo, stat, size, rng } = world;
  if (!geo) return false;
  const { x: cx, y: cy } = stat.volcano;
  // The nearest open shore, give or take the lie of the land.
  let best = -1;
  let bestD = Infinity;
  const lie = rng.int(1 << 30);
  for (let k = 0; k < stat.shallow.length; k++) {
    const i = stat.shallow[k];
    const x = i % size;
    const y = (i - x) / size;
    const d = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) * (0.75 + 0.5 * valueNoise(lie, x / (size / 12), y / (size / 12)));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best < 0 || bestD > reach) return false;
  const tx = best % size;
  const ty = (best - tx) / size;
  const L = lengthScale(geo);
  const r = (15 + 13 * rng.next()) * L;
  const dx = tx - cx;
  const dy = ty - cy;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  // The stream itself: a winding strip of bare rock from the cone to the shore.
  const width = Math.max(1, Math.round(2 * L));
  for (let s = 0; s <= d; s++) {
    const sway = (valueNoise(lie + 1, s / (14 * L), 0) - 0.5) * 22 * L * smoothstep(0, 0.2, s / d) * (1 - smoothstep(0.8, 1, s / d));
    const px = Math.round(cx + (dx * s - dy * sway) / d);
    const py = Math.round(cy + (dy * s + dx * sway) / d);
    for (let oy = -width; oy <= width; oy++) {
      for (let ox = -width; ox <= width; ox++) {
        const x = px + ox;
        const y = py + oy;
        if (x < 0 || y < 0 || x >= size || y >= size || ox * ox + oy * oy > width * width) continue;
        const i = y * size + x;
        if (stat.water[i] !== Water.Land) continue;
        world.vegetation[i] = 0;
        world.carrion[i] = 0;
        world.soil[i] = Math.min(255, world.soil[i] + 15);
      }
    }
  }
  const f = newForm(geo, world.tick, 'lava', tx + (dx / d) * r * 0.45, ty + (dy / d) * r * 0.45, r, 0.28 + 0.1 * rng.next(), 0.05 + 0.05 * rng.next());
  geo.due -= gainOf(reliefMap(world.seed, size, geo, true), f);
  geo.forms.push(f);
  return true;
}

// ----------------------------------------------------- the ground changes ---

/** Swap in new terrain and settle everything that lived on, burned on or grew on a cell whose nature changed. */
function settle(world: World, was: Uint8Array, stat: StaticWorld): void {
  const { size, seed, life: L } = world;
  const n = size * size;
  world.stat = stat;
  const water = stat.water;
  for (let i = 0; i < n; i++) {
    const a = was[i];
    const b = water[i];
    // Water plants die where the bed has sunk out of the light.
    if (b === Water.Ocean && stat.height[i] <= SEA_LEVEL - SHALLOW_DEPTH) world.vegetation[i] = 0;
    if (a === b) continue;
    world.vegetation[i] = 0;
    world.carrion[i] = 0;
    if (b === Water.Ocean || b === Water.Lake) {
      world.moisture[i] = 255; // which also puts out any fire here at the next step
      if (b === Water.Ocean) world.soil[i] = 0;
    } else if (a === Water.Ocean || a === Water.Lake) {
      const x = i % size;
      const y = (i - x) / size;
      // Fresh from the water: bare, with a thin skin of sand and silt (richer where a lake has dried up).
      const thin = Math.round(10 + 22 * valueNoise(seed + 463, x / 11, y / 11));
      world.soil[i] = a === Water.Lake ? Math.max(world.soil[i], 70) : thin;
      world.moisture[i] = Math.round(restingMoisture(stat, i));
    }
  }

  // Creatures caught out of their depth scramble to the nearest dry land; swimmers and flyers carry on.
  const dry = (x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size && (water[y * size + x] === Water.Land || water[y * size + x] === Water.River);
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    const x = L.x[s] | 0;
    const y = L.y[s] | 0;
    if (canEnter(world, s, L.x[s], L.y[s])) continue;
    let bx = -1;
    let by = -1;
    let bestD = Infinity;
    for (let r = 1; r < size && bx < 0; r++) {
      for (let k = -r; k <= r; k++) {
        for (const [xx, yy] of [[x + k, y - r], [x + k, y + r], [x - r, y + k], [x + r, y + k]]) {
          const d = (xx - x) ** 2 + (yy - y) ** 2;
          if (d < bestD && dry(xx, yy)) {
            bestD = d;
            bx = xx;
            by = yy;
          }
        }
      }
    }
    if (bx < 0) continue;
    L.x[s] = bx + 0.5;
    L.y[s] = by + 0.5;
    L.tx[s] = L.x[s];
    L.ty[s] = L.y[s];
  }
  refreshMaps(world, true);
}

/** Cells of the volcano's island: everything not cut off from it by the sea. */
function mainIsland(stat: StaticWorld): Uint8Array {
  const { size, water, volcano } = stat;
  const on = new Uint8Array(size * size);
  const stack = [volcano.y * size + volcano.x];
  on[stack[0]] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    // The border is always sea, so no neighbour is ever off the map.
    for (const j of [i - 1, i + 1, i - size, i + size]) {
      if (on[j] || water[j] === Water.Ocean) continue;
      on[j] = 1;
      stack.push(j);
    }
  }
  return on;
}

/** Note which islets have broken the surface or been joined to the main island since the last rebuild. */
function watchIslets(world: World, announce: boolean): void {
  const geo = world.geo!;
  const { stat, size } = world;
  let main: Uint8Array | null = null;
  for (const f of geo.forms) {
    if (f.kind !== 'islet' || f.joined) continue;
    // The land nearest its centre.
    let at = -1;
    let bestD = Infinity;
    const r = Math.ceil(f.r * 0.6);
    for (let y = Math.max(0, f.y - r); y <= Math.min(size - 1, f.y + r); y++) {
      for (let x = Math.max(0, f.x - r); x <= Math.min(size - 1, f.x + r); x++) {
        const d = (x - f.x) ** 2 + (y - f.y) ** 2;
        if (d < bestD && stat.water[y * size + x] === Water.Land) {
          bestD = d;
          at = y * size + x;
        }
      }
    }
    if (at < 0) continue;
    const x = at % size;
    const y = (at - x) / size;
    const where = heading(world, f.x, f.y);
    if (!f.risen) {
      f.risen = true;
      if (announce) world.events.push({ tick: world.tick, type: 'islet', significance: 4, title: `A new island breaks the surface off the ${where} coast: ${f.name}`, detail: { name: f.name, id: f.id }, x, y });
    }
    main ??= mainIsland(stat);
    if (!main[at]) continue;
    f.joined = true;
    if (announce) world.events.push({ tick: world.tick, type: 'land_bridge', significance: 4, title: `A land bridge now joins ${f.name} to the main island`, detail: { name: f.name, id: f.id }, x, y });
  }
}

/** "north-western" and the like. */
function heading(world: World, x: number, y: number): string {
  return regionName(world, Math.min(world.size - 1, Math.max(0, Math.round(x))), Math.min(world.size - 1, Math.max(0, Math.round(y)))).split(' ')[0];
}

/** Fold finished landforms into the relief grid. The grid holds exactly what they added, so the ground does not move. */
export function foldForms(geo: Geology, seed: number, size: number, keep: number): void {
  let excess = geo.forms.length - keep;
  const grid = reliefGrid(size, geo);
  for (const lastResort of [false, true]) {
    if (excess <= 0 || (lastResort && geo.forms.length <= MAX_FORMS)) return;
    geo.forms = geo.forms.filter((f) => {
      // Named islets stay on the list while they are islands in their own right.
      if (excess <= 0 || f.grown < 1 || (!lastResort && f.kind === 'islet' && !f.joined)) return true;
      if (!geo.relief.length) geo.relief = new Array<number>(grid.nodes * grid.nodes).fill(0);
      eachNode(seed, grid, f, 1, (n, u) => (geo.relief[n] += u));
      excess--;
      return false;
    });
  }
}

/** Waves wear at the newer shores. */
function wear(world: World, geo: Geology): void {
  const { stat, size, rng } = world;
  const L = lengthScale(geo);
  const map = reliefMap(world.seed, size, geo);
  for (let k = 0; k < 24; k++) {
    const i = stat.land[rng.int(stat.land.length)];
    const x = i % size;
    const y = (i - x) / size;
    const d = Math.max(1, Math.round(5 * L));
    const shore = [[d, 0], [-d, 0], [0, d], [0, -d]].some(([ox, oy]) => stat.water[(y + oy) * size + x + ox] === Water.Ocean);
    if (!shore || map.before(x, y) > SEA_LEVEL) continue;
    if (geo.forms.some((f) => f.grown < 1 && (f.x - x) ** 2 + (f.y - y) ** 2 < f.r * f.r)) continue;
    if (!geo.relief.length) geo.relief = new Array<number>(map.grid.nodes ** 2).fill(0);
    wearNodes(geo.relief, map.nodes, map.grid, x, y, (18 + 14 * rng.next()) * L, 0.02 + 0.03 * rng.next());
    return;
  }
}

/** Wind and birds drop seeds on bare ground some way from the nearest plants, so new land can turn green. */
function windSeeds(world: World): void {
  const { stat, size, rng, vegetation } = world;
  const land = stat.land;
  if (!land.length) return;
  const reach = 22 * lengthScale(world.geo!);
  for (let k = Math.round(land.length * 0.012); k > 0; k--) {
    const i = land[rng.int(land.length)];
    if (vegetation[i] !== 0 || world.burnFlag[i] || stat.water[i] !== Water.Land) continue;
    const x = i % size;
    const y = (i - x) / size;
    const sx = Math.round(x + (rng.next() + rng.next() - 1) * reach);
    const sy = Math.round(y + (rng.next() + rng.next() - 1) * reach);
    if (sx < 0 || sy < 0 || sx >= size || sy >= size) continue;
    const from = sy * size + sx;
    if (stat.water[from] !== Water.Land || vegetation[from] < 40) continue;
    if (tempSuit(stat.baseTemp[i]) > 0.2 && capacity(stat, i, world.moisture[i], world.soil[i]) > 30) vegetation[i] = 3;
  }
}

const NOTABLE: Record<LandformKind, number> = { uplift: 1, delta: 5, islet: 3, lava: 15 };

function report(world: World, geo: Geology): void {
  const gained = geo.landCells - geo.reported.land;
  if (gained < 200 * areaScale(geo)) return;
  // Told through whatever stood out since the last report; the broad uplifts are always there, so rarer things weigh more.
  const days = (world.tick - geo.reported.tick) / TICKS_PER_DAY;
  let top: Landform | null = null;
  let most = 0;
  for (const f of geo.forms) {
    const age = (world.tick - f.bornTick) / TICKS_PER_DAY;
    const finished = f.grown >= 1 ? Math.max(0, age - 1 / f.rate) : 0;
    const rose = NOTABLE[f.kind] * f.r * f.r * f.rate * Math.max(0, Math.min(days, age) - finished);
    if (rose > most) {
      most = rose;
      top = f;
    }
  }
  geo.reported = { tick: world.tick, land: geo.landCells };
  const kind = top?.kind ?? 'uplift';
  const where = top ? heading(world, top.x, top.y) : 'outer';
  const how =
    kind === 'delta' ? `river silt pushes the ${where} shore out to sea`
    : kind === 'lava' ? `cooled lava extends the ${where} coast`
    : kind === 'islet' ? `${top!.name} is rising in the ${where} sea`
    : `the sea floor is rising along the ${where} coast`;
  const title = `The island gains ${gained.toLocaleString('en')} cells of land: ${how}`;
  world.events.push({
    tick: world.tick,
    type: 'land_growth',
    significance: gained > 2600 * areaScale(geo) ? 3 : 2,
    title,
    detail: { gained, total: geo.landCells, kind },
    ...(top ? { x: Math.min(world.size - 1, Math.max(0, top.x)), y: Math.min(world.size - 1, Math.max(0, top.y)) } : {}),
  });
}

/** One day of geology: landforms rise, new ones begin, and the terrain is rebuilt when enough has changed. */
export function geologyDaily(world: World): void {
  const geo = world.geo;
  if (!geo) return;
  windSeeds(world);
  const day = Math.round(world.tick / TICKS_PER_DAY);
  if (day % REBUILD_DAYS !== 0) return;
  advanceGeology(world, geo);

  const old = world.stat;
  geo.revision++;
  const stat = generateStaticWorld(world.seed, world.size, geo);
  geo.landCells = stat.land.length;
  settle(world, old.water, stat);
  watchIslets(world, true);
  if (day % REPORT_DAYS === 0) report(world, geo);
}

/** Five days of movement in the ground, before the terrain is rebuilt from it. */
function advanceGeology(world: World, geo: Geology): void {
  const { rng, size, seed } = world;
  for (const f of geo.forms) if (f.grown < 1) f.grown = Math.min(1, +(f.grown + f.rate * REBUILD_DAYS).toFixed(4));
  foldForms(geo, seed, size, KEEP_FORMS);
  wear(world, geo);
  if (rng.next() < 0.5) wear(world, geo);
  // Growth is steady over the years but comes in landforms of very different sizes.
  const age = Math.max(1, geo.landCells / (SLOWS_AT * geo.foundedLand));
  geo.due += ((GROWTH_PER_YEAR * areaScale(geo)) / (age * age)) * (REBUILD_DAYS / DAYS_PER_YEAR);
  if (geo.deep && rng.next() < SILTING) {
    // Coasts that the old edge of the map held back come up as the deep water retreats: part of the same growth.
    geo.deep--;
    geo.due -= 0.8 * (size - 2 * geo.deep);
  }
  if (geo.due <= 0) {
    geo.due = Math.round(geo.due);
    return;
  }
  const map = reliefMap(seed, size, geo, true);
  for (let k = 0; k < 3 && geo.due > 0; k++) geo.due -= begin(world, geo, map);
  // Where no room is left, growth is not saved up.
  if (geo.due > 0) geo.due = 0;
  geo.due = Math.round(geo.due);
}

// ------------------------------------------------------- a larger map ---

/** The landforms a growing island starts out with: new coasts and an islet or two already risen, and a few still on their way up. */
function firstGeology(seed: number, size: number, baseSize: number, tick: number, foundedLand: number): Geology {
  const off = Math.floor((size - baseSize) / 2);
  const geo: Geology = {
    base: { size: baseSize, ox: off, oy: off },
    forms: [],
    nextFormId: 1,
    revision: 1,
    foundedLand,
    landCells: foundedLand,
    relief: [],
    due: 0,
    reported: { tick, land: foundedLand },
  };
  // Its own generator, so carrying a world over does not disturb the world's own.
  const rng = Rng.fromSeed(seed ^ 0x6e07a9);
  const map = reliefMap(seed, size, geo, true);
  const want = FIRST_RISE * areaScale(geo);
  let gained = 0;
  for (let k = 0; k < 90 && gained < want; k++) {
    const f = findUplift(geo, map, rng, tick);
    if (!f) break;
    const gain = gainOf(map, f);
    if (gain < 250 * areaScale(geo)) {
      lay(map, f, -1);
      continue;
    }
    gained += gain;
    f.grown = 1;
    geo.forms.push(f);
  }
  for (let k = 0; k < 2; k++) {
    const f = findIslet(geo, map, rng, tick);
    if (!f) continue;
    lay(map, f, 1);
    f.grown = 1;
    geo.forms.push(f);
  }
  for (let k = 0; k < 3; k++) {
    const f = findUplift(geo, map, rng, tick);
    if (!f) break;
    lay(map, f, 1);
    f.grown = +(0.15 + 0.35 * rng.next()).toFixed(4);
    geo.forms.push(f);
  }
  return geo;
}

/** Carry a living world onto a larger map, keeping every creature, plant and record of it, and let its island grow from then on. */
export function expandWorld(world: World, size: number): World {
  const from = world.size;
  if (world.geo) throw new Error('this world is already growing');
  if (size <= from) throw new Error(`cannot expand a ${from}-cell map to ${size}`);
  const geo = firstGeology(world.seed, size, from, world.tick, world.stat.land.length);
  const was = relocate(world, size, geo.base.ox);
  world.geo = geo;
  settle(world, was, generateStaticWorld(world.seed, size, geo));
  geo.landCells = world.stat.land.length;
  geo.reported.land = geo.landCells;
  watchIslets(world, false);
  // The land already risen has had a little time: open patches of pioneer plants, thickest where
  // the ground is kindest, with bare sand between them.
  for (const i of world.stat.land) {
    if (was[i] !== Water.Ocean || world.stat.water[i] !== Water.Land) continue;
    const x = i % size;
    const y = (i - x) / size;
    const patch = smoothstep(0.42, 0.75, fbm(world.seed + 467, x / 26, y / 26, 3)) * (0.35 + 0.65 * hash2(world.seed + 479, x, y));
    const k = capacity(world.stat, i, world.moisture[i], world.soil[i]) * Math.min(1, tempSuit(world.stat.baseTemp[i]) * 1.6);
    if (k > 30 && patch > 0.05) world.vegetation[i] = Math.round(Math.min(k, 150) * patch * 0.7);
  }
  refreshMaps(world, true);
  return world;
}

/** How many cells of open sea a growing island's map is due on every side (0 = it has room enough). */
export function seaDue(world: World): number {
  const { geo, size } = world;
  if (!geo || world.stat.land.length <= CROWDED * size * size) return 0;
  // Whole steps of the relief grid, so the ground already there does not move.
  const { step } = reliefGrid(size, geo);
  return Math.ceil((Math.sqrt(world.stat.land.length / ROOMY) - size) / 2 / step) * step;
}

/** Widen the sea around a growing island by `margin` cells on every side, so that it never runs out of room. Everything on it keeps its place. */
export function widenMap(world: World, margin: number): World {
  const { geo, size: from } = world;
  if (!geo) throw new Error('only a growing island has a map that can widen');
  const { step, nodes } = reliefGrid(from, geo);
  if (margin <= 0 || margin % step !== 0) throw new Error(`the map can only widen by whole steps of ${step} cells`);
  const size = from + margin * 2;
  const was = relocate(world, size, margin);
  const k = margin / step;
  if (geo.relief.length) {
    const wide = nodes + k * 2;
    const relief = new Array<number>(wide * wide).fill(0);
    for (let y = 0; y < nodes; y++) for (let x = 0; x < nodes; x++) relief[(y + k) * wide + x + k] = geo.relief[y * nodes + x];
    geo.relief = relief;
  }
  geo.step = step;
  geo.deep = (geo.deep ?? 0) + margin;
  geo.base = { size: geo.base.size, ox: geo.base.ox + margin, oy: geo.base.oy + margin };
  for (const f of geo.forms) {
    f.x += margin;
    f.y += margin;
  }
  geo.revision++;
  settle(world, was, generateStaticWorld(world.seed, size, geo));
  geo.landCells = world.stat.land.length;
  watchIslets(world, true);
  return world;
}

/**
 * Move everything in a world onto a map of `size` cells, `ox` cells in from its edges. The terrain
 * itself is not touched: the caller settles the world on it, given what each cell was before.
 */
function relocate(world: World, size: number, ox: number): Uint8Array {
  const from = world.size;
  const oy = ox;
  const n = size * size;
  const cell = (i: number) => (Math.floor(i / from) + oy) * size + (i % from) + ox;
  const moved = (src: Uint8Array, fill: number) => {
    const out = new Uint8Array(n).fill(fill);
    for (let y = 0; y < from; y++) out.set(src.subarray(y * from, (y + 1) * from), (y + oy) * size + ox);
    return out;
  };
  const was = moved(world.stat.water, Water.Ocean);
  world.vegetation = moved(world.vegetation, 0);
  world.soil = moved(world.soil, 0);
  world.moisture = moved(world.moisture, 255);
  world.carrion = moved(world.carrion, 0);
  world.burnFlag = moved(world.burnFlag, 0);
  world.burnCells = world.burnCells.map(cell);
  for (const f of world.fires) {
    f.ox += ox;
    f.oy += oy;
  }
  for (const s of world.storms) {
    s.x += ox;
    s.y += oy;
  }
  for (const s of [...world.spells, ...world.scars, ...(world.legend ? [world.legend] : [])]) {
    s.x += ox;
    s.y += oy;
  }
  world.heightDelta = new Map([...world.heightDelta].map(([i, d]) => [cell(i), d]));
  for (const e of world.events) {
    if (e.x !== undefined) e.x += ox;
    if (e.y !== undefined) e.y += oy;
  }
  const L = world.life;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0) continue;
    L.x[s] += ox;
    L.y[s] += oy;
    L.tx[s] += ox;
    L.ty[s] += oy;
    // 0 means no drinking place is remembered.
    if (L.memX[s] !== 0) {
      L.memX[s] += ox;
      L.memY[s] += oy;
    }
  }
  const tOffset = world.cache.tOffset;
  world.size = size;
  world.cache = newLifeCache(size);
  world.cache.tOffset = tOffset;
  return was;
}
