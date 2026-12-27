/**
 * Environmental simulation: seasons, temperature, rainfall, soil moisture,
 * storms, drought, wildfire, vegetation growth and soil formation.
 *
 * Fields are stored as bytes and updated with stochastic rounding, so the
 * in-memory world is exactly what a snapshot stores — resuming from a
 * checkpoint is indistinguishable from never having stopped.
 */
import { DAYS_PER_YEAR, TICKS_PER_DAY, worldDate } from './core.ts';
import { SHALLOW_DEPTH, Water, type StaticWorld } from './worldgen.ts';
import { capacity, tempSuit, type World } from './world.ts';
import { climateOffset, spellTemp, thermalSpells } from './upheaval.ts';
import { regionName } from './describe.ts';

const TAU = Math.PI * 2;

/** Air temperature (°C) of a cell at a given tick. */
export function temperatureAt(world: World, i: number, tick = world.tick): number {
  const d = worldDate(tick);
  return world.stat.baseTemp[i] + climateOffset(world) + spellTemp(thermalSpells(world), i % world.size, Math.floor(i / world.size)) + seasonalOffset(d.yearPhase) + 4 * Math.sin(TAU * (d.dayPhase - 0.25));
}

export function seasonalOffset(yearPhase: number): number {
  return 10 * Math.sin(TAU * (yearPhase - 0.125));
}

/** One simulated hour of climate. */
export function envStep(world: World): void {
  const { stat, moisture, rng } = world;
  const { baseTemp, rainBase, waterProx, land } = stat;
  const date = worldDate(world.tick);
  const tOffset = climateOffset(world) + seasonalOffset(date.yearPhase) + 4 * Math.sin(TAU * (date.dayPhase - 0.25));
  const wetSeason = 1 + 0.4 * Math.sin(TAU * date.yearPhase);
  const rainMul = 1.6 * wetSeason * (world.drought.active ? 0.4 : 1);

  for (let k = 0; k < land.length; k++) {
    const i = land[k];
    const m = moisture[i];
    const t = baseTemp[i] + tOffset;
    let nm = m + rainBase[i] * rainMul - m * 0.004;
    if (t > 0) nm -= t * 0.045 * (m * (1 / 255) + 0.15);
    const floor = waterProx[i];
    if (nm < floor) nm += (floor - nm) * 0.1;
    let f = Math.floor(nm);
    if (rng.next() < nm - f) f++;
    moisture[i] = f < 0 ? 0 : f > 255 ? 255 : f;
  }

  stepStorms(world, wetSeason);
  stepFires(world, tOffset);
}

function stepStorms(world: World, wetSeason: number): void {
  const { stat, moisture, rng, size } = world;
  if (rng.next() < 0.018 * wetSeason * (world.drought.active ? 0.3 : 1)) {
    const r = rng.range(size * 0.04, size * 0.11);
    world.storms.push({
      id: world.nextId++,
      x: -r * 0.5,
      y: rng.range(0, size),
      vx: rng.range(0.6, 1.5) * (size / 512),
      vy: rng.range(-0.35, 0.35) * (size / 512),
      r,
      power: rng.range(0.4, 1),
      life: Math.round(rng.range(60, 220)),
      startTick: world.tick,
      drenched: 0,
    });
  }
  for (let s = world.storms.length - 1; s >= 0; s--) {
    const st = world.storms[s];
    st.x += st.vx;
    st.y += st.vy;
    st.life--;
    const r2 = st.r * st.r;
    const x0 = Math.max(0, Math.floor(st.x - st.r));
    const x1 = Math.min(size - 1, Math.ceil(st.x + st.r));
    const y0 = Math.max(0, Math.floor(st.y - st.r));
    const y1 = Math.min(size - 1, Math.ceil(st.y + st.r));
    for (let y = y0; y <= y1; y++) {
      const dy = y - st.y;
      for (let x = x0; x <= x1; x++) {
        const dx = x - st.x;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r2) continue;
        const i = y * size + x;
        if (stat.water[i] === Water.Ocean || stat.water[i] === Water.Lake) continue;
        const add = st.power * (1 - d2 / r2) * 5;
        let f = Math.floor(add);
        if (rng.next() < add - f) f++;
        if (f > 0) {
          const nm = moisture[i] + f;
          moisture[i] = nm > 255 ? 255 : nm;
          st.drenched++;
        }
      }
    }
    if (st.life <= 0 || st.x - st.r > size) {
      world.storms.splice(s, 1);
      const scale = st.power * st.r * (512 / size);
      if (scale > 36) {
        const cx = Math.min(size - 1, Math.max(0, Math.round(st.x - st.vx * 20)));
        const cy = Math.min(size - 1, Math.max(0, Math.round(st.y)));
        world.events.push({
          tick: world.tick,
          type: 'storm',
          significance: scale > 48 ? 3 : 2,
          title: `${scale > 48 ? 'A great storm' : 'A storm'} crossed the ${regionName(world, cx, cy)}`,
          detail: { radius: Math.round(st.r), power: +st.power.toFixed(2), hours: Math.round((world.tick - st.startTick) / 6) },
          x: cx,
          y: cy,
        });
      }
    }
  }
}

function stepFires(world: World, tOffset: number): void {
  const { stat, vegetation, moisture, soil, rng, size, burnFlag } = world;
  const land = stat.land;

  // Lightning / spontaneous ignition: only hot, dry, well-fuelled cells catch.
  if (land.length > 0 && rng.next() < (world.drought.active ? 0.9 : 0.45)) {
    const i = land[rng.int(land.length)];
    if (
      !burnFlag[i] &&
      vegetation[i] >= 90 &&
      moisture[i] <= 65 &&
      stat.baseTemp[i] + tOffset >= 16 &&
      rng.next() < 0.5
    ) {
      const id = world.nextId++;
      world.fires.push({ id, startTick: world.tick, ox: i % size, oy: Math.floor(i / size), burned: 0, active: 1 });
      world.burnCells.push(i);
      world.burnFire.push(id);
      burnFlag[i] = 1;
    }
  }
  if (world.burnCells.length === 0) return;

  const cells = world.burnCells;
  const owners = world.burnFire;
  const nextCells: number[] = [];
  const nextOwners: number[] = [];
  const fireById = new Map(world.fires.map((f) => [f.id, f]));
  for (let b = 0; b < cells.length; b++) {
    const i = cells[b];
    const fire = fireById.get(owners[b])!;
    const x = i % size;
    const y = (i - x) / size;
    // Spread to dry, fuelled neighbours.
    for (let k = 0; k < 4; k++) {
      const xx = x + (k === 0 ? 1 : k === 1 ? -1 : 0);
      const yy = y + (k === 2 ? 1 : k === 3 ? -1 : 0);
      if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
      const j = yy * size + xx;
      if (burnFlag[j] || vegetation[j] < 55 || moisture[j] > 75 || stat.water[j] !== Water.Land) continue;
      const p = 0.42 * (vegetation[j] / 255) * (1 - moisture[j] / 90);
      if (rng.next() < p) {
        burnFlag[j] = 1;
        nextCells.push(j);
        nextOwners.push(fire.id);
        fire.active++;
      }
    }
    // Consume fuel.
    const v = vegetation[i] - 55;
    vegetation[i] = v < 0 ? 0 : v;
    if (vegetation[i] < 12 || moisture[i] > 110) {
      burnFlag[i] = 0;
      fire.active--;
      fire.burned++;
      const s = soil[i] + 5; // ash
      soil[i] = s > 255 ? 255 : s;
    } else {
      nextCells.push(i);
      nextOwners.push(fire.id);
    }
  }
  world.burnCells = nextCells;
  world.burnFire = nextOwners;

  for (let f = world.fires.length - 1; f >= 0; f--) {
    const fire = world.fires[f];
    if (fire.active > 0) continue;
    world.fires.splice(f, 1);
    const scaled = fire.burned * ((512 * 512) / (size * size));
    if (scaled < 40) continue;
    world.events.push({
      tick: world.tick,
      type: 'wildfire',
      significance: scaled > 4000 ? 4 : scaled > 600 ? 3 : 2,
      title: `Wildfire burned ${fire.burned.toLocaleString('en')} cells in the ${regionName(world, fire.ox, fire.oy)}`,
      detail: { cells: fire.burned, hours: Math.round((world.tick - fire.startTick) / 6) },
      x: fire.ox,
      y: fire.oy,
    });
  }
}

const lakeBedsOf = new WeakMap<StaticWorld, Uint32Array>();
/** Lake cells shallow enough for water plants (indices); worked out once per terrain. */
export function lakeBeds(stat: StaticWorld): Uint32Array {
  let beds = lakeBedsOf.get(stat);
  if (!beds) {
    const cells: number[] = [];
    for (let i = 0; i < stat.water.length; i++) if (stat.water[i] === Water.Lake && stat.waterLevel[i] - stat.height[i] < SHALLOW_DEPTH) cells.push(i);
    lakeBedsOf.set(stat, (beds = Uint32Array.from(cells)));
  }
  return beds;
}

/**
 * Kelp and seagrass in the shallow sea, pondweed in the lakes: quick-growing, fed by the season's light and
 * warmth. Spores drift everywhere, so a bare bed is always settled in time, and sooner beside a living one.
 */
function growWaterPlants(world: World, beds: Uint32Array, tOffset: number): void {
  const { stat, vegetation, rng, size } = world;
  const { baseTemp, water } = stat;
  for (let k = 0; k < beds.length; k++) {
    const i = beds[k];
    const kind = water[i];
    const v = vegetation[i];
    // Water is slow to warm and cool, and its plants do well in colder water than land plants.
    const t = baseTemp[i] + tOffset * 0.5;
    const suit = t < 12 ? tempSuit(t + 6) : tempSuit(t);
    if (v < 3) {
      const x = i % size;
      const near =
        (x > 0 && water[i - 1] === kind && vegetation[i - 1] >= 40) ||
        (x < size - 1 && water[i + 1] === kind && vegetation[i + 1] >= 40) ||
        (i >= size && water[i - size] === kind && vegetation[i - size] >= 40) ||
        (i < size * (size - 1) && water[i + size] === kind && vegetation[i + size] >= 40);
      if (rng.next() < (near ? 0.12 : 0.015) * suit) vegetation[i] = 4;
      continue;
    }
    const cap = capacity(stat, i, 255, 0);
    const nv = v < cap ? v + 0.12 * suit * v * (1 - v / cap) : v - (v - cap) * 0.05;
    let f = Math.floor(nv);
    if (rng.next() < nv - f) f++;
    vegetation[i] = f < 0 ? 0 : f > 255 ? 255 : f;
  }
}

/** One simulated day of slow processes: plants, soil, drought regime, calendar. */
export function dailyStep(world: World): void {
  const { stat, vegetation, moisture, soil, rng, size } = world;
  const { land, baseTemp, slope, water } = stat;
  const { pollen, blocks } = world.cache;
  const date = worldDate(world.tick);
  const tOffset = seasonalOffset(date.yearPhase) + climateOffset(world);

  for (let k = 0; k < land.length; k++) {
    const i = land[k];
    if (water[i] !== Water.Land || world.burnFlag[i]) continue;
    const m = moisture[i];
    const s = soil[i];
    const v = vegetation[i];
    const t = baseTemp[i] + tOffset;
    const suit = tempSuit(t);
    const cap = capacity(stat, i, m, s);

    if (v === 0) {
      // Bare ground stays bare unless seeded from a living neighbour.
      if (suit > 0.2 && cap > 30) {
        const x = i % size;
        const seeded =
          (x > 0 && vegetation[i - 1] >= 40) ||
          (x < size - 1 && vegetation[i + 1] >= 40) ||
          (i >= size && vegetation[i - size] >= 40) ||
          (i < size * (size - 1) && vegetation[i + size] >= 40);
        if (seeded && rng.next() < 0.02 * suit) vegetation[i] = 3;
      }
    } else {
      let dv = 0;
      // Plants that small animals and flyers visit set more seed.
      if (v < cap) dv = 0.04 * suit * v * (1 - v / cap) * (0.88 + 0.24 * pollen[(((i / size) | 0) >> 4) * blocks + ((i % size) >> 4)]);
      else dv = -(v - cap) * 0.008;
      if (m < 12) dv -= 1.5; // drought stress
      if (t < -18) dv -= 0.4; // hard frost dieback
      const nv = v + dv;
      let f = Math.floor(nv);
      if (rng.next() < nv - f) f++;
      vegetation[i] = f < 0 ? 0 : f > 255 ? 255 : f;
    }

    // Soil: plant litter builds it, rain strips it from bare slopes.
    let ds = (v / 255) * 0.03;
    if (v < 40 && m > 120) ds -= slope[i] * 0.12;
    if (ds !== 0) {
      const ns = s + ds;
      let f = Math.floor(ns);
      if (rng.next() < ns - f) f++;
      soil[i] = f < 1 ? 1 : f > 255 ? 255 : f;
    }
  }

  growWaterPlants(world, stat.shallow, tOffset);
  growWaterPlants(world, lakeBeds(stat), tOffset);

  // Drought regime.
  if (world.drought.active) {
    if (world.tick >= world.drought.endTick) {
      world.drought.active = false;
      world.events.push({
        tick: world.tick,
        type: 'drought_end',
        significance: 2,
        title: `The drought has broken after ${Math.round((world.tick - world.drought.startTick) / TICKS_PER_DAY)} days`,
        detail: {},
      });
    }
  } else if (rng.next() < 1 / 500) {
    const days = Math.round(rng.range(22, 55));
    world.drought = { active: true, startTick: world.tick, endTick: world.tick + days * TICKS_PER_DAY };
    world.events.push({
      tick: world.tick,
      type: 'drought_start',
      significance: 3,
      title: 'A drought has taken hold of the world',
      detail: { expectedDays: days },
    });
  }

  // Calendar.
  const dayIdx = date.day - 1;
  if (dayIdx % (DAYS_PER_YEAR / 4) === 0) {
    if (dayIdx === 0) {
      world.events.push({
        tick: world.tick,
        type: 'new_year',
        significance: 2,
        title: `Year ${date.year} begins`,
        detail: {},
      });
    }
    world.events.push({
      tick: world.tick,
      type: 'season',
      significance: 1,
      title: `${date.season} begins`,
      detail: { year: date.year },
    });
  }
}
