/**
 * The island's volcano. Pressure builds day by day; when it gives way, lava
 * floods the upper slopes (burning everything on them), ash settles over a
 * wider ring and enriches the soil, and life has to reclaim the mountain.
 */
import { TICKS_PER_DAY } from './core.ts';
import { Water } from './worldgen.ts';
import { inventName } from './organisms.ts';
import { Rng } from './core.ts';
import { lavaKill } from './life.ts';
import { lavaToSea } from './geology.ts';
import type { World } from './world.ts';

export interface VolcanoState {
  name: string;
  /** Builds about half a unit a day; an eruption becomes likely past ERUPT_AT. */
  pressure: number;
  lastEruption: number;
  eruptions: number;
  /** Set once a rumbling warning has been issued for the coming eruption. */
  warned: boolean;
}

const ERUPT_AT = 160;
const WARN_AT = 130;

export function newVolcano(seed: number): VolcanoState {
  const rng = Rng.fromSeed(seed ^ 0x7011c0);
  return { name: `Mount ${inventName(() => rng.next())}`, pressure: 40 + rng.next() * 60, lastEruption: -1, eruptions: 0, warned: false };
}

/** Cells currently glowing with fresh lava (for the viewer): within a few days of an eruption. */
export function lavaGlow(world: World): number {
  const v = world.volcano;
  if (v.lastEruption < 0) return 0;
  const days = (world.tick - v.lastEruption) / TICKS_PER_DAY;
  return days < 0 ? 0 : days > 6 ? 0 : 1 - days / 6;
}

export function volcanoDaily(world: World): void {
  const v = world.volcano;
  const { rng, stat, size } = world;
  v.pressure += rng.next();
  const { x: cx, y: cy, r } = stat.volcano;
  if (!v.warned && v.pressure > WARN_AT) {
    v.warned = true;
    world.events.push({ tick: world.tick, type: 'volcano_rumble', significance: 3, title: `The ground trembles beneath ${v.name}`, detail: { pressure: Math.round(v.pressure) }, x: cx, y: cy });
  }
  if (v.pressure < ERUPT_AT || rng.next() > 0.08) return;

  // ---- Eruption ----
  const power = 0.6 + rng.next() * 0.5; // how far the lava runs, as a share of the cone
  const lavaR = r * power;
  const ashR = r * 1.8;
  let burned = 0;
  const fireId = world.nextId++;
  for (let y = Math.max(0, Math.floor(cy - ashR)); y <= Math.min(size - 1, Math.ceil(cy + ashR)); y++) {
    for (let x = Math.max(0, Math.floor(cx - ashR)); x <= Math.min(size - 1, Math.ceil(cx + ashR)); x++) {
      const i = y * size + x;
      if (stat.water[i] === Water.Ocean) continue;
      const d = Math.hypot(x - cx, y - cy);
      if (d > ashR) continue;
      if (d <= lavaR) {
        // Lava: nothing survives, and the ground is left as fresh rock with mineral-rich soil beneath.
        world.vegetation[i] = 0;
        world.carrion[i] = 0;
        world.soil[i] = Math.min(255, world.soil[i] + 30);
        if (!world.burnFlag[i] && stat.water[i] === Water.Land) {
          world.burnFlag[i] = 1;
          world.burnCells.push(i);
          world.burnFire.push(fireId);
          burned++;
        }
      } else {
        // Ash: smothers some plants, feeds the soil.
        world.vegetation[i] = Math.floor(world.vegetation[i] * 0.55);
        world.soil[i] = Math.min(255, world.soil[i] + Math.round(25 * (1 - d / ashR)));
      }
    }
  }
  world.fires.push({ id: fireId, startTick: world.tick, ox: cx, oy: cy, burned: 0, active: burned });
  const killed = lavaKill(world, cx, cy, lavaR);
  // On a growing island a strong eruption can send lava all the way to the sea and build new shore there.
  const reachedSea = world.geo !== null && power > 0.72 && lavaToSea(world, r * 4.5 * power);
  v.pressure = rng.next() * 30;
  v.warned = false;
  v.lastEruption = world.tick;
  v.eruptions++;
  world.events.push({
    tick: world.tick,
    type: 'eruption',
    significance: 5,
    title: `${v.name} erupts${killed ? `, killing ${killed.toLocaleString('en')} creature${killed === 1 ? '' : 's'}` : ''}${reachedSea ? '; lava pours into the sea' : ''}`,
    detail: { lavaCells: burned, killed, eruption: v.eruptions, ...(reachedSea ? { reachedSea } : {}) },
    x: cx,
    y: cy,
  });
}
