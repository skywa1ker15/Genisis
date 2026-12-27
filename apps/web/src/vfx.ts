/**
 * Fire, lava and small drifting lights. Everything burns where the checkpoint says it burns and
 * the volcano does what its pressure and last eruption call for; fireflies and dust are the only
 * things here that are pure mood. What the great spells lay over the land is here too: a plague's
 * mist, the whiteout of a blizzard, the haze of a heatwave, blossom and falling ash.
 */
import * as THREE from 'three';
import { Water, climateOffset, hash2, lavaGlow, seasonalOffset, worldDate, type Spell, type SpellKind, type World } from '@genesis/engine';
import { AIR_GLSL, tierDefine, type Air, type Tier } from './scenery.ts';
import type { SurfaceTextures } from './textures.ts';
import { spellPlace, type SmokeColumn } from './weather.ts';

const BUDGET: Record<Tier, { flames: number; embers: number; fountain: number; motes: number; petals: number; ash: number; veils: number }> = {
  low: { flames: 160, embers: 0, fountain: 160, motes: 0, petals: 500, ash: 500, veils: 1 },
  medium: { flames: 520, embers: 260, fountain: 420, motes: 260, petals: 2200, ash: 1800, veils: 2 },
  high: { flames: 1000, embers: 600, fountain: 800, motes: 520, petals: 4500, ash: 3600, veils: 3 },
};

type Height = (cell: number) => number;

/** Spells that spread a veil over the ground, as the shader numbers them. */
const VEIL: Partial<Record<SpellKind, number>> = { blizzard: 1, plague: 2, blight: 3, heatwave: 4, bloom: 5, swarm: 6, redtide: 7, frenzy: 8, anomaly: 9 };
/** Ground spells drawn at once; must match the arrays in the shaders (and in ground.ts). */
export const GROUND_SPELLS = 4;
/** The spells that change the look of the ground, in the order every shader lists them. */
export const groundSpells = (world: World): Spell[] => world.spells.filter((s) => VEIL[s.kind]).slice(0, GROUND_SPELLS);
export const veilCode = (s: Spell): number => VEIL[s.kind] ?? 0;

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

  /** Spells over the ground: x, z, reach, strength. The ground's own shader reads the same places. */
  readonly places = Array.from({ length: GROUND_SPELLS }, () => new THREE.Vector4(0, 0, 1, 0));
  private spells: Spell[] = [];
  private winter?: Spell;
  private readonly ash = { value: 0 };
  private size = 1;
  private now = 0;
  private lowlands?: THREE.DataTexture;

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

    this.size = size;
    this.now = world.tick;
    this.spells = groundSpells(world);
    this.winter = world.spells.find((s) => s.kind === 'winter');
    if (this.spells.length) {
      this.lowlands = heightTexture(size, height);
      this.veils(b.veils);
      if (this.spells.some((s) => s.kind === 'bloom')) this.petals(b.petals);
    }
    if (this.winter) this.ashfall(b.ash);
    this.placeSpells(world.tick);
  }

  private placeSpells(tick: number): void {
    this.places.forEach((p, i) => {
      const s = this.spells[i];
      if (!s) return void p.set(0, 0, 1, 0);
      const { x, z, k } = spellPlace(s, tick, this.now, this.size);
      p.set(x, z, s.r, k);
    });
    this.ash.value = this.winter ? spellPlace(this.winter, tick, this.now, this.size).k : 0;
  }

  /** `tick` is the world time on screen: spells stand where they really stood then. */
  update(time: number, tick: number): void {
    this.placeSpells(tick);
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
    const warm = seasonalOffset(worldDate(world.tick).yearPhase) + climateOffset(world);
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

  // ---- what the great spells lay over the land ----
  private spellUniforms() {
    return { ...this.air, uSpell: { value: this.places }, uKind: { value: Array.from({ length: GROUND_SPELLS }, (_, i) => (this.spells[i] ? veilCode(this.spells[i]) : 0)) }, tNoise: { value: this.tex.noise }, tLand: { value: this.lowlands! }, uSize: { value: this.size } };
  }

  /** Sheets of mist, driven snow, dust or haze that follow the lie of the land. */
  private veils(layers: number): void {
    const rings = this.tier === 'low' ? 20 : 40;
    const spokes = this.tier === 'low' ? 40 : 80;
    const pos: number[] = [0, 0, 0];
    const idx: number[] = [];
    for (let r = 1; r <= rings; r++) {
      for (let a = 0; a < spokes; a++) {
        const t = (a / spokes) * Math.PI * 2;
        pos.push((Math.cos(t) * r) / rings, 0, (Math.sin(t) * r) / rings);
        const b = (a + 1) % spokes;
        const at = (q: number, k: number) => (q === 0 ? 0 : 1 + (q - 1) * spokes + k);
        if (r === 1) idx.push(0, at(1, b), at(1, a));
        else idx.push(at(r - 1, a), at(r, b), at(r, a), at(r - 1, a), at(r - 1, b), at(r, b));
      }
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    g.setIndex(idx);
    const which: number[] = [];
    this.spells.forEach((s, i) => {
      // Dust and pollen are a single thin sheet; mist and snow have depth.
      const n = s.kind === 'plague' || s.kind === 'blizzard' ? layers : 1;
      for (let l = 0; l < n; l++) which.push(i, l / n);
    });
    g.setAttribute('aWhich', new THREE.InstancedBufferAttribute(new Float32Array(which), 2));
    g.instanceCount = which.length / 2;
    const mat = new THREE.ShaderMaterial({
      uniforms: this.spellUniforms(),
      defines: { TIER: tierDefine(this.tier) },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
attribute vec2 aWhich;
uniform vec4 uSpell[${GROUND_SPELLS}];
uniform float uKind[${GROUND_SPELLS}];
uniform sampler2D tLand;
uniform float uSize;
varying vec3 vWorld;
varying float vEdge;
varying float vLand;
varying float vLayer;
varying float vK;
varying float vSteep;
flat varying int vKind;
void main() {
  int i = int(aWhich.x + 0.5);
  vec4 s = uSpell[i];
  vKind = int(uKind[i] + 0.5);
  vLayer = aWhich.y;
  vK = s.w;
  vEdge = length(position.xz);
  vec3 p = vec3(position.x * s.z + s.x, 0.0, position.z * s.z + s.y);
  float h = texture2D(tLand, p.xz / uSize + 0.5).r;
  vLand = h;
  // Mist and dust do not settle on the side of a cone; driven snow goes over everything.
  vec2 up = vec2(texture2D(tLand, (p.xz + vec2(7.0, 0.0)) / uSize + 0.5).r - texture2D(tLand, (p.xz - vec2(7.0, 0.0)) / uSize + 0.5).r, texture2D(tLand, (p.xz + vec2(0.0, 7.0)) / uSize + 0.5).r - texture2D(tLand, (p.xz - vec2(0.0, 7.0)) / uSize + 0.5).r) / 14.0;
  vSteep = h > 0.0 && vKind != 1 ? smoothstep(1.0, 0.45, length(up)) : 1.0;
  float lift = vKind == 1 ? 5.0 + aWhich.y * 26.0 : vKind == 2 ? 2.5 + aWhich.y * 9.0 : 6.5;
  p.y = max(h, 0.0) + lift;
  vWorld = p;
  gl_Position = s.w <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * viewMatrix * vec4(p, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D tNoise;
varying vec3 vWorld;
varying float vEdge;
varying float vLand;
varying float vLayer;
varying float vK;
varying float vSteep;
flat varying int vKind;
${AIR_GLSL}
void main() {
  vec2 p = vWorld.xz;
  float shore = smoothstep(-0.5, 1.5, vLand);
  float n1 = texture2D(tNoise, p * 0.0043 + vLayer * 0.37 + uTime * vec2(0.0022, 0.0011)).r;
  float ragged = smoothstep(1.0, 0.62, vEdge + (n1 - 0.5) * 0.5);
  vec3 lamp = uDay > 0.03 ? uSunCol * uDay : vec3(0.10, 0.13, 0.21);
  vec3 light = lamp * 0.75 + mix(uHorizon, uTop, 0.35) * 0.45;
  vec3 col;
  float a;
  if (vKind == 1) {
    // Whiteout: long streamers of snow tearing downwind.
    float s1 = texture2D(tNoise, vec2(p.x * 0.0030 - uTime * (0.10 + vLayer * 0.05), p.y * 0.017 + n1 * 0.10 + vLayer)).r;
    float s2 = texture2D(tNoise, vec2(p.x * 0.011 - uTime * 0.24, p.y * 0.055 + n1 * 0.2)).g;
    a = (0.16 + 0.75 * smoothstep(0.36, 0.72, s1 * 0.65 + s2 * 0.35)) * (TIER == 0 ? 0.85 : 0.62) * smoothstep(-0.3, 0.6, 1.0 - vEdge * vEdge);
    col = vec3(0.90, 0.95, 1.02) * light;
  } else if (vKind == 2) {
    // Plague: a sick green damp that pools and curls.
    float n2 = texture2D(tNoise, p * 0.0125 - uTime * vec2(0.0035, -0.0022) + n1 * 0.12).g;
    float d = smoothstep(0.38, 0.72, n1 * 0.55 + n2 * 0.45);
    a = d * (TIER == 0 ? 0.8 : 0.52) * shore;
    col = mix(vec3(0.13, 0.18, 0.05), vec3(0.50, 0.60, 0.25), smoothstep(0.3, 0.7, n2)) * (light * 0.85 + vec3(0.03, 0.05, 0.01));
  } else if (vKind == 3) {
    // Blight: the canopy itself seen through brown, mottled where some plants still stand.
    float n2 = texture2D(tNoise, p * 0.021).r;
    a = (0.34 + 0.42 * smoothstep(0.30, 0.62, n2)) * shore;
    col = mix(vec3(0.30, 0.17, 0.07), vec3(0.46, 0.33, 0.15), texture2D(tNoise, p * 0.07).g) * light;
  } else if (vKind == 4) {
    // Heat: glaring dusty air that swims.
    float swim = texture2D(tNoise, p * 0.012 + vec2(sin(uTime * 0.9 + p.y * 0.08), cos(uTime * 0.7 + p.x * 0.08)) * 0.012 + vec2(0.0, uTime * 0.008)).g;
    a = (0.06 + 0.19 * smoothstep(0.3, 0.7, swim)) * (0.35 + 0.65 * shore);
    col = vec3(1.16, 0.93, 0.58) * light;
  } else if (vKind == 6) {
    // Locusts: a dark, boiling cloud with a grain of wings in it.
    float n2 = texture2D(tNoise, p * 0.019 + uTime * vec2(0.021, 0.013) + n1 * 0.2).g;
    float grain = texture2D(tNoise, p * 0.23 + vec2(sin(uTime * 3.1), cos(uTime * 2.7)) * 0.06 + uTime * 0.09).r;
    a = smoothstep(0.34, 0.66, n2) * (0.35 + 0.6 * step(0.5, grain)) * 0.85 * shore;
    col = mix(vec3(0.10, 0.08, 0.03), vec3(0.33, 0.27, 0.10), grain) * light;
  } else if (vKind == 7) {
    // Red tide: a stain in the sea, streaked by the currents.
    float n2 = texture2D(tNoise, p * vec2(0.010, 0.017) + uTime * 0.002 + n1 * 0.15).g;
    a = (0.35 + 0.5 * smoothstep(0.35, 0.65, n2)) * (1.0 - shore) * smoothstep(1.0, 0.45, vEdge + (n2 - 0.5) * 0.5);
    col = mix(vec3(0.42, 0.05, 0.04), vec3(0.72, 0.16, 0.08), n2) * light;
  } else if (vKind == 8) {
    // Blood frenzy: dust kicked up red.
    float n2 = texture2D(tNoise, p * 0.015 + uTime * vec2(0.006, -0.004)).g;
    a = smoothstep(0.40, 0.72, n1 * 0.4 + n2 * 0.6) * 0.5 * shore;
    col = mix(vec3(0.38, 0.07, 0.04), vec3(0.78, 0.30, 0.16), n2) * light;
  } else if (vKind == 9) {
    // Something without a name: a slow shimmer whose colours never settle.
    float n2 = texture2D(tNoise, p * 0.008 + uTime * vec2(-0.003, 0.004) + n1 * 0.12).g;
    float hue = texture2D(tNoise, p * 0.0024 - uTime * 0.0012).b * 0.9 + uTime * 0.03;
    a = 0.16 + smoothstep(0.34, 0.62, n2) * 0.5;
    col = (0.55 + 0.45 * cos(6.2832 * (hue + vec3(0.0, 0.36, 0.62)))) * (0.35 + 0.65 * light);
  } else {
    // Bloom: pollen hanging in sunlit drifts.
    float n2 = texture2D(tNoise, p * 0.016 + uTime * 0.003).g;
    float hue = texture2D(tNoise, p * 0.0071 + 0.4).b;
    a = smoothstep(0.42, 0.75, n2) * 0.22 * shore;
    col = mix(vec3(1.0, 0.52, 0.70), vec3(1.05, 0.90, 0.42), smoothstep(0.4, 0.6, hue)) * light;
  }
  a *= ragged * vSteep * min(1.0, vK * 1.15);
  // Sheets the camera is about to pass through dissolve.
  a *= smoothstep(3.0, 26.0, length(cameraPosition - vWorld));
  if (a < 0.004) discard;
  gl_FragColor = vec4(throughAir(col, vWorld), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.add(g, mat, 5, false);
  }

  /** Petals on the wind over ground in flower. */
  private petals(count: number): void {
    const list = this.spells.map((s, i) => ({ s, i })).filter(({ s }) => s.kind === 'bloom');
    const seed = new Float32Array(count * 4);
    const which = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      const { s, i } = list[k % list.length];
      const a = hash2(s.id, k, 1) * Math.PI * 2;
      const r = Math.sqrt(hash2(s.id, k, 2));
      seed.set([Math.cos(a) * r, Math.sin(a) * r, hash2(s.id, k, 3), hash2(s.id, k, 4)], k * 4);
      which[k] = i;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    g.setAttribute('aSpell', new THREE.BufferAttribute(which, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: this.spellUniforms(),
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
attribute vec4 aSeed;
attribute float aSpell;
uniform vec4 uSpell[${GROUND_SPELLS}];
uniform sampler2D tLand;
uniform float uSize;
uniform float uTime;
varying float vA;
varying vec3 vCol;
varying float vTurn;
void main() {
  vec4 s = uSpell[int(aSpell + 0.5)];
  float life = fract(aSeed.z + uTime * (0.030 + 0.03 * aSeed.w));
  float w = uTime * 0.8 + aSeed.w * 60.0;
  vec2 xz = s.xy + aSeed.xy * s.z * 0.95 + vec2(life * 34.0 + sin(w) * 2.6, cos(w * 0.8) * 2.6);
  float h = texture2D(tLand, xz / uSize + 0.5).r;
  vec3 p = vec3(xz.x, max(h, 0.0) + 1.0 + sin(life * 3.14159) * (8.0 + 20.0 * aSeed.w), xz.y);
  vA = s.w * step(0.0, h) * smoothstep(0.0, 0.1, life) * smoothstep(1.0, 0.85, life);
  float c = fract(aSeed.w * 7.3);
  vCol = c < 0.42 ? vec3(1.0, 0.45, 0.66) : c < 0.66 ? vec3(1.0, 0.93, 0.95) : c < 0.86 ? vec3(1.0, 0.76, 0.22) : vec3(0.66, 0.42, 1.0);
  vTurn = w * 1.7;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float px = 760.0 * (0.8 + 0.5 * aSeed.z) / -mv.z;
  gl_Position = vA < 0.01 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
  gl_PointSize = clamp(px, 1.6, 9.0);
  vA *= clamp(px / 1.6, 0.55, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform vec3 uSunCol;
uniform float uDay;
varying float vA;
varying vec3 vCol;
varying float vTurn;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  q = vec2(q.x * cos(vTurn) - q.y * sin(vTurn), q.x * sin(vTurn) + q.y * cos(vTurn));
  float d = length(q * vec2(1.0, 1.9)) * 2.0;
  float a = smoothstep(1.0, 0.7, d) * vA;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vCol * (uSunCol * uDay * 0.95 + vec3(0.13, 0.15, 0.22)), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.add(g, mat, 6, true);
  }

  /** Ash sifting down everywhere, in a box that travels with the camera. */
  private ashfall(count: number): void {
    const seed = new Float32Array(count * 4);
    for (let k = 0; k < count * 4; k++) seed[k] = hash2(k, 17, 5);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.air, uAsh: this.ash },
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
attribute vec4 aSeed;
uniform float uTime;
uniform float uAsh;
varying float vA;
varying float vShade;
const float BOX = 105.0;
void main() {
  vec3 drift = vec3(uTime * (1.2 + aSeed.w), -uTime * (4.0 + 4.0 * aSeed.w), uTime * 0.6);
  drift.xz += vec2(sin(uTime * 0.8 + aSeed.w * 50.0), cos(uTime * 0.6 + aSeed.x * 50.0)) * 1.6;
  vec3 p = cameraPosition + mod(aSeed.xyz * BOX + drift - cameraPosition, BOX) - BOX * 0.5;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float px = 170.0 * (0.6 + 0.8 * aSeed.w) / -mv.z;
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(px, 1.4, 9.0);
  vA = uAsh * clamp(px / 1.4, 0.3, 1.0) * smoothstep(2.0, 9.0, -mv.z) * smoothstep(BOX * 0.5, BOX * 0.36, length(p - cameraPosition));
  vShade = 0.45 + 0.55 * fract(aSeed.w * 9.7);
}`,
      fragmentShader: /* glsl */ `
uniform float uDay;
varying float vA;
varying float vShade;
void main() {
  float a = smoothstep(0.5, 0.22, length(gl_PointCoord - 0.5)) * vA * 0.9;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vec3(0.50, 0.48, 0.46) * vShade * (0.18 + 0.82 * uDay), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.add(g, mat, 8, true);
  }

  private clear(): void {
    this.lowlands?.dispose();
    this.lowlands = undefined;
    this.spells = [];
    this.winter = undefined;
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

/** The land's height, coarse and rounded up, so whatever is laid over it stays clear of the peaks. */
function heightTexture(size: number, height: Height): THREE.DataTexture {
  const n = 256;
  const k = size / n;
  const top = new Float32Array(n * n).fill(-20);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      for (let v = 0; v < 3; v++) for (let u = 0; u < 3; u++) top[y * n + x] = Math.max(top[y * n + x], height(Math.min(size - 1, Math.floor((y + v / 3) * k)) * size + Math.min(size - 1, Math.floor((x + u / 3) * k))));
    }
  }
  const out = new Uint16Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let hi = -20;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) hi = Math.max(hi, top[Math.min(n - 1, Math.max(0, y + v)) * n + Math.min(n - 1, Math.max(0, x + u))]);
      // Open sea stays open sea right up to the shore.
      const own = top[y * n + x];
      out[y * n + x] = THREE.DataUtils.toHalfFloat(own < 0 ? own : hi);
    }
  }
  const t = new THREE.DataTexture(out, n, n, THREE.RedFormat, THREE.HalfFloatType);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
