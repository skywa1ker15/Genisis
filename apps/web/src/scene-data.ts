/** Everything heavy about showing a world, worked out from its fields alone: run in scene.worker.ts, or on the page if there are no workers. */
import { DataUtils } from 'three';
import type { World } from '@genesis/engine';
import { groundData, sceneHeights, standing, terrainErrors, terrainMesh, type GroundData, type TerrainMesh } from './ground-maps.ts';
import { BUDGET, Planter, type FarPlan } from './planting.ts';
import { surfacePixels, type SurfacePixels } from './textures.ts';

export type Quality = 'low' | 'medium' | 'high';

/** `triangles` is the terrain's whole budget, whatever the size of the map. */
export const QUALITY: Record<Quality, { triangles: number; pixelRatio: number; shadow: number; clouds: number; texture: number }> = {
  low: { triangles: 50_000, pixelRatio: 1, shadow: 0, clouds: 7, texture: 128 },
  medium: { triangles: 150_000, pixelRatio: 1.5, shadow: 2048, clouds: 13, texture: 256 },
  high: { triangles: 360_000, pixelRatio: 2, shadow: 4096, clouds: 18, texture: 512 },
};
/** Triangles in the plain copy of the land that casts the shadows. */
const SHADOW_TRIANGLES = 40_000;

export interface SceneData {
  quality: Quality;
  /** Scene units to one unit of height. */
  hscale: number;
  /** Drawn height of every cell. */
  heights: Float32Array<ArrayBuffer>;
  /** The same for the graphics card, as half floats. */
  heightMap: Uint16Array<ArrayBuffer>;
  terrain: Omit<TerrainMesh, 'heights'>;
  shade: { position: Float32Array<ArrayBuffer>; index: Uint32Array<ArrayBuffer> } | null;
  ground: GroundData;
  /** Plants as they are drawn: thinned where a scar is still fresh. */
  plants: Uint8Array;
  far: FarPlan;
  surface: SurfacePixels;
}

/** Scene units to one unit of height: mountains keep their height when the map around the founding island grows. */
const heightScale = (world: World) => (world.geo?.base.size ?? world.size) * 0.3;

/** The painted maps alone: half of the work, so that it can be shared out. */
export function groundPart(world: World, quality: Quality): GroundData {
  const hscale = heightScale(world);
  return groundData(world, sceneHeights(world, hscale), hscale, quality);
}

/** All the rest. */
export function landPart(world: World, quality: Quality): Omit<SceneData, 'ground'> {
  const { size } = world;
  const q = QUALITY[quality];
  const hscale = heightScale(world);
  const H = sceneHeights(world, hscale);
  const errors = terrainErrors(H, size);
  // Animals and plants stand on the mesh as drawn, which is coarser than the map it came from.
  const { heights, ...terrain } = terrainMesh(H, size, q.triangles, errors);
  let shade: SceneData['shade'] = null;
  if (q.shadow) {
    const { position, index } = terrainMesh(H, size, SHADOW_TRIANGLES, errors);
    shade = { position, index };
  }
  const plants = standing(world);
  const b = BUDGET[quality];
  const far = new Planter({ ...world, vegetation: plants }, heights, b.density, b.tufts).farPlan(b.far, b.farTiles);
  const heightMap = new Uint16Array(heights.length);
  for (let i = 0; i < heights.length; i++) heightMap[i] = DataUtils.toHalfFloat(heights[i]);
  return { quality, hscale, heights, heightMap, terrain, shade, plants, far, surface: surfacePixels(q.texture) };
}

export const sceneData = (world: World, quality: Quality): SceneData => ({ ...landPart(world, quality), ground: groundPart(world, quality) });

/** Every buffer in a message, so that it is handed over rather than copied. */
export function buffersIn(value: unknown, into = new Set<ArrayBuffer>(), seen = new Set<object>()): ArrayBuffer[] {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    if (ArrayBuffer.isView(value)) into.add(value.buffer as ArrayBuffer);
    else if (value instanceof Map || value instanceof Set) for (const v of value.values()) buffersIn(v, into, seen);
    else for (const v of Object.values(value)) buffersIn(v, into, seen);
  }
  return [...into];
}
