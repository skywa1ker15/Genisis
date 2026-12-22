/**
 * Weather and smoke: fair-weather cloud, the storms, fires and volcano the world really has, and
 * the shadows they throw. Every cloud and smoke puff is one lit billboard in a single draw call.
 */
import * as THREE from 'three';
import { hash2, seasonalOffset, worldDate, type Storm, type World } from '@genesis/engine';
import { AIR_GLSL, tierDefine, type Air, type Tier } from './scenery.ts';
import { billowTexture, type SurfaceTextures } from './textures.ts';

const PUFF_CAP: Record<Tier, number> = { low: 240, medium: 620, high: 1050 };
const SHADOW_N = 128;

/** x y z radius | shade opacity spin sheet | fire-glow, height above its cloud's base, squash, near-fade */
const STRIDE = 12;

interface Cloud {
  x: number;
  z: number;
  speed: number;
  first: number;
  count: number;
}

export class Weather {
  readonly group = new THREE.Group();
  private readonly cap: number;
  private readonly data: Float32Array;
  private readonly sorted: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly puffGeo: THREE.InstancedBufferGeometry;
  private readonly puffMat: THREE.ShaderMaterial;
  private readonly order: number[] = [];
  private readonly key: Float32Array;
  private used = 0;
  private clouds: Cloud[] = [];
  private rest = new Float32Array(0);
  private storms: { storm: Storm; first: number; count: number; bolts: number; next: number; cold: boolean }[] = [];
  private columns: { x: number; y: number; z: number; size: number; height: number; dark: number; glow: number; first: number; count: number; rate: number; alpha: number }[] = [];
  private readonly shadow = new Uint8Array(SHADOW_N * SHADOW_N);
  private readonly shadowTex: THREE.DataTexture;
  private shadowIn = 0;
  private span = 1;
  private size = 1;
  private altitude = 1;
  private stormBase = 1;
  private rain?: { lines: THREE.LineSegments; flakes?: THREE.Points; shafts: THREE.Mesh; uniforms: { uStorm: { value: THREE.Vector4[] } } };
  private bolt?: THREE.Mesh;
  private boltLeft = 0;
  private clock = 0;
  /** Set for visitors who prefer less motion: no lightning flashes. */
  private readonly calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private readonly air: Air, private readonly tier: Tier, private readonly tex: SurfaceTextures) {
    this.cap = PUFF_CAP[tier];
    this.data = new Float32Array(this.cap * STRIDE);
    this.sorted = new Float32Array(this.cap * STRIDE);
    this.key = new Float32Array(this.cap);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.sorted, STRIDE, 1);
    this.buffer.setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('iPlace', new THREE.InterleavedBufferAttribute(this.buffer, 4, 0));
    g.setAttribute('iLook', new THREE.InterleavedBufferAttribute(this.buffer, 4, 4));
    g.setAttribute('iMore', new THREE.InterleavedBufferAttribute(this.buffer, 4, 8));
    g.instanceCount = 0;
    this.puffGeo = g;
    this.puffMat = puffMaterial(air, tier);
    const mesh = new THREE.Mesh(g, this.puffMat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    this.group.add(mesh);
    this.shadowTex = new THREE.DataTexture(this.shadow, SHADOW_N, SHADOW_N, THREE.RedFormat, THREE.UnsignedByteType);
    this.shadowTex.magFilter = this.shadowTex.minFilter = THREE.LinearFilter;
  }

  /** Lay out the sky for a world: `top` is the scene height of the highest ground. */
  build(world: World, top: number, cloudCount: number, columns: SmokeColumn[]): void {
    this.clearRain();
    this.size = world.size;
    this.span = world.size * 1.75;
    this.used = 0;
    this.clouds = [];
    this.storms = [];
    this.columns = [];
    this.altitude = Math.max(top * 0.82, world.size * 0.1);
    this.stormBase = Math.max(top * 0.62, world.size * 0.075);
    const seed = world.seed;
    // Dry spells have emptier skies.
    const n = Math.round(cloudCount * (world.drought.active ? 0.35 : 1));
    const perCloud = this.tier === 'low' ? 6 : this.tier === 'medium' ? 13 : 20;
    const storms = world.storms.slice(0, 4);
    const perStorm = this.tier === 'low' ? 26 : this.tier === 'medium' ? 62 : 110;
    for (const st of storms) this.addStorm(world, st, perStorm);
    for (const c of columns) this.addColumn(c);
    for (let k = 0; k < n && this.used + perCloud <= this.cap; k++) this.addCloud(seed, k, perCloud);
    this.rest = this.data.slice(0, this.used * STRIDE);
    this.order.length = this.used;
    for (let i = 0; i < this.used; i++) this.order[i] = i;
    this.puffGeo.instanceCount = this.used;
    if (storms.length) this.buildRain(storms);
    this.air.uCloudMap.value = this.shadowTex;
    this.air.uCloudSpan.value = this.span;
    this.shadowIn = 0;
  }

  private put(i: number, v: number[]): void {
    this.data.set(v, i * STRIDE);
  }

  private addCloud(seed: number, k: number, puffs: number): void {
    const h = (j: number) => hash2(seed ^ 0xc10d, k, j);
    const first = this.used;
    const w = this.size * (0.030 + 0.034 * h(3));
    const alt = this.altitude * (1 + 0.22 * h(4));
    for (let p = 0; p < puffs; p++) {
      // Evenly wound outward from the middle, so no cloud has a hole in it.
      const a = p * 2.4 + h(10 + p * 5) * 0.8;
      const d = Math.sqrt((p + 0.6 * h(11 + p * 5)) / puffs);
      // Heaped in the middle, thin at the edges, flat underneath.
      const heap = (1 - d) * (0.6 + 0.6 * h(12 + p * 5));
      const r = w * (0.42 + 0.42 * heap + 0.14 * h(13 + p * 5));
      this.put(this.used++, [Math.cos(a) * d * w * 1.75, alt + heap * w * 0.62, Math.sin(a) * d * w * 0.95, r, 1, 0.78 - 0.3 * d, h(14 + p * 5) * 6.28, p % 4, 0, 0.25 + heap * 0.75, 0.72, 1]);
    }
    // Most keep to the open sea north and south, so the island stays in view.
    let z = h(2) - 0.5;
    if (Math.abs(z) < 0.24 && h(6) < 0.6) z = z < 0 ? z - 0.24 : z + 0.24;
    this.clouds.push({ x: (h(1) - 0.5) * this.span, z: z * this.span, speed: this.size * (0.0035 + 0.003 * h(5)), first, count: puffs });
  }

  private addStorm(world: World, st: Storm, puffs: number): void {
    const h = (j: number) => hash2(st.id ^ 0x570, j, 3);
    const first = this.used;
    const base = this.stormBase;
    const tall = st.r * (0.55 + 0.75 * st.power);
    for (let p = 0; p < puffs && this.used < this.cap; p++) {
      const a = h(p * 6) * Math.PI * 2;
      const u = h(p * 6 + 1);
      const layer = p / puffs;
      if (layer < 0.42) {
        // A broad dark shelf…
        const d = Math.sqrt(u);
        this.put(this.used++, [Math.cos(a) * d * st.r * 0.98, base + st.r * (0.05 + 0.10 * h(p * 6 + 2)), Math.sin(a) * d * st.r * 0.98, st.r * (0.30 + 0.12 * h(p * 6 + 3)), 0.34 + 0.12 * h(p * 6 + 4), 0.88, a * 3, p % 4, 0, 0.05 + 0.2 * h(p * 6 + 2), 0.62, 1]);
      } else if (layer < 0.86) {
        // …towers boiling up out of it, narrowing…
        const up = h(p * 6 + 2);
        const d = Math.sqrt(u) * (0.72 - 0.42 * up);
        this.put(this.used++, [Math.cos(a) * d * st.r, base + st.r * 0.12 + up * tall, Math.sin(a) * d * st.r, st.r * (0.30 - 0.09 * up + 0.08 * h(p * 6 + 3)), 0.62 + 0.38 * up, 0.92, a * 3, p % 4, 0, 0.2 + 0.8 * up, 0.92, 1]);
      } else {
        // …and an anvil spreading where it can rise no further, combed downwind.
        const d = Math.sqrt(u) * 0.85;
        this.put(this.used++, [Math.cos(a) * d * st.r + st.r * 0.28, base + st.r * 0.16 + tall * (1.0 + 0.06 * h(p * 6 + 2)), Math.sin(a) * d * st.r * 0.8, st.r * 0.34, 0.98, 0.62, a, p % 4, 0, 1, 0.34, 1]);
      }
    }
    const { size, stat } = world;
    const cx = Math.min(size - 1, Math.max(0, Math.round(st.x)));
    const cy = Math.min(size - 1, Math.max(0, Math.round(st.y)));
    const cold = stat.baseTemp[cy * size + cx] + seasonalOffset(worldDate(world.tick).yearPhase) < 0;
    this.storms.push({ storm: st, first, count: this.used - first, bolts: 0, next: 2 + 4 * h(999), cold });
  }

  private addColumn(c: SmokeColumn): void {
    const count = Math.min(Math.round(c.puffs * (this.tier === 'low' ? 0.35 : this.tier === 'medium' ? 0.7 : 1)), this.cap - this.used);
    if (count <= 0) return;
    this.columns.push({ ...c, first: this.used, count, rate: 1 / c.seconds });
    this.used += count;
  }

  /** Move everything by `dt` seconds. `tick` is the world time on screen: storms are where they really were then. */
  update(dt: number, tick: number, now: number, camera: THREE.Camera): void {
    if (this.used === 0) return;
    this.clock += dt;
    const d = this.data;
    const rest = this.rest;
    const half = this.span / 2;
    for (const c of this.clouds) {
      c.x += c.speed * dt;
      if (c.x > half) c.x -= this.span;
      // Fade in and out at the edges of the sky instead of popping.
      const fade = Math.min(1, (half - Math.abs(c.x)) / (this.span * 0.07));
      for (let i = c.first; i < c.first + c.count; i++) {
        const o = i * STRIDE;
        d[o] = rest[o] + c.x;
        d[o + 2] = rest[o + 2] + c.z;
        d[o + 5] = rest[o + 5] * fade;
      }
    }
    const lost = this.size / 2;
    for (const s of this.storms) {
      const back = Math.min(0, tick - now) / 6;
      const x = s.storm.x + s.storm.vx * back - lost;
      const z = s.storm.y + s.storm.vy * back - lost;
      const there = tick >= s.storm.startTick ? 1 : 0;
      for (let i = s.first; i < s.first + s.count; i++) {
        const o = i * STRIDE;
        // The towers turn over slowly.
        const boil = Math.sin(this.clock * 0.35 + i * 1.7) * s.storm.r * 0.014;
        d[o] = rest[o] + x + boil;
        d[o + 1] = rest[o + 1] + boil * rest[o + 9];
        d[o + 2] = rest[o + 2] + z;
        d[o + 5] = rest[o + 5] * there;
      }
    }
    for (const c of this.columns) this.moveColumn(c);
    this.placeRain(tick, now);
    this.strike(dt, tick, now);
    this.sortPuffs(camera);
    if (--this.shadowIn <= 0) {
      this.shadowIn = 5;
      this.castShadows();
    }
  }

  /** Smoke leaves the ground small and dense, leans downwind as it climbs, and thins as it spreads. */
  private moveColumn(c: (typeof this.columns)[number]): void {
    for (let k = 0; k < c.count; k++) {
      const s = (k + 0.5) / c.count;
      const life = (s + this.clock * c.rate) % 1;
      const turn = Math.floor(s + this.clock * c.rate);
      const h1 = hash2(k, turn, c.first);
      const h2 = hash2(k, turn, c.first + 7);
      const o = (c.first + k) * STRIDE;
      const climb = 1 - (1 - life) ** 1.7;
      const wide = c.size * (0.45 + 2.1 * life);
      this.data[o] = c.x + (h1 - 0.5) * wide * 1.1 + life * life * c.height * 0.55;
      this.data[o + 1] = c.y + climb * c.height + c.size * 0.2;
      this.data[o + 2] = c.z + (h2 - 0.5) * wide * 1.1 + life * life * c.height * 0.12;
      this.data[o + 3] = wide * (0.62 + 0.3 * h1);
      this.data[o + 4] = c.dark + (1 - c.dark) * 0.35 * life;
      this.data[o + 5] = c.alpha * Math.min(1, life * 9) * (1 - life) ** 1.25;
      this.data[o + 6] = h2 * 6.28 + life * (h1 - 0.5) * 2.4;
      this.data[o + 7] = k % 4;
      this.data[o + 8] = c.glow * Math.max(0, 1 - life * 4.5);
      this.data[o + 9] = 0.35 + 0.65 * life;
      this.data[o + 10] = 1;
      this.data[o + 11] = 0.5;
    }
  }

  /** Far puffs first, so nearer ones cover them. */
  private sortPuffs(camera: THREE.Camera): void {
    const { x, y, z } = camera.position;
    const d = this.data;
    const key = this.key;
    for (let i = 0; i < this.used; i++) {
      const o = i * STRIDE;
      key[i] = (d[o] - x) ** 2 + (d[o + 1] - y) ** 2 + (d[o + 2] - z) ** 2;
    }
    this.order.sort((a, b) => key[b] - key[a]);
    for (let i = 0; i < this.used; i++) {
      const o = this.order[i] * STRIDE;
      for (let k = 0; k < STRIDE; k++) this.sorted[i * STRIDE + k] = d[o + k];
    }
    this.buffer.clearUpdateRanges();
    this.buffer.addUpdateRange(0, this.used * STRIDE);
    this.buffer.needsUpdate = true;
  }

  /** Stamp every puff, seen from above, into the map the ground and sea read their cloud shadow from. */
  private castShadows(): void {
    const map = this.shadow;
    map.fill(0);
    const k = SHADOW_N / this.span;
    const d = this.data;
    for (let i = 0; i < this.used; i++) {
      const o = i * STRIDE;
      const r = Math.max(1.1, d[o + 3] * k * 1.05);
      const cx = (d[o] / this.span + 0.5) * SHADOW_N - 0.5;
      const cy = (d[o + 2] / this.span + 0.5) * SHADOW_N - 0.5;
      const a = d[o + 5] * 150;
      if (a < 1) continue;
      for (let y = Math.max(1, Math.ceil(cy - r)); y <= Math.min(SHADOW_N - 2, Math.floor(cy + r)); y++) {
        for (let x = Math.max(1, Math.ceil(cx - r)); x <= Math.min(SHADOW_N - 2, Math.floor(cx + r)); x++) {
          const q = 1 - ((x - cx) ** 2 + (y - cy) ** 2) / (r * r);
          if (q <= 0) continue;
          const j = y * SHADOW_N + x;
          // Overlapping puffs deepen the shade toward, never past, full cover.
          map[j] += (255 - map[j]) * (q * a) * (1 / 255);
        }
      }
    }
    this.shadowTex.needsUpdate = true;
  }

  /** Shadows fall away from the sun by the height of the cloud. */
  aim(sun: THREE.Vector3, day: number): void {
    const y = Math.max(0.3, sun.y);
    this.air.uCloudShift.value.set((sun.x / y) * this.altitude, (sun.z / y) * this.altitude);
    this.air.uCloudDark.value = 0.62 * day;
  }

  // ---- rain, snow and lightning ----
  private buildRain(storms: Storm[]): void {
    const uStorm = { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0)) };
    const own = { ...this.air, uStorm, uBase: { value: this.stormBase }, tNoise: { value: this.tex.noise } };
    const drops = this.tier === 'low' ? 350 : this.tier === 'medium' ? 1300 : 2600;
    const wet = storms.map((s, i) => ({ s, i })).filter(({ i }) => !this.storms[i].cold);
    const icy = storms.map((s, i) => ({ s, i })).filter(({ i }) => this.storms[i].cold);
    const scatter = (list: typeof wet, each: number, ends: number) => {
      const seed = new Float32Array(list.length * each * ends * 4);
      const end = new Float32Array(list.length * each * ends * 2);
      let k = 0;
      for (const { s, i } of list) {
        for (let q = 0; q < each; q++) {
          const a = hash2(s.id, q, 1) * Math.PI * 2;
          const r = Math.sqrt(hash2(s.id, q, 2)) * 0.9;
          for (let e = 0; e < ends; e++) {
            seed.set([Math.cos(a) * r, hash2(s.id, q, 3), Math.sin(a) * r, hash2(s.id, q, 4)], k * 4);
            end.set([e, i], k * 2);
            k++;
          }
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(k * 3), 3));
      g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
      g.setAttribute('aEnd', new THREE.BufferAttribute(end, 2));
      return g;
    };
    const fall = (snow: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: own,
        transparent: true,
        depthWrite: false,
        vertexShader: /* glsl */ `
attribute vec4 aSeed;
attribute vec2 aEnd;
uniform vec4 uStorm[4];
uniform float uBase;
uniform float uTime;
varying float vA;
void main() {
  vec4 s = uStorm[int(aEnd.y + 0.5)];
  float drop = fract(aSeed.y - uTime * ${snow ? '(0.045 + 0.03 * aSeed.w)' : '(1.0 + 0.5 * aSeed.w)'} );
  vec3 p = vec3(s.x + aSeed.x * s.z, drop * uBase, s.y + aSeed.z * s.z);
  ${snow ? 'p.xz += vec2(sin(uTime * 0.9 + aSeed.w * 40.0), cos(uTime * 0.7 + aSeed.y * 40.0)) * 2.2;' : 'p.y += aEnd.x * (4.0 + 5.0 * aSeed.w); p.x += (uBase - p.y) * 0.10;'}
  vA = s.w * smoothstep(0.0, 0.08, drop) * smoothstep(1.0, 0.85, drop) ${snow ? '' : '* (1.0 - aEnd.x * 0.85)'};
  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(420.0 / -mv.z, 1.0, 6.0);
  // Flakes smaller than a pixel fade instead of turning into dots.
  vA *= clamp(420.0 / -mv.z, 0.25, 1.0);
}`,
        fragmentShader: /* glsl */ `
uniform float uDay;
varying float vA;
void main() {
  float a = vA * ${snow ? 'smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5)) * 0.85' : '0.34'};
  gl_FragColor = vec4(${snow ? 'vec3(0.88, 0.93, 1.0)' : 'vec3(0.62, 0.72, 0.84)'} * (0.12 + 0.88 * uDay), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      });
    const lines = new THREE.LineSegments(scatter(wet, drops, 2), fall(false));
    lines.frustumCulled = false;
    lines.renderOrder = 5;
    let flakes: THREE.Points | undefined;
    if (icy.length) {
      flakes = new THREE.Points(scatter(icy, Math.round(drops * 0.8), 1), fall(true));
      flakes.frustumCulled = false;
      flakes.renderOrder = 5;
      this.group.add(flakes);
    }

    // Curtains: nested, ragged veils hanging from the shelf, thinning where they are seen edge-on.
    const layers = this.tier === 'low' ? 1 : 3;
    const tube = new THREE.CylinderGeometry(1, 1.04, 1, 40, 1, true).translate(0, 0.5, 0);
    const g = new THREE.InstancedBufferGeometry();
    g.index = tube.index;
    g.setAttribute('position', tube.getAttribute('position'));
    g.setAttribute('normal', tube.getAttribute('normal'));
    const which = new Float32Array(storms.length * layers * 2);
    for (let i = 0; i < storms.length; i++) for (let l = 0; l < layers; l++) which.set([i, 0.88 - l * 0.27], (i * layers + l) * 2);
    g.setAttribute('aWhich', new THREE.InstancedBufferAttribute(which, 2));
    g.instanceCount = storms.length * layers;
    const shafts = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        uniforms: own,
        defines: { TIER: tierDefine(this.tier) },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
attribute vec2 aWhich;
uniform vec4 uStorm[4];
uniform float uBase;
varying vec3 vP;
varying vec3 vN;
varying vec3 vLoc;
varying float vA;
void main() {
  vec4 s = uStorm[int(aWhich.x + 0.5)];
  vec3 p = vec3(position.x * aWhich.y * s.z, position.y * uBase * 1.12, position.z * aWhich.y * s.z);
  p.x += (1.0 - position.y) * uBase * 0.10;
  vLoc = vec3(atan(position.z, position.x) * aWhich.y, position.y, aWhich.y);
  vN = normal;
  vA = s.w;
  p.xz += s.xy;
  vP = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`,
        fragmentShader: /* glsl */ `
uniform sampler2D tNoise;
uniform vec3 uSunDir;
uniform float uTime;
uniform float uDay;
uniform vec3 uHorizon;
uniform vec4 uFlash;
varying vec3 vP;
varying vec3 vN;
varying vec3 vLoc;
varying float vA;
void main() {
  vec3 view = normalize(cameraPosition - vP);
  float facing = abs(dot(normalize(vN.xz), normalize(view.xz + 1e-4)));
  float ang = vLoc.x * 1.5915;
  float veil = texture2D(tNoise, vec2(ang * 1.0, vLoc.z * 3.7 + uTime * 0.004)).r;
  float streak = texture2D(tNoise, vec2(ang * 5.0, vLoc.y * 0.16 + uTime * 0.16 + vLoc.z)).g;
  float a = smoothstep(0.18, 0.75, veil) * (0.55 + 0.75 * streak);
  a *= smoothstep(0.0, 0.55, facing) * smoothstep(0.0, 0.22, vLoc.y) * smoothstep(1.0, 0.82, vLoc.y);
  // From straight above the veils would show as rings, so they only read from the side.
  a *= smoothstep(0.97, 0.6, view.y);
  vec3 col = mix(vec3(0.30, 0.36, 0.44), uHorizon, 0.35) * (0.05 + 0.75 * uDay) + vec3(0.6, 0.7, 1.0) * uFlash.w * 0.25;
  gl_FragColor = vec4(col, a * vA * 0.42);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
      }),
    );
    shafts.frustumCulled = false;
    shafts.renderOrder = 4;
    this.group.add(shafts, lines);
    this.rain = { lines, flakes, shafts, uniforms: { uStorm } };

    this.bolt = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 6, 9), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    this.bolt.visible = false;
    this.bolt.frustumCulled = false;
    this.bolt.renderOrder = 7;
    this.group.add(this.bolt);
  }

  private placeRain(tick: number, now: number): void {
    if (!this.rain) return;
    const back = Math.min(0, tick - now) / 6;
    this.storms.forEach(({ storm: s }, i) => {
      this.rain!.uniforms.uStorm.value[i].set(s.x + s.vx * back - this.size / 2, s.y + s.vy * back - this.size / 2, s.r, tick >= s.startTick ? 0.45 + 0.55 * s.power : 0);
    });
  }

  /** Strong storms spark every few seconds: a jagged channel and a flash that lights cloud and ground. */
  private strike(dt: number, tick: number, now: number): void {
    const flash = this.air.uFlash.value;
    if (this.boltLeft > 0) {
      this.boltLeft -= dt;
      // Two quick pulses, then an afterglow.
      const t = 0.42 - this.boltLeft;
      flash.w = this.boltLeft <= 0 ? 0 : (t < 0.07 ? 1 : t < 0.12 ? 0.25 : t < 0.2 ? 0.85 : Math.max(0, 0.5 - (t - 0.2) * 2.3)) * 1.25;
      if (this.bolt) this.bolt.visible = this.boltLeft > 0.2;
    }
    if (this.calm) return;
    for (const s of this.storms) {
      if (s.cold || s.storm.power < 0.5 || tick < s.storm.startTick) continue;
      s.next -= dt;
      if (s.next > 0) continue;
      s.bolts++;
      s.next = 3.5 + 7 * hash2(s.storm.id, s.bolts, 5) * (1.6 - s.storm.power);
      this.strikeNow(s.storm, s.bolts, tick, now);
    }
  }

  private strikeNow(st: Storm, nth: number, tick: number, now: number): void {
    if (!this.bolt) return;
    const h = (j: number) => hash2(st.id ^ (nth * 7919), j, 9);
    const back = Math.min(0, tick - now) / 6;
    const a = h(1) * Math.PI * 2;
    const r = Math.sqrt(h(2)) * st.r * 0.6;
    const x = st.x + st.vx * back - this.size / 2 + Math.cos(a) * r;
    const z = st.y + st.vy * back - this.size / 2 + Math.sin(a) * r;
    const pos: number[] = [];
    const branch = (px: number, py: number, pz: number, to: number, w: number, depth: number, salt: number) => {
      const n = 9;
      const dy = (to - py) / n;
      for (let k = 0; k < n; k++) {
        const nx = px + (h(salt + k * 3) - 0.5) * st.r * 0.16;
        const nz = pz + (h(salt + k * 3 + 1) - 0.5) * st.r * 0.16;
        const ny = py + dy;
        const ww = w * (1 - k / (n * 1.6));
        // Two crossed ribbons read as a line from any side.
        for (const [ox, oz] of [[ww, 0], [0, ww]]) pos.push(px - ox, py, pz - oz, px + ox, py, pz + oz, nx + ox, ny, nz + oz, px - ox, py, pz - oz, nx + ox, ny, nz + oz, nx - ox, ny, nz - oz);
        if (depth > 0 && h(salt + k * 3 + 2) > 0.62) branch(nx, ny, nz, Math.max(to, ny - st.r * 0.25), ww * 0.45, depth - 1, salt + 100 + k * 40);
        px = nx;
        py = ny;
        pz = nz;
      }
    };
    branch(x, this.stormBase + st.r * 0.1, z, 0, this.size * 0.00075, 1, 20);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
    this.bolt.geometry.dispose();
    this.bolt.geometry = g;
    this.air.uFlash.value.set(x, this.stormBase * 0.9, z, 0);
    this.boltLeft = 0.42;
  }

  private clearRain(): void {
    for (const o of [this.rain?.lines, this.rain?.flakes, this.rain?.shafts, this.bolt]) {
      if (!o) continue;
      this.group.remove(o);
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    this.rain = undefined;
    this.bolt = undefined;
    this.boltLeft = 0;
    this.air.uFlash.value.w = 0;
  }

  dispose(): void {
    this.clearRain();
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.shadowTex.dispose();
    this.group.removeFromParent();
  }
}

/** A standing column of smoke, steam or ash. */
export interface SmokeColumn {
  x: number;
  y: number;
  z: number;
  /** Width at the source, and how high it climbs before it is gone. */
  size: number;
  height: number;
  /** 0 black … 1 white. */
  dark: number;
  alpha: number;
  /** Firelight from below, 0..1. */
  glow: number;
  puffs: number;
  /** Seconds from the ground to the top. */
  seconds: number;
}

function puffMaterial(air: Air, tier: Tier): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { ...air, tPuff: { value: billowTexture() } },
    defines: { TIER: tierDefine(tier) },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
attribute vec4 iPlace;
attribute vec4 iLook;
attribute vec4 iMore;
varying vec2 vUv;
varying vec3 vWorld;
varying vec4 vLook; // shade, opacity, glow, height in its cloud
varying vec2 vSpin;
varying vec4 vHaze;
${AIR_GLSL}
void main() {
  float c = cos(iLook.z);
  float s = sin(iLook.z);
  vec2 q = position.xy;
  vec2 r = vec2(q.x * c - q.y * s, q.x * s + q.y * c);
  r.y *= iMore.z;
  vec4 mv = viewMatrix * vec4(iPlace.xyz, 1.0);
  mv.xy += r * iPlace.w * 1.35;
  vWorld = iPlace.xyz + (vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x) * r.x + vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y) * r.y) * iPlace.w;
  vec2 cell = vec2(mod(iLook.w, 2.0), floor(iLook.w * 0.5 + 0.01));
  vUv = (cell + 0.5 + q * 0.49) * 0.5;
  // Puffs the camera is about to fly through dissolve.
  float near = smoothstep(iPlace.w * 0.9, iPlace.w * (1.2 + 3.0 * iMore.w), -mv.z);
  vLook = vec4(iLook.x, iLook.y * near, iMore.x, iMore.y);
  vSpin = vec2(c, s);
  // Haze varies too slowly across one puff to be worth working out per pixel.
  vHaze.rgb = throughAir(vec3(0.0), iPlace.xyz);
  vHaze.a = throughAir(vec3(1.0), iPlace.xyz).g - vHaze.g;
  gl_Position = vLook.y < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
}`,
    fragmentShader: /* glsl */ `
uniform sampler2D tPuff;
varying vec2 vUv;
varying vec3 vWorld;
varying vec4 vLook;
varying vec2 vSpin;
varying vec4 vHaze;
${AIR_GLSL}
void main() {
  vec4 t = texture2D(tPuff, vUv);
  float a = t.a * vLook.y;
  if (a < 0.004) discard;
  vec2 g = (t.rg - 0.5) * 2.0;
  g = vec2(g.x * vSpin.x - g.y * vSpin.y, g.x * vSpin.y + g.y * vSpin.x);
  vec3 n = normalize(vec3(g, 0.55));
  vec3 lamp = (viewMatrix * vec4(uDay > 0.03 ? uSunDir : uMoonDir, 0.0)).xyz;
  vec3 up = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
  float lit = clamp(dot(n, lamp) * 0.6 + 0.45, 0.0, 1.0);
  float sky = dot(n, up) * 0.5 + 0.5;
  // Tops in full light, undersides in the cloud's own shadow.
  float body = mix(0.42, 1.0, vLook.w) * mix(0.72, 1.0, sky);
  vec3 lampCol = uDay > 0.03 ? uSunCol * uDay : vec3(0.13, 0.17, 0.28);
  vec3 col = lampCol * lit * body * 0.86 + mix(uHorizon, uTop, 0.35) * (0.30 + 0.35 * sky) * mix(0.75, 1.0, vLook.w);
  // Thin edges glow when the sun is behind them.
  vec3 view = normalize(vWorld - cameraPosition);
  col += lampCol * pow(max(dot(view, uSunDir), 0.0), 8.0) * (1.0 - t.b) * 0.6;
  col *= vLook.x;
  col += vec3(1.0, 0.33, 0.07) * vLook.z * (0.35 + 0.9 * (1.0 - sky));
  col += vec3(0.62, 0.72, 1.0) * flashAt(vWorld) * (0.35 + 0.65 * t.b) * 1.1;
  gl_FragColor = vec4(col * vHaze.a + vHaze.rgb, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}
