/**
 * Fire, lava and small drifting lights. Everything burns where the checkpoint says it burns and
 * the volcano does what its pressure and last eruption call for; fireflies and dust are the only
 * things here that are pure mood.
 */
import * as THREE from 'three';
import { Water, hash2, lavaGlow, seasonalOffset, worldDate, type World } from '@genesis/engine';
import { AIR_GLSL, tierDefine, type Air, type Tier } from './scenery.ts';
import type { SurfaceTextures } from './textures.ts';
import type { SmokeColumn } from './weather.ts';

const BUDGET: Record<Tier, { flames: number; embers: number; fountain: number; motes: number }> = {
  low: { flames: 160, embers: 0, fountain: 160, motes: 0 },
  medium: { flames: 520, embers: 260, fountain: 420, motes: 260 },
  high: { flames: 1000, embers: 600, fountain: 800, motes: 520 },
};

type Height = (cell: number) => number;

/** Fires gathered into a few hearths, so each throws one column of smoke. */
function hearths(world: World): { x: number; y: number; cells: number }[] {
  const { size, burnCells } = world;
  const bin = Math.max(14, Math.round(size / 40));
  const bins = new Map<number, { x: number; y: number; cells: number }>();
  for (const i of burnCells) {
    const x = i % size;
    const y = (i - x) / size;
    const k = Math.floor(y / bin) * 4096 + Math.floor(x / bin);
    const b = bins.get(k);
    if (b) {
      b.x += x;
      b.y += y;
      b.cells++;
    } else bins.set(k, { x, y, cells: 1 });
  }
  return [...bins.values()].map((b) => ({ x: b.x / b.cells, y: b.y / b.cells, cells: b.cells })).sort((a, b) => b.cells - a.cells);
}

/** How restless the volcano is: 0 asleep … 1 about to give way, or erupting. */
export function volcanoMood(world: World): { glow: number; unrest: number } {
  return { glow: lavaGlow(world), unrest: Math.min(1, Math.max(0, (world.volcano.pressure - 60) / 100)) };
}

/** The columns of smoke this world is giving off. */
export function smokeColumns(world: World, height: Height): SmokeColumn[] {
  const { size, stat } = world;
  const out: SmokeColumn[] = [];
  const cell = (x: number, y: number) => Math.min(size - 1, Math.max(0, Math.round(y))) * size + Math.min(size - 1, Math.max(0, Math.round(x)));
  const v = stat.volcano;
  const { glow, unrest } = volcanoMood(world);
  if (v && v.r > 0) {
    const at = { x: v.x - size / 2, y: Math.max(0, height(cell(v.x, v.y))), z: v.y - size / 2 };
    if (glow > 0.02) {
      // Ash: a tall dark plume lit from beneath, shrinking as the lava cools.
      out.push({ ...at, size: v.r * (0.16 + 0.12 * glow), height: v.r * (1.5 + 2.6 * glow), dark: 0.42 - 0.24 * glow, alpha: 0.55 + 0.4 * glow, glow: 0.9 * glow, puffs: Math.round(60 + 190 * glow), seconds: 17 });
    } else {
      // At rest it only steams; more as pressure builds.
      out.push({ ...at, size: v.r * (0.09 + 0.07 * unrest), height: v.r * (0.75 + 1.1 * unrest), dark: 0.98 - 0.3 * unrest, alpha: 0.26 + 0.4 * unrest, glow: 0, puffs: Math.round(18 + 60 * unrest), seconds: 20 });
    }
  }
  if (world.burnCells.length && glow <= 0.02) {
    for (const h of hearths(world).slice(0, 7)) {
      const k = Math.min(1, Math.sqrt(h.cells) / 14);
      out.push({ x: h.x - size / 2, y: Math.max(0, height(cell(h.x, h.y))), z: h.y - size / 2, size: 2.6 + 7.5 * k, height: 34 + 78 * k, dark: 0.16, alpha: 0.42 + 0.35 * k, glow: 0.85, puffs: Math.round(16 + 46 * k), seconds: 11 + 5 * k });
    }
  }
  return out;
}

export class Vfx {
  readonly group = new THREE.Group();
  private readonly mats: THREE.ShaderMaterial[] = [];
  private readonly geos: THREE.BufferGeometry[] = [];
  private lavaLight?: THREE.PointLight;
  private fireLight?: THREE.PointLight;
  private lavaPower = 0;
  private firePower = 0;
  /** Where hot air shimmers: centre and reach in the scene, w = strength (0 = nowhere). */
  readonly heat = new THREE.Vector4(0, 0, 0, 0);

  constructor(private readonly air: Air, private readonly tier: Tier, private readonly tex: SurfaceTextures) {}

  build(world: World, height: Height): void {
    this.clear();
    const b = BUDGET[this.tier];
    const { size, stat } = world;
    const { glow } = volcanoMood(world);
    const v = stat.volcano;
    const top = Math.max(0, height(Math.min(size - 1, v.y) * size + Math.min(size - 1, v.x)));
    const lava = (i: number) => glow > 0 && Math.hypot((i % size) - v.x, Math.floor(i / size) - v.y) < v.r * 1.12;
    const burning = world.burnCells.filter((i) => !lava(i));
    if (burning.length) {
      this.flames(world, burning, height, b.flames);
      if (b.embers) this.embers(world, burning, height, b.embers);
      const h = hearths(world)[0];
      const cell = Math.round(h.y) * size + Math.round(h.x);
      this.fireLight = new THREE.PointLight(0xff7a2a, 0, 0, 1.7);
      this.fireLight.position.set(h.x - size / 2, height(cell) + 9, h.y - size / 2);
      this.firePower = 260 + 900 * Math.min(1, burning.length / 250);
      this.group.add(this.fireLight);
    }
    if (glow > 0) {
      this.fountain(v.x - size / 2, top, v.y - size / 2, v.r, glow, Math.round(b.fountain * (0.25 + 0.75 * glow)));
      this.lavaLight = new THREE.PointLight(0xff5a1a, 0, 0, 1.6);
      this.lavaLight.position.set(v.x - size / 2, top + v.r * 0.3, v.y - size / 2);
      this.lavaPower = glow * v.r * 42;
      this.group.add(this.lavaLight);
      this.heat.set(v.x - size / 2, top + v.r * 0.3, v.y - size / 2, glow);
    }
    if (b.motes) this.motes(world, height, b.motes);
  }

  update(time: number): void {
    // Firelight never holds still.
    const f = 0.8 + 0.13 * Math.sin(time * 9.1) + 0.09 * Math.sin(time * 23.7);
    const dark = 1 - 0.85 * this.air.uDay.value;
    if (this.fireLight) this.fireLight.intensity = this.firePower * f * dark;
    if (this.lavaLight) this.lavaLight.intensity = this.lavaPower * (0.75 + 0.25 * f) * dark;
  }

  private add(geo: THREE.BufferGeometry, mat: THREE.ShaderMaterial, order: number, points: boolean): void {
    const o = points ? new THREE.Points(geo, mat) : new THREE.Mesh(geo, mat);
    o.frustumCulled = false;
    o.renderOrder = order;
    this.geos.push(geo);
    this.mats.push(mat);
    this.group.add(o);
  }

  /** Upright tongues of flame, their shape cut from rising noise. */
  private flames(world: World, cells: number[], height: Height, max: number): void {
    const { size } = world;
    const count = Math.min(cells.length, max);
    const at = new Float32Array(count * 4);
    const look = new Float32Array(count * 2);
    // Fewer sprites than burning cells means bigger flames, so a large fire still reads as one.
    const swell = Math.min(1.9, Math.sqrt(cells.length / count));
    for (let k = 0; k < count; k++) {
      const i = cells[Math.floor((k * cells.length) / count)];
      const x = i % size;
      const y = (i - x) / size;
      const fuel = world.vegetation[i] / 255;
      at.set([x - size / 2 + hash2(i, 1, 2) - 0.5, height(i) - 0.2, y - size / 2 + hash2(i, 3, 4) - 0.5, (1.7 + 3.0 * fuel + 1.2 * hash2(i, 5, 6)) * swell], k * 4);
      look.set([hash2(i, 7, 8), 0.65 + 0.35 * hash2(i, 9, 1)], k * 2);
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aAt', new THREE.InstancedBufferAttribute(at, 4));
    g.setAttribute('aLook', new THREE.InstancedBufferAttribute(look, 2));
    g.instanceCount = count;
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.air, tNoise: { value: this.tex.noise } },
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: /* glsl */ `
attribute vec4 aAt;
attribute vec2 aLook;
uniform float uTime;
varying vec2 vUv;
varying vec2 vLook;
void main() {
  vUv = position.xy + vec2(0.5, 0.0);
  vLook = aLook;
  vec3 right = normalize(vec3(viewMatrix[0].x, 0.0, viewMatrix[2].x));
  vec3 up = normalize(vec3(viewMatrix[0].y, viewMatrix[1].y * 2.2, viewMatrix[2].y));
  float h = aAt.w * (0.85 + 0.25 * sin(uTime * (5.0 + 4.0 * aLook.x) + aLook.x * 40.0));
  vec3 p = aAt.xyz + right * position.x * aAt.w * 0.95 + up * position.y * h * 1.7;
  // Flames lean with the wind.
  p.x += position.y * position.y * aAt.w * 0.35;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D tNoise;
uniform float uTime;
varying vec2 vUv;
varying vec2 vLook;
void main() {
  vec2 q = vec2(vUv.x * 0.16 + vLook.x * 3.0, vUv.y * 0.14 - uTime * (0.22 + 0.1 * vLook.x));
  float n = texture2D(tNoise, q).r * 0.6 + texture2D(tNoise, q * 2.3 + 0.31).g * 0.4;
  float x = abs(vUv.x - 0.5 + (n - 0.5) * 0.35 * vUv.y) * 2.0;
  float body = 1.0 - smoothstep(0.0, 1.0, x / max(0.05, 0.92 * (1.0 - vUv.y * 0.85)));
  float f = body * 1.35 + n * 0.75 - vUv.y * 1.05 - 0.42;
  f *= smoothstep(0.0, 0.10, vUv.y) * 0.9 + 0.1;
  float a = smoothstep(0.05, 0.32, f);
  if (a < 0.01) discard;
  vec3 col = mix(vec3(0.85, 0.09, 0.01), vec3(1.0, 0.36, 0.04), smoothstep(0.08, 0.40, f));
  col = mix(col, vec3(1.0, 0.80, 0.36), smoothstep(0.38, 0.85, f));
  gl_FragColor = vec4(col * (0.7 + 0.75 * smoothstep(0.15, 0.8, f)) * a * vLook.y, a * 0.55);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.add(g, mat, 5, false);
  }

  /** Glowing motes that all follow one path formula, drawn as points. */
  private sparks(seed: Float32Array, origin: Float32Array, path: string, colour: string, px: number, order: number): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(origin, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.air },
      defines: { TIER: tierDefine(this.tier) },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
attribute vec4 aSeed;
varying float vA;
varying float vLife;
${AIR_GLSL}
void main() {
  vec3 p = position;
  float size = 1.0;
  float life = 0.0;
  float a = 1.0;
  ${path}
  vA = a;
  vLife = life;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = a < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
  gl_PointSize = clamp(size * ${px.toFixed(1)} / -mv.z, 1.0, 14.0);
}`,
      fragmentShader: /* glsl */ `
varying float vA;
varying float vLife;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float core = smoothstep(1.0, 0.0, d);
  float a = vA * core * core;
  vec3 col = ${colour};
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.add(g, mat, order, true);
  }

  private embers(world: World, cells: number[], height: Height, count: number): void {
    const { size } = world;
    const seed = new Float32Array(count * 4);
    const at = new Float32Array(count * 3);
    for (let k = 0; k < count; k++) {
      const i = cells[Math.floor(hash2(k, 5, 1) * cells.length)];
      at.set([(i % size) - size / 2, height(i) + 1, Math.floor(i / size) - size / 2], k * 3);
      for (let j = 0; j < 4; j++) seed[k * 4 + j] = hash2(k, j, 77);
    }
    this.sparks(
      seed,
      at,
      `life = fract(uTime * (0.16 + 0.16 * aSeed.x) + aSeed.y);
  float up = life * (12.0 + 26.0 * aSeed.z);
  p += vec3(up * 0.35 + sin(uTime * 2.1 + aSeed.w * 30.0) * 1.6 * life, up, cos(uTime * 1.7 + aSeed.x * 30.0) * 1.6 * life + (aSeed.w - 0.5) * 3.0);
  a = (1.0 - life) * smoothstep(0.0, 0.06, life);
  size = 0.55 + 0.5 * aSeed.w;`,
      'mix(vec3(3.2, 1.5, 0.35), vec3(1.6, 0.22, 0.03), vLife)',
      520,
      7,
    );
  }

  /** Molten rock thrown from the crater, falling back on the cone. */
  private fountain(x: number, y: number, z: number, r: number, glow: number, count: number): void {
    const seed = new Float32Array(count * 4);
    const at = new Float32Array(count * 3);
    for (let k = 0; k < count; k++) {
      at.set([x + (hash2(k, 1, 31) - 0.5) * r * 0.08, y + r * 0.02, z + (hash2(k, 2, 31) - 0.5) * r * 0.08], k * 3);
      for (let j = 0; j < 4; j++) seed[k * 4 + j] = hash2(k, j, 131);
    }
    const v = (r * (0.18 + 0.34 * glow)).toFixed(2);
    this.sparks(
      seed,
      at,
      `float span = 2.6 + 1.4 * aSeed.x;
  float beat = 0.72 + 0.28 * sin(floor(uTime / span + aSeed.y) * 2.4 + aSeed.y);
  life = fract(uTime / span + aSeed.y);
  float t = life * 2.2;
  float ang = aSeed.z * 6.2832;
  float throwUp = ${v} * (0.7 + 0.6 * aSeed.w) * beat;
  float out1 = ${v} * (0.08 + 0.34 * aSeed.x);
  p += vec3(cos(ang) * out1 * t + t * 1.5, throwUp * t * (2.0 - t) * 0.95 - 0.10 * throwUp * t * t, sin(ang) * out1 * t);
  a = smoothstep(1.0, 0.7, life);
  size = 0.9 + 1.3 * aSeed.w;`,
      'mix(vec3(5.0, 2.2, 0.5), vec3(2.0, 0.22, 0.03), vLife)',
      560,
      7,
    );
  }

  /** Fireflies over warm, damp, green ground after dark; drifting pollen in the same places by day. */
  private motes(world: World, height: Height, count: number): void {
    const { size, stat } = world;
    const warm = seasonalOffset(worldDate(world.tick).yearPhase);
    const seed: number[] = [];
    const at: number[] = [];
    for (let k = 0; k < count * 14 && at.length < count * 3; k++) {
      const i = stat.land[Math.floor(hash2(k, 11, 3) * stat.land.length)];
      if (i === undefined || stat.water[i] !== Water.Land) continue;
      if (stat.baseTemp[i] + warm < 13 || world.vegetation[i] < 60 || world.moisture[i] < 80 || world.burnFlag[i]) continue;
      // Each spot carries a few, so they gather rather than speckle.
      for (let j = 0; j < 4 && at.length < count * 3; j++) {
        at.push((i % size) - size / 2 + (hash2(k, j, 5) - 0.5) * 7, height(i) + 0.8 + hash2(k, j, 6) * 2.4, Math.floor(i / size) - size / 2 + (hash2(k, j, 7) - 0.5) * 7);
        seed.push(hash2(k, j, 21), hash2(k, j, 22), hash2(k, j, 23), hash2(k, j, 24));
      }
    }
    if (!at.length) return;
    this.sparks(
      new Float32Array(seed),
      new Float32Array(at),
      `float w = uTime * (0.35 + 0.4 * aSeed.x) + aSeed.y * 40.0;
  p += vec3(sin(w) * 2.2 + sin(w * 0.37) * 1.7, sin(w * 1.3 + 2.0) * 0.7, cos(w * 0.83) * 2.2);
  float close = smoothstep(230.0, 60.0, length(p - cameraPosition));
  float pulse = pow(0.5 + 0.5 * sin(uTime * (1.2 + aSeed.z) + aSeed.w * 30.0), 5.0);
  float dusk = 1.0 - smoothstep(0.05, 0.4, uDay);
  a = close * mix(0.10, pulse, dusk);
  life = 1.0 - dusk;
  size = mix(0.7, 0.35, life);`,
      'mix(vec3(1.5, 2.1, 0.45), vec3(1.0, 0.95, 0.75), vLife)',
      430,
      7,
    );
  }

  private clear(): void {
    for (const o of [...this.group.children]) this.group.remove(o);
    for (const g of this.geos) g.dispose();
    for (const m of this.mats) m.dispose();
    this.geos.length = this.mats.length = 0;
    this.lavaLight?.dispose();
    this.fireLight?.dispose();
    this.lavaLight = this.fireLight = undefined;
    this.heat.w = 0;
  }

  dispose(): void {
    this.clear();
    this.group.removeFromParent();
  }
}
