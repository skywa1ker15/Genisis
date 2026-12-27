/**
 * Everything rooted or resting on the island: forests, undergrowth, grass, sea plants and rocks.
 * What stands where follows from the world itself (vegetation, moisture, climate, slope, the
 * volcano, the date) and from hashes of the seed, so every visitor sees the same trees and a
 * grazed or burnt slope looks it. Nothing here changes the world.
 *
 * Trees sit on a jittered grid, at most one per block. Three levels of detail hand over by
 * distance from the camera: all of them as simple silhouettes, drawn once and left on the
 * graphics card; and, near the camera, chunks made on demand and gathered into one instanced
 * mesh per kind. The shader does the hand-over itself, dissolving one level into the next.
 */
import * as THREE from 'three';
import { SEA_LEVEL, Water, biomeAt, climateOffset, hash2, spellTemp, thermalSpells, seasonalOffset, valueNoise, worldDate, type World } from '@genesis/engine';
import { FarShape, Kind, farShapes, model, plantSheet, tuftShapes } from './flora-models.ts';

export type FloraQuality = 'low' | 'medium' | 'high';

interface Budget {
  /** Trees drawn as silhouettes across the whole map, and how finely that map is split for culling. */
  far: number;
  farTiles: number;
  /** Distances from the camera, in cells, at which detail drops. */
  near: number;
  mid: number;
  /** Share of plants and stones drawn near the camera. */
  density: number;
  /** Ground cover: how far it reaches and how many tufts per cell. */
  turf: number;
  tufts: number;
  sheet: number;
  /** Milliseconds per frame that may go on preparing new ground. */
  work: number;
}

const BUDGET: Record<FloraQuality, Budget> = {
  low: { far: 2300, farTiles: 2, near: 18, mid: 90, density: 0.6, turf: 34, tufts: 1, sheet: 128, work: 3 },
  medium: { far: 9000, farTiles: 3, near: 52, mid: 170, density: 1, turf: 85, tufts: 2, sheet: 256, work: 4 },
  high: { far: 30000, farTiles: 4, near: 78, mid: 235, density: 1, turf: 125, tufts: 3, sheet: 256, work: 6 },
};

const c = (hex: number) => new THREE.Color(hex);
const TINT = {
  oak: c(0x6f9a3f),
  beech: c(0x5f9440),
  birch: c(0x93b04c),
  spruce: c(0x55805e),
  fir: c(0x638f56),
  giant: c(0x5f9648),
  jungle: c(0x4d8a40),
  palm: c(0x7fae4a),
  acacia: c(0x94a851),
  mangrove: c(0x5b8a4a),
  withered: c(0x9c8450),
  bare: c(0x7d6a58),
  snag: c(0x9a9084),
  char: c(0x2a2523),
  blossom: c(0xf3b9cf),
  shrub: c(0x6d9145),
  thorn: c(0xb5ad70),
  reed: c(0xa3a55a),
  heather: c(0xa06a94),
  heath: c(0x7d7a4c),
  cactus: c(0x5f8f5a),
  succulent: c(0x8fae8a),
  cushion: c(0x6f9a4a),
  fern: c(0x5c9a3c),
  kelp: c(0x8a8a35),
  seagrass: c(0x5fa052),
  rock: c(0x9a948c),
  sandstone: c(0xc98a5c),
  basalt: c(0x4a484c),
  ice: c(0xbfe0f0),
  scrub: c(0x9c9a62),
  grass: c(0x7da44a),
  lush: c(0x4f8a3a),
  savanna: c(0xc2b25a),
  alpine: c(0x93b35a),
  straw: c(0xcdb672),
  jungleFloor: c(0x3d7a38),
  taigaFloor: c(0x55744a),
  autumnGrass: c(0xb5762c),
};
const AUTUMN = [0x9fa550, 0xd0b84c, 0xdcaa40, 0xd48c3a, 0xc26c34, 0xa64a34].map(c);
const CORAL = [0xf0857a, 0xf2b46a, 0xc77fd0, 0x8fd0b8, 0xe86fa0, 0xe8d58a].map(c);

/** Cells per side of a chunk of trees, and of a patch of ground cover, in blocks and cells. */
const CHUNK_BLOCKS = 10;
const PATCH = 10;
const STORMS = 3;

const SOLID = new Set<Kind>([Kind.Cactus, Kind.Succulent, Kind.BoulderA, Kind.BoulderB, Kind.Scree, Kind.Basalt, Kind.Stack, Kind.Ice, Kind.Drift, Kind.Shells, Kind.Brain, Kind.Stag]);
/** How far small things stay visible, as a share of the middle distance. */
const REACH: Partial<Record<Kind, number>> = { [Kind.Fern]: 0.55, [Kind.Shells]: 0.35, [Kind.Cushion]: 0.6, [Kind.Heather]: 0.7, [Kind.Reed]: 0.8, [Kind.Scree]: 0.75, [Kind.Succulent]: 0.6 };

/** One plant or stone, filled in by the placement rules. */
interface Spot {
  kind: Kind;
  x: number;
  y: number;
  sx: number;
  sy: number;
  rot: number;
  /** How far it leans with the ground, 0..1, and how deep it is set in. */
  tilt: number;
  sink: number;
  color: THREE.Color;
  snow: number;
  rank: number;
}

/** Instance data for one chunk, by kind. */
interface Bundle {
  kinds: { kind: number; n: number; m: Float32Array; c: Float32Array; f: Float32Array }[];
  x: number;
  y: number;
  z: number;
  r: number;
}

interface Uniforms {
  uTime: { value: number };
  uWind: { value: number };
  uStorm: { value: THREE.Vector4[] };
  /** The creature to keep in view (xyz) and how wide a gap to clear (0 = none). */
  uReveal: { value: THREE.Vector4 };
}

/** An instanced mesh refilled as the camera moves. */
class Batch {
  mesh!: THREE.InstancedMesh;
  private fx!: THREE.InstancedBufferAttribute;
  private cap = 0;
  n = 0;

  constructor(private scene: THREE.Scene, private shape: THREE.BufferGeometry, private mat: THREE.Material) {
    this.grow(64);
  }

  private grow(cap: number): void {
    const old = this.mesh as THREE.InstancedMesh | undefined;
    const g = new THREE.BufferGeometry();
    for (const k of Object.keys(this.shape.attributes)) g.setAttribute(k, this.shape.attributes[k]);
    const fx = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    g.setAttribute('iFx', fx);
    const mesh = new THREE.InstancedMesh(g, this.mat, cap);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    for (const a of [mesh.instanceMatrix, mesh.instanceColor, fx]) a.setUsage(THREE.DynamicDrawUsage);
    if (old) {
      (mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
      (mesh.instanceColor.array as Float32Array).set(old.instanceColor!.array as Float32Array);
      (fx.array as Float32Array).set(this.fx.array as Float32Array);
      this.scene.remove(old);
      old.geometry.dispose();
      old.dispose();
    }
    mesh.frustumCulled = false; // chunks are culled before they get here
    mesh.receiveShadow = true;
    this.mesh = mesh;
    this.fx = fx;
    this.cap = cap;
    this.scene.add(mesh);
  }

  /** Append the first `take` instances of a part (all of them by default). */
  add(b: Bundle['kinds'][number], take = b.n): void {
    if (!take) return;
    if (this.n + take > this.cap) this.grow(Math.max(this.cap * 2, this.n + take));
    (this.mesh.instanceMatrix.array as Float32Array).set(take < b.n ? b.m.subarray(0, take * 16) : b.m, this.n * 16);
    (this.mesh.instanceColor!.array as Float32Array).set(take < b.n ? b.c.subarray(0, take * 3) : b.c, this.n * 3);
    (this.fx.array as Float32Array).set(take < b.n ? b.f.subarray(0, take * 3) : b.f, this.n * 3);
    this.n += take;
  }

  /** Append one instance of a part. */
  one(b: Bundle['kinds'][number], k: number): void {
    if (this.n + 1 > this.cap) this.grow(this.cap * 2);
    const m = this.mesh.instanceMatrix.array as Float32Array;
    const c = this.mesh.instanceColor!.array as Float32Array;
    const f = this.fx.array as Float32Array;
    for (let q = 0, o = this.n * 16, i = k * 16; q < 16; q++) m[o + q] = b.m[i + q];
    for (let q = 0, o = this.n * 3, i = k * 3; q < 3; q++) {
      c[o + q] = b.c[i + q];
      f[o + q] = b.f[i + q];
    }
    this.n++;
  }

  commit(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    for (const [a, w] of [[this.mesh.instanceMatrix, 16], [this.mesh.instanceColor!, 3], [this.fx, 3]] as [THREE.InstancedBufferAttribute, number][]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * w);
      a.needsUpdate = true;
    }
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}

/**
 * Chunks of a square grid around the camera, made as they come within reach and forgotten when
 * long unused. `ready` is the distance out to which nothing is missing.
 */
class Field {
  private cache = new Map<number, Bundle>();
  /** Chunks in view and reach, nearest first. */
  visible: { b: Bundle; d: number }[] = [];
  ready = 0;
  made = 0;

  constructor(readonly cell: number, private size: number, private keep: number, private make: (cx: number, cy: number) => Bundle) {}

  /** Returns true if new chunks were made. */
  gather(cam: THREE.Vector3, frustum: THREE.Frustum, reach: number, ms: number, sphere: THREE.Sphere): boolean {
    const half = this.size / 2;
    const n = Math.ceil(this.size / this.cell);
    const cx = (cam.x + half) / this.cell;
    const cy = (cam.z + half) / this.cell;
    const R = reach / this.cell + 1;
    const want: { k: number; gx: number; gy: number; d: number }[] = [];
    for (let gy = Math.max(0, Math.floor(cy - R)); gy <= Math.min(n - 1, Math.floor(cy + R)); gy++) {
      for (let gx = Math.max(0, Math.floor(cx - R)); gx <= Math.min(n - 1, Math.floor(cx + R)); gx++) {
        const d = Math.hypot(gx + 0.5 - cx, gy + 0.5 - cy) * this.cell - this.cell * 0.71;
        if (Math.hypot(Math.max(0, d), Math.max(0, cam.y - 260)) < reach) want.push({ k: gy * n + gx, gx, gy, d });
      }
    }
    want.sort((a, b) => a.d - b.d);
    this.visible.length = 0;
    const t0 = performance.now();
    let fresh = false;
    let ready = reach;
    for (const w of want) {
      let b = this.cache.get(w.k);
      if (!b) {
        // Always make at least one, so slow devices still get there.
        if (fresh && performance.now() - t0 > ms) {
          ready = Math.min(ready, Math.max(0, w.d));
          continue;
        }
        b = this.make(w.gx, w.gy);
        fresh = true;
        this.made++;
      } else this.cache.delete(w.k);
      this.cache.set(w.k, b); // re-inserted: the oldest entries stay at the front
      const dist = Math.hypot(b.x - cam.x, b.y - cam.y, b.z - cam.z);
      if (dist - b.r > reach) continue;
      sphere.center.set(b.x, b.y, b.z);
      sphere.radius = b.r + 10;
      if (frustum.intersectsSphere(sphere)) this.visible.push({ b, d: dist });
    }
    for (const k of this.cache.keys()) {
      if (this.cache.size <= Math.max(this.keep, want.length)) break;
      this.cache.delete(k);
    }
    this.ready = ready;
    return fresh;
  }
}

export class FloraLayer {
  private q: Budget;
  private uniforms: Uniforms = { uTime: { value: 0 }, uWind: { value: 0.5 }, uStorm: { value: Array.from({ length: STORMS }, () => new THREE.Vector4(0, 0, 1, 0)) }, uReveal: { value: new THREE.Vector4() } };
  /** Hand-over distances: start and end of fading in, then of fading out. */
  private ranges = {
    near: { value: new THREE.Vector4() },
    mid: { value: new THREE.Vector4() },
    whole: { value: new THREE.Vector4() },
    far: { value: new THREE.Vector4() },
    turf: { value: new THREE.Vector4() },
  };
  private mats: THREE.Material[] = [];
  private leafNear: THREE.Material;
  private leafMid: THREE.Material;
  private solidNear: THREE.Material;
  private solidMid: THREE.Material;
  private leafWhole = new Map<number, THREE.Material>();
  private solidWhole = new Map<number, THREE.Material>();
  private farMat: THREE.Material;
  private turfMat: THREE.Material;
  private farMeshes: THREE.InstancedMesh[] = [];
  private nearBatch = new Map<number, Batch>();
  private midBatch = new Map<number, Batch>();
  private turfBatch = new Map<number, Batch>();
  private plants?: Field;
  private turf?: Field;
  private world?: World;
  private ground: (cell: number) => number = () => 0;
  private step = 1;
  private block = 3;
  private unit = 1;
  private seasonT = 0;
  private spells: ReturnType<typeof thermalSpells> = [];
  private autumn = 0;
  private spring = 0;
  private winter = 0;
  private lastPos = new THREE.Vector3(1e9, 0, 0);
  private lastDir = new THREE.Vector3();
  private shown = 0;
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private dir = new THREE.Vector3();
  private buildMs = 0;
  private info = { trees: 0, farDrawn: 0 };

  constructor(private scene: THREE.Scene, quality: FloraQuality) {
    this.q = BUDGET[quality];
    const smooth = quality !== 'low';
    this.leafNear = this.material(true, this.ranges.near, smooth);
    this.leafMid = this.material(true, this.ranges.mid, smooth);
    this.solidNear = this.material(false, this.ranges.near, smooth);
    this.solidMid = this.material(false, this.ranges.mid, smooth);
    this.farMat = this.material(true, this.ranges.far, smooth);
    this.turfMat = this.material(true, this.ranges.turf, smooth, true);
  }

  // ------------------------------------------------------------- material ---
  private material(leafy: boolean, range: { value: THREE.Vector4 }, smooth: boolean, turf = false): THREE.Material {
    const mat = new THREE.MeshLambertMaterial({ map: plantSheet(this.q.sheet), vertexColors: true, side: leafy ? THREE.DoubleSide : THREE.FrontSide });
    if (leafy) {
      mat.alphaTest = 0.42;
      mat.alphaToCoverage = smooth;
    }
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = this.uniforms.uTime;
      sh.uniforms.uWind = this.uniforms.uWind;
      sh.uniforms.uStorm = this.uniforms.uStorm;
      sh.uniforms.uRange = range;
      sh.uniforms.uReveal = this.uniforms.uReveal;
      sh.vertexShader = sh.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec2 aFx;
attribute vec3 iFx;
uniform float uTime;
uniform float uWind;
uniform vec4 uStorm[${STORMS}];
uniform vec4 uRange;
uniform vec4 uReveal;
varying vec2 vFade;
varying float vSnow;`,
        )
        .replace(
          '#include <color_vertex>',
          `vec3 tint = instanceColor;
${
  turf
    ? `if (aFx.y > 0.4 && aFx.y < 0.6) {
  // Flower heads: one colour per tuft.
  float hue = iFx.z * 5.0;
  tint = hue < 1.0 ? vec3(1.0, 0.72, 0.12) : hue < 2.0 ? vec3(0.95, 0.94, 0.88) : hue < 3.0 ? vec3(0.52, 0.3, 0.85) : hue < 4.0 ? vec3(0.95, 0.38, 0.52) : vec3(0.85, 0.14, 0.08);
  vColor = tint * color;
} else vColor = color * tint;`
    : 'vColor = color * mix(vec3(1.0), tint, aFx.y);'
}
// Snow lies on what faces up, and thins towards the sheltered foot of the crown.
vSnow = iFx.x * smoothstep(0.0, 0.7, normalize(mat3(instanceMatrix) * normal).y) * smoothstep(0.1, 0.75, color.g);`,
        )
        // Undersides are never lit from below by black: their shade is baked, so tip their normals up towards the sky.
        .replace(
          '#include <defaultnormal_vertex>',
          `#include <defaultnormal_vertex>
vec3 sky = (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz;
transformedNormal = normalize(transformedNormal);
transformedNormal += sky * (0.4 + max(0.0, -dot(transformedNormal, sky)));`,
        )
        .replace(
          '#include <project_vertex>',
          `vec3 root = instanceMatrix[3].xyz;
float dist = distance(cameraPosition, root);
vFade = vec2(smoothstep(uRange.x, uRange.y, dist), smoothstep(uRange.z, uRange.w, dist));
${
  turf
    ? `// Thin out and shrink with distance, tuft by tuft, so the edge of the cover is never a line.
float keep = 1.0 - smoothstep(uRange.z, uRange.w, dist + iFx.y * uRange.w * 0.75);
vFade.y = 0.0;
transformed *= keep;`
    : ''
}
vec4 mvPosition = instanceMatrix * vec4(transformed, 1.0);
if (aFx.x > 0.0) {
  // Gusts roll across the land; storms bring their own.
  float w = uWind * (0.35 + 0.75 * smoothstep(-0.6, 1.0, sin(uTime * 0.7 - root.x * 0.05 - root.z * 0.021) + 0.5 * sin(uTime * 0.43 + root.z * 0.06)));
  for (int k = 0; k < ${STORMS}; k++) w += uStorm[k].w * 2.2 * (1.0 - smoothstep(0.4, 1.25, distance(root.xz, uStorm[k].xy) / uStorm[k].z));
  float flutter = sin(uTime * (1.7 + w * 1.3) + root.x * 1.9 + root.z * 1.3 + position.x * 1.1 + position.y * 0.8 + position.z * 1.4);
  float reach = aFx.x * length(instanceMatrix[1].xyz) * w;
  mvPosition.xz += vec2(0.92, 0.38) * reach * (0.75 + 0.55 * flutter);
  mvPosition.y -= reach * 0.18 * (1.0 + flutter);
}
mvPosition = viewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;
// Fully handed over to another level of detail: draw nothing.
if (vFade.x <= 0.0 || vFade.y >= 1.0${turf ? ' || keep <= 0.02' : ''}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);${
  turf
    ? ''
    : `
else if (uReveal.w > 0.0) {
  // Leaves between the camera and the creature being watched thin out to a hint.
  vec3 ray = uReveal.xyz - cameraPosition;
  vec3 leaf = (instanceMatrix * vec4(transformed, 1.0)).xyz - cameraPosition;
  float along = dot(leaf, ray) / dot(ray, ray);
  float aside = length(leaf - ray * along);
  vFade.x *= mix(0.03, 1.0, max(smoothstep(0.7, 1.0, aside / uReveal.w), smoothstep(1.0, 1.12, along)));
}`
}`,
        );
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFade;\nvarying float vSnow;')
        .replace(
          '#include <clipping_planes_fragment>',
          `#include <clipping_planes_fragment>
if (vFade.x < 1.0 || vFade.y > 0.0) {
  // Interleaved gradient noise: the outgoing and incoming levels take opposite pixels.
  float grain = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
  if (grain >= vFade.x || grain < vFade.y) discard;
}`,
        )
        .replace('#include <color_fragment>', '#include <color_fragment>\n' +
            '// Snow catches on the raised, light parts of the texture first.\nif (vSnow > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.95), smoothstep(1.05 - vSnow * 0.5, 1.3 - vSnow * 0.5, sampledDiffuseColor.g + 0.28) * 0.92);')
        // Leaves let some sun through, so the far side of a crown is never black.
        .replace('#include <lights_lambert_pars_fragment>', leafy ? THREE.ShaderChunk.lights_lambert_pars_fragment.replace('saturate( dot( geometryNormal, directLight.direction ) )', 'saturate( ( dot( geometryNormal, directLight.direction ) + 0.45 ) / 1.45 )') : '#include <lights_lambert_pars_fragment>')
        .replace(
          '#include <normal_fragment_begin>',
          // Leaf cards are lit as part of their crown, whichever side faces the camera.
          leafy ? 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;' : '#include <normal_fragment_begin>',
        );
    };
    mat.customProgramCacheKey = () => `flora-${leafy}-${turf}`;
    this.mats.push(mat);
    return mat;
  }

  /** Material for a kind with a single level of detail, visible out to `reach` of the middle distance. */
  private wholeMat(kind: Kind): THREE.Material {
    const solid = SOLID.has(kind);
    const reach = REACH[kind] ?? 1;
    const map = solid ? this.solidWhole : this.leafWhole;
    let m = map.get(reach);
    if (!m) {
      const range = { value: new THREE.Vector4(8 * this.unit, 10 * this.unit, this.q.mid * this.unit * reach * 0.8, this.q.mid * this.unit * reach) };
      map.set(reach, (m = this.material(!solid, range, this.q.sheet > 128)));
    }
    return m;
  }

  // ------------------------------------------------------------ placement ---
  /** Height of the drawn ground at a point: the same triangles the terrain mesh has. */
  private surface(x: number, y: number): number {
    const s = this.step;
    const size = this.world!.size;
    const last = Math.floor((size - 1) / s) * s;
    const x0 = Math.max(0, Math.min(last - s, Math.floor(x / s) * s));
    const y0 = Math.max(0, Math.min(last - s, Math.floor(y / s) * s));
    const fx = Math.max(0, Math.min(1, (x - x0) / s));
    const fy = Math.max(0, Math.min(1, (y - y0) / s));
    const b = this.ground(y0 * size + x0 + s);
    const d = this.ground((y0 + s) * size + x0);
    if (fx + fy < 1) {
      const a = this.ground(y0 * size + x0);
      return a + fx * (b - a) + fy * (d - a);
    }
    const e = this.ground((y0 + s) * size + x0 + s);
    return e + (1 - fx) * (d - e) + (1 - fy) * (b - e);
  }

  private cellAt(x: number, y: number): number {
    const size = this.world!.size;
    return Math.min(size - 1, Math.max(0, Math.round(y))) * size + Math.min(size - 1, Math.max(0, Math.round(x)));
  }

  /** Put the candidate of a block somewhere inside it. Returns its cell. */
  private jitter(o: Spot, bx: number, by: number, salt: number): number {
    const seed = this.world!.seed ^ salt;
    o.x = (bx + 0.12 + hash2(seed, bx, by) * 0.76) * this.block;
    o.y = (by + 0.12 + hash2(seed ^ 0x3d1, bx, by) * 0.76) * this.block;
    o.rot = hash2(seed ^ 0x7e5, bx, by) * Math.PI * 2;
    o.rank = hash2(seed ^ 0x1c9, bx, by);
    o.tilt = 0;
    o.sink = 0.05;
    o.snow = 0;
    return this.cellAt(o.x, o.y);
  }

  private snowAt(i: number): number {
    const { size, stat } = this.world!;
    const now = stat.baseTemp[i] + this.seasonT + (this.spells.length ? spellTemp(this.spells, i % size, Math.floor(i / size)) : 0);
    return now < 0.5 ? Math.min(1, (0.5 - now) / 5) : 0;
  }

  /** The tree of a block, if one stands there. */
  private tree(bx: number, by: number, o: Spot): boolean {
    const w = this.world!;
    const s = w.stat;
    const i = this.jitter(o, bx, by, 0x51ed);
    if (s.water[i] !== Water.Land) return false;
    const v = w.vegetation[i];
    const roll = hash2(w.seed ^ 0xa17, bx, by);
    const t = s.baseTemp[i];
    const m = w.moisture[i];
    const h = s.height[i];
    const r = hash2(w.seed ^ 0x6b3, bx, by);
    const size = this.unit * (0.78 + 0.4 * r) * (0.82 + Math.min(1, v / 210) * 0.3);
    o.sx = o.sy = size;
    o.snow = this.snowAt(i);

    if (v < 60) {
      // Where a forest could stand but does not: burnt or parched snags.
      if (w.burnFlag[i] || (s.rainBase[i] > 0.3 && t > 6 && s.slope[i] < 0.55 && s.volcanic[i] < 150 && h > SEA_LEVEL + 0.006 && this.besideForest(o.x, o.y))) {
        const burning = w.burnFlag[i] === 1;
        if (roll > (burning ? 0.7 : 0.05)) return false;
        o.kind = Kind.Snag;
        o.color.copy(burning || this.nearFire(i) ? TINT.char : TINT.snag).multiplyScalar(0.8 + r * 0.4);
        return true;
      }
      // Coconut palms hold on along warm beaches.
      if (t > 21 && h < SEA_LEVEL + 0.012 && v > 8 && roll < 0.1) {
        o.kind = Kind.Palm;
        o.color.copy(TINT.palm).multiplyScalar(0.85 + r * 0.3);
        return true;
      }
      return false;
    }
    const steep = s.slope[i] > 0.6 ? Math.max(0, 1 - (s.slope[i] - 0.6) * 2.4) : 1;
    const stand = valueNoise(w.seed ^ 0x57a, bx / 9, by / 9);
    const b = biomeAt(w, i);
    if (w.burnFlag[i]) {
      if (roll > 0.8) return false;
      o.kind = Kind.Snag;
      o.color.copy(TINT.char);
      return true;
    }
    if (b === 15) {
      if (roll > 0.35 + v / 300) return false;
      o.kind = r < 0.12 ? Kind.Palm : Kind.Mangrove;
      o.color.copy(o.kind === Kind.Palm ? TINT.palm : TINT.mangrove).multiplyScalar(0.8 + r * 0.4);
      return true;
    }
    // Open country carries scattered trees, more where growth is thicker; forest closes over from 120.
    const p = b === 14 ? 0.05 + (v - 60) * 0.0022 : v < 120 ? (b === 10 || b === 20 ? 0.03 : 0.02) + Math.max(0, v - 75) * 0.0045 * stand * 2 : 0.6 + Math.min(1, (v - 120) / 70) * 0.36;
    if (roll > p * steep) return false;
    // Trees that lost their neighbours to drought stand dead among the living.
    if (m < 28 && v < 150 && r < 0.12) {
      o.kind = Kind.Snag;
      o.color.copy(TINT.snag).multiplyScalar(0.8 + r);
      return true;
    }
    const k = hash2(w.seed ^ 0x4d9, bx, by);
    const vary = 0.8 + 0.4 * hash2(w.seed ^ 0x2f5, bx, by);
    if (t > 21 && h < SEA_LEVEL + 0.02) {
      o.kind = Kind.Palm;
      o.color.copy(TINT.palm);
    } else if (t > 19 && m > 140 && v >= 120) {
      o.kind = k < 0.13 ? Kind.Giant : k < 0.2 ? Kind.Palm : Kind.Jungle;
      o.color.copy(o.kind === Kind.Giant ? TINT.giant : o.kind === Kind.Palm ? TINT.palm : TINT.jungle);
      if (o.kind === Kind.Jungle && stand > 0.6) o.color.lerp(TINT.palm, 0.35);
    } else if (t > 19) {
      // Dry warm country: acacias in the open, mixed woodland where it is denser.
      o.kind = v < 135 || k < 0.35 ? Kind.Acacia : m > 95 ? Kind.Jungle : Kind.Oak;
      o.color.copy(o.kind === Kind.Acacia ? TINT.acacia : o.kind === Kind.Oak ? TINT.oak : TINT.jungle);
    } else if (t < 5 || (t < 11 && k < ((11 - t) / 6) * (0.35 + stand))) {
      o.kind = stand + k * 0.4 > 0.72 ? Kind.Fir : Kind.Spruce;
      o.color.copy(o.kind === Kind.Fir ? TINT.fir : TINT.spruce);
      // Trees shrink and bend towards the tree line.
      if (h > 0.68) o.sx = o.sy = size * Math.max(0.5, 1 - (h - 0.68) * 3.2);
    } else {
      o.kind = stand > 0.62 && k < 0.75 ? Kind.Birch : k < 0.55 ? Kind.Oak : k < 0.9 ? Kind.Beech : Kind.Birch;
      o.color.copy(o.kind === Kind.Birch ? TINT.birch : o.kind === Kind.Oak ? TINT.oak : TINT.beech);
      // Leaves turn tree by tree, stands together, and the coldest slopes lose them first.
      const cold = 1.5 - (t + this.seasonT);
      if (this.winter > 0 && hash2(w.seed ^ 0x8d1, bx, by) < this.winter * (0.72 + cold * 0.12)) {
        o.kind = Kind.Bare;
        o.color.copy(TINT.bare).multiplyScalar(0.8 + r * 0.5);
        o.sx = o.sy = size * 1.1;
        return true;
      }
      const turn = this.autumn * (t < 5 || t > 19 ? 0 : 1) * Math.min(1, 0.45 + 1.1 * hash2(w.seed ^ 0x1e3, bx, by));
      if (turn > 0) {
        const pick = Math.max(0, Math.min(5, Math.floor(stand * 4.6 + k * 2.6 - 0.9)));
        o.color.lerp(AUTUMN[pick], turn * 0.9);
      }
      // What hangs on through the winter is dull and dry.
      if (this.winter > 0) o.color.lerp(TINT.withered, 0.65 * this.winter);
      if (this.spring > 0 && k > 0.62 && k < 0.62 + 0.3 * stand) o.color.lerp(TINT.blossom, 0.85 * this.spring);
    }
    if (o.kind === Kind.Birch) o.sx *= 0.95;
    o.sy *= 0.88 + 0.26 * hash2(w.seed ^ 0x31b, bx, by);
    o.color.multiplyScalar(vary);
    return true;
  }

  /** Bare ground next to standing forest was forest itself; land newly risen from the sea never was. */
  private besideForest(x: number, y: number): boolean {
    const v = this.world!.vegetation;
    const d = 6 * this.unit;
    return v[this.cellAt(x + d, y)] >= 110 || v[this.cellAt(x - d, y)] >= 110 || v[this.cellAt(x, y + d)] >= 110 || v[this.cellAt(x, y - d)] >= 110;
  }

  private nearFire(i: number): boolean {
    const w = this.world!;
    const x = i % w.size;
    const y = (i - x) / w.size;
    for (const f of w.fires) if (Math.hypot(f.ox - x, f.oy - y) < 60) return true;
    return false;
  }

  /** Undergrowth and sea plants. */
  private small(bx: number, by: number, o: Spot, layer: number): boolean {
    const w = this.world!;
    const s = w.stat;
    const salt = 0x9e10 + layer * 77;
    const i = this.jitter(o, bx, by, salt);
    const roll = hash2(w.seed ^ salt ^ 0x5a5, bx, by);
    const r = hash2(w.seed ^ salt ^ 0x1b1, bx, by);
    const v = w.vegetation[i];
    const t = s.baseTemp[i];
    const u = this.unit;
    o.sx = o.sy = u * (0.75 + r * 0.55);
    o.tilt = 0.6;
    const vary = 0.8 + r * 0.4;
    if (s.water[i] === Water.Ocean) return this.seabed(i, bx, by, o, roll, r, layer);
    if (s.water[i] !== Water.Land) return false;
    const m = w.moisture[i];
    o.snow = this.snowAt(i);
    const b = biomeAt(w, i);
    const set = (kind: Kind, col: THREE.Color, p: number): boolean => {
      if (roll >= p) return false;
      o.kind = kind;
      o.color.copy(col).multiplyScalar(vary);
      return true;
    };
    if (b === 3) {
      if (layer) return set(Kind.Shells, TINT.rock, 0.05);
      o.tilt = 1;
      return set(Kind.Drift, TINT.rock, 0.014);
    }
    // Reeds crowd fresh water and wet ground.
    if (v > 25 && s.slope[i] < 0.3 && (s.waterDist[i] <= 2 || (b === 10 && m > 170)) && t > -1) {
      o.sy *= 0.8 + v / 300;
      return set(Kind.Reed, this.autumn > 0.3 || this.winter > 0.3 ? TINT.straw : TINT.reed, s.waterDist[i] <= 2 ? 0.75 : 0.4);
    }
    if (b === 20) {
      if (r < 0.1) return set(Kind.Thorn, TINT.thorn, 0.4);
      // Heather flowers in late summer and autumn.
      const bloom = Math.max(this.autumn, 0.25);
      if (!set(Kind.Heather, TINT.heath, 0.8)) return false;
      o.color.lerp(TINT.heather, bloom * (0.5 + 0.5 * valueNoise(w.seed ^ 0x77e, bx / 4, by / 4)));
      return true;
    }
    if (b === 18 || b === 11) o.sx = o.sy = u * (0.4 + r * 0.55);
    if (b === 18 || b === 11) return set(Kind.Cushion, TINT.cushion, (b === 18 ? 0.4 : 0.05 + v / 400) * (o.snow > 0.7 ? 0.25 : 1));
    if (b === 4 || b === 19) {
      if (t < 12 || v < 1) return false;
      return r < 0.45 ? set(Kind.Cactus, TINT.cactus, 0.05 + v * 0.01) : set(Kind.Succulent, TINT.succulent, 0.07 + v * 0.012);
    }
    if (b === 5 || b === 14) return set(Kind.Thorn, TINT.thorn, v < 3 ? 0.01 : 0.05 + v * 0.0022);
    if (v >= 120) {
      if (m > 85 && t > 6) return set(Kind.Fern, TINT.fern, t > 19 ? 0.6 : 0.34);
      if (!set(Kind.Shrub, TINT.shrub, 0.12)) return false;
      if (this.autumn > 0 && t < 19) o.color.lerp(AUTUMN[Math.floor(r * 5)], this.autumn * 0.6);
      return true;
    }
    if (v >= 45) {
      if (!set(Kind.Shrub, TINT.shrub, 0.03 + (v - 45) * 0.0018)) return false;
      if (this.autumn > 0 && t < 19) o.color.lerp(AUTUMN[Math.floor(r * 5)], this.autumn * 0.6);
      return true;
    }
    return false;
  }

  /** Kelp forest over deeper shallows, sea grass inshore, coral heads on the reefs. */
  private seabed(i: number, bx: number, by: number, o: Spot, roll: number, r: number, layer: number): boolean {
    const w = this.world!;
    const s = w.stat;
    const under = SEA_LEVEL - s.height[i];
    if (under < 0.004 || under > 0.09) return false;
    const deep = -this.surface(o.x, o.y); // in scene units
    if (deep < 0.35) return false;
    const v = w.vegetation[i];
    const vary = 0.8 + r * 0.4;
    if (biomeAt(w, i) === 17 && (layer === 1 || v < 40)) {
      if (roll > 0.5) return false;
      o.kind = r < 0.35 ? Kind.Brain : r < 0.68 ? Kind.Stag : Kind.Fan;
      const k = Math.min(1.1, deep / 1.7) * (0.7 + 0.5 * hash2(w.seed ^ 0xcc1, bx, by)) * this.unit;
      o.sx = Math.max(0.5 * this.unit, k);
      o.sy = k;
      o.color.copy(CORAL[Math.floor(valueNoise(w.seed ^ 0xcc2, bx / 2, by / 2) * 2.5 + r * 3.5)]).multiplyScalar(vary);
      return true;
    }
    if (v < 6 || roll > 0.15 + v / 200) return false;
    if (deep > 2.4 * this.unit && s.baseTemp[i] < 24) {
      o.kind = Kind.Kelp;
      // Well-grown kelp reaches the surface and spreads along it; the rest stops short.
      const full = v * (0.6 + 0.4 * r) > 60;
      o.sy = full ? deep + 0.12 : Math.min(deep * 0.92, 9 * this.unit) * (0.5 + 0.45 * r);
      if (full) o.sink = 0;
      o.sx = this.unit * (1 + r * 0.5);
      o.tilt = 0;
      o.color.copy(TINT.kelp).multiplyScalar(vary);
    } else {
      o.kind = Kind.SeaGrass;
      o.sx = this.unit * (1.1 + r * 0.7);
      o.sy = Math.min(deep * 0.8, o.sx * (0.7 + v / 200));
      o.color.copy(TINT.seagrass).multiplyScalar(vary);
    }
    return true;
  }

  /** Rock of a block: boulders, scree, basalt, sea stacks, ice. */
  private rock(bx: number, by: number, o: Spot): boolean {
    const w = this.world!;
    const s = w.stat;
    const i = this.jitter(o, bx, by, 0x70c1);
    const roll = hash2(w.seed ^ 0x70c, bx, by);
    const r = hash2(w.seed ^ 0x3311, bx, by);
    const u = this.unit;
    o.tilt = 0.5;
    o.sink = 0.2;
    if (s.water[i] === Water.Ocean) {
      // Stacks stand just off steep coasts, where the sea has cut the cliff back.
      const under = SEA_LEVEL - s.height[i];
      if (roll > 0.03 || under < 0.006 || under > 0.05 || !this.cliffNear(o.x, o.y)) return false;
      o.kind = Kind.Stack;
      o.tilt = 0;
      o.sink = 0;
      o.sx = u * (0.55 + r * 0.75);
      o.sy = u * (0.45 + r * 0.6 + hash2(w.seed ^ 0x91, bx, by) * 0.4);
      this.stone(i, o, r);
      o.snow = this.snowAt(i);
      return true;
    }
    if (s.water[i] !== Water.Land || w.burnFlag[i]) return false;
    const slope = s.slope[i];
    const vol = s.volcanic[i];
    const t = s.baseTemp[i];
    o.snow = this.snowAt(i) * 0.9;
    this.stone(i, o, r);
    if (vol > 160 && roll < 0.085 && slope < 0.85) {
      o.kind = Kind.Basalt;
      o.tilt = 0.15;
      o.sx = o.sy = u * (0.6 + r * 0.75);
      o.sink = 0.3;
      return true;
    }
    if (t + this.seasonT < -5 && roll < 0.035) {
      o.kind = Kind.Ice;
      o.color.copy(TINT.ice);
      o.snow = 0.25;
      o.sx = o.sy = u * (0.7 + r * 1.1);
      return true;
    }
    const cover = 1 - Math.min(0.85, w.vegetation[i] / 200);
    if (slope > 0.5 && roll < 0.2 * cover) {
      o.kind = Kind.Scree;
      o.tilt = 1;
      o.sink = 0.05;
      o.sx = o.sy = u * (0.8 + r * 0.7);
      return true;
    }
    const p = (slope > 0.42 ? 0.16 : vol > 150 ? 0.08 : s.rainBase[i] < 0.2 ? 0.035 + slope * 0.2 : 0.016) * cover;
    if (roll < 0.2 * cover || roll > 0.2 * cover + p) return false;
    o.kind = hash2(w.seed ^ 0x99aa, bx, by) < 0.6 ? Kind.BoulderA : Kind.BoulderB;
    // Mostly small, now and then a big one.
    o.sx = u * (0.4 + 1.5 * r * r * r + 0.35 * r);
    o.sy = o.sx * (0.8 + 0.5 * hash2(w.seed ^ 0x12, bx, by));
    return true;
  }

  private stone(i: number, o: Spot, r: number): void {
    const s = this.world!.stat;
    o.color.copy(s.volcanic[i] > 150 ? TINT.basalt : s.rainBase[i] < 0.2 && s.baseTemp[i] > 12 ? TINT.sandstone : TINT.rock).multiplyScalar(0.75 + r * 0.4);
  }

  private cliffNear(x: number, y: number): boolean {
    const w = this.world!;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const i = this.cellAt(x + Math.cos(a) * 6 * this.unit, y + Math.sin(a) * 6 * this.unit);
      if (w.stat.water[i] === Water.Land && w.stat.height[i] > SEA_LEVEL + 0.03) return true;
    }
    return false;
  }

  private tuftRank(x: number, y: number, k: number): number {
    return hash2(this.world!.seed ^ (0x6a55 + k * 131) ^ 0x444, x, y);
  }

  /** Ground cover at one spot of a cell: turf, tall dry grass or flowers, as long as the plants there are. */
  private tuft(x: number, y: number, k: number, o: Spot): number {
    const w = this.world!;
    const s = w.stat;
    const i = y * w.size + x;
    if (s.water[i] !== Water.Land || w.burnFlag[i]) return -1;
    const v = w.vegetation[i];
    if (v < 6) return -1;
    const seed = w.seed ^ (0x6a55 + k * 131);
    const roll = hash2(seed, x, y);
    const t = s.baseTemp[i];
    const now = t + this.seasonT;
    // Grazed-down ground keeps a few short tufts; snow buries most of the rest.
    const p = Math.min(1, 0.06 + v / 95) * (now < 0 ? Math.max(0.08, 1 + now / 4) : 1) * (s.slope[i] > 0.7 ? 0.4 : 1);
    if (roll > p) return -1;
    const m = w.moisture[i];
    const r = hash2(seed ^ 0x333, x, y);
    o.x = x + hash2(seed ^ 0x111, x, y) - 0.5;
    o.y = y + hash2(seed ^ 0x222, x, y) - 0.5;
    o.rot = r * 6.283;
    o.rank = this.tuftRank(x, y, k);
    const grown = Math.min(1, v / 110);
    o.sx = this.unit * (0.7 + r * 0.45) * (0.7 + grown * 0.4);
    o.sy = this.unit * (0.3 + grown * 0.85) * (0.75 + r * 0.5);
    o.snow = this.snowAt(i) * 0.8;
    // The ground's own colour, so tufts read as part of it (see the viewer's paintTerrain).
    const b = biomeAt(w, i);
    const col = o.color.copy(v < 50 ? TINT.scrub : TINT.grass);
    if (v > 76) col.lerp(TINT.lush, Math.min(1, (v - 76) / 44));
    if (v > 120) col.lerp(t < 5 ? TINT.taigaFloor : t > 19 && m > 140 ? TINT.jungleFloor : TINT.lush, 0.6);
    if (b === 14) col.lerp(TINT.savanna, 0.55);
    else if (b === 18) col.lerp(TINT.alpine, 0.6);
    else if (b === 20) col.lerp(TINT.heath, 0.5);
    const dry = Math.max(0, Math.min(1, (75 - m) / 55)) * (v < 130 ? 1 : 0.4);
    col.lerp(TINT.straw, dry * 0.45);
    if (this.autumn > 0 && t > 4 && t < 20) col.lerp(TINT.autumnGrass, 0.5 * this.autumn);
    if (this.winter > 0 && t < 21) col.lerp(TINT.straw, 0.4 * this.winter);
    col.multiplyScalar(1.45 + 0.6 * hash2(seed ^ 0x555, x, y));
    if (dry > 0.45 && v > 40 && v < 130 && r < 0.6) return 1;
    const bloom = Math.max(0, this.spring + (1 - this.autumn - this.winter - this.spring) * 0.55 + this.autumn * 0.06);
    const meadow = valueNoise(w.seed ^ 0xf10, x / 7, y / 7);
    if (v > 45 && v < 150 && t < 24 && meadow > 0.5 && hash2(seed ^ 0x666, x, y) < bloom * (meadow - 0.35) * 0.9) return 2;
    return 0;
  }

  // -------------------------------------------------------------- chunks ---
  private m4 = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private turn = new THREE.Quaternion();
  private at = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private nrm = new THREE.Vector3();

  private matrix(o: Spot, out: Float32Array, k: number, sx = o.sx, sy = o.sy): number {
    const half = this.world!.size / 2;
    const y = this.surface(o.x, o.y);
    this.quat.setFromAxisAngle(this.up, o.rot);
    if (o.tilt > 0) {
      this.nrm.set(this.surface(o.x - 1, o.y) - this.surface(o.x + 1, o.y), 2, this.surface(o.x, o.y - 1) - this.surface(o.x, o.y + 1)).normalize();
      // Plants on a cliff still grow upwards: only gentle ground tips them right over.
      this.nrm.lerp(this.up, 1 - o.tilt * Math.min(1, this.nrm.y * this.nrm.y * 1.4)).normalize();
      this.quat.premultiply(this.turn.setFromUnitVectors(this.up, this.nrm));
    }
    this.at.set(o.x - half, y - o.sink * o.sx, o.y - half);
    this.scl.set(sx, sy, sx);
    this.m4.compose(this.at, this.quat, this.scl).toArray(out, k * 16);
    return y;
  }

  /** Collect spots into per-kind instance arrays, with a sphere around the lot. */
  private bundle(x0: number, y0: number, span: number, tall: number, fill: (emit: (kind: number, o: Spot) => void) => void): Bundle {
    const lists = new Map<number, { m: number[]; c: number[]; f: number[]; n: number }>();
    const tmp = new Float32Array(16);
    let lo = Infinity;
    let hi = -Infinity;
    fill((kind, o) => {
      let l = lists.get(kind);
      if (!l) lists.set(kind, (l = { m: [], c: [], f: [], n: 0 }));
      const y = this.matrix(o, tmp, 0);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
      for (let k = 0; k < 16; k++) l.m.push(tmp[k]);
      l.c.push(o.color.r, o.color.g, o.color.b);
      l.f.push(o.snow, o.rank, (o.rank * 7.31 + o.rot) % 1);
      l.n++;
    });
    if (lo > hi) lo = hi = 0;
    const half = this.world!.size / 2;
    return {
      kinds: [...lists].map(([kind, l]) => ({ kind, n: l.n, m: new Float32Array(l.m), c: new Float32Array(l.c), f: new Float32Array(l.f) })),
      x: x0 + span / 2 - half,
      y: (lo + hi) / 2 + tall / 2,
      z: y0 + span / 2 - half,
      r: Math.hypot(span * 0.71, (hi - lo + tall) / 2),
    };
  }

  private spot: Spot = { kind: Kind.Oak, x: 0, y: 0, sx: 1, sy: 1, rot: 0, tilt: 0, sink: 0, color: new THREE.Color(), snow: 0, rank: 0 };

  private makeChunk = (gx: number, gy: number): Bundle => {
    const o = this.spot;
    const span = CHUNK_BLOCKS * this.block;
    return this.bundle(gx * span, gy * span, span, 9 * this.unit, (emit) => {
      for (let by = gy * CHUNK_BLOCKS; by < (gy + 1) * CHUNK_BLOCKS; by++) {
        for (let bx = gx * CHUNK_BLOCKS; bx < (gx + 1) * CHUNK_BLOCKS; bx++) {
          if (bx * this.block >= this.world!.size || by * this.block >= this.world!.size) continue;
          const D = this.q.density;
          if (this.tree(bx, by, o) && o.rank <= D) emit(o.kind, o);
          if (this.small(bx, by, o, 0) && o.rank <= D) emit(o.kind, o);
          if (this.small(bx, by, o, 1) && o.rank <= D) emit(o.kind, o);
          if (this.rock(bx, by, o) && o.rank <= D) emit(o.kind, o);
        }
      }
    });
  };

  private makePatch = (gx: number, gy: number): Bundle => {
    const o = this.spot;
    const size = this.world!.size;
    return this.bundle(gx * PATCH, gy * PATCH, PATCH, this.unit, (emit) => {
      o.tilt = 0.75;
      o.sink = 0;
      const cells: { r: number; x: number; y: number; k: number }[] = [];
      for (let y = gy * PATCH; y < Math.min(size, (gy + 1) * PATCH); y++) {
        for (let x = gx * PATCH; x < Math.min(size, (gx + 1) * PATCH); x++) {
          for (let k = 0; k < this.q.tufts; k++) cells.push({ r: this.tuftRank(x, y, k), x, y, k });
        }
      }
      cells.sort((a, b) => a.r - b.r);
      for (const q of cells) {
        const kind = this.tuft(q.x, q.y, q.k, o);
        if (kind >= 0) emit(kind, o);
      }
    });
  };

  // --------------------------------------------------------------- build ---
  /**
   * Plant the island for a checkpoint. `ground` gives the drawn height of a cell and `step` the
   * spacing of the terrain mesh's vertices, so that everything meets the ground as it is drawn.
   */
  build(world: World, ground: (cell: number) => number, step: number): void {
    const t0 = performance.now();
    this.clear();
    this.world = world;
    this.ground = ground;
    this.step = step;
    // Plants keep their size when the map grows around the founding island.
    const base = world.geo?.base.size ?? world.size;
    this.block = Math.max(1, Math.round(base / 256));
    this.unit = this.block / 3;
    const d = worldDate(world.tick);
    const ph = d.yearPhase;
    const ease = (a: number, b: number) => THREE.MathUtils.smoothstep(ph, a, b);
    this.seasonT = seasonalOffset(ph) + climateOffset(world);
    this.spells = thermalSpells(world);
    this.autumn = ease(0.48, 0.58) * (1 - ease(0.78, 0.9));
    this.winter = Math.max(ease(0.66, 0.84), 1 - ease(0.02, 0.1));
    this.spring = ease(0.0, 0.06) * (1 - ease(0.2, 0.3));
    this.uniforms.uWind.value = 0.45 + 0.25 * this.winter;
    const half = world.size / 2;
    const storms = [...world.storms].sort((a, b) => b.power * b.r - a.power * a.r);
    this.uniforms.uStorm.value.forEach((u, k) => {
      const st = storms[k];
      if (st) u.set(st.x - half, st.y - half, Math.max(1, st.r), st.power);
      else u.set(0, 0, 1, 0);
    });
    this.buildFar(world);
    const span = CHUNK_BLOCKS * this.block;
    this.plants = new Field(span, world.size, 260, this.makeChunk);
    this.turf = new Field(PATCH, world.size, 420, this.makePatch);
    this.lastPos.set(1e9, 0, 0);
    this.shown = 0;
    this.buildMs = performance.now() - t0;
  }

  /** Every tree on the map as a silhouette, thinned to the budget; they also cast all the shadows. */
  private buildFar(world: World): void {
    const n = Math.ceil(world.size / this.block);
    const T = this.q.farTiles;
    const o = this.spot;
    const store: { kind: Kind; shape: number; m: Float32Array; col: number[]; f: number[]; tile: number; rank: number }[] = [];
    for (let by = 0; by < n; by++) {
      for (let bx = 0; bx < n; bx++) {
        for (let pass = 0; pass < 2; pass++) {
          if (!(pass ? this.landmark(bx, by, o) : this.tree(bx, by, o))) continue;
          const far = model(o.kind).far;
          if (!far) continue;
          const m = new Float32Array(16);
          this.matrix(o, m, 0, o.sx * far.w, o.sy * far.h);
          const tile = Math.min(T - 1, Math.floor((by * T) / n)) * T + Math.min(T - 1, Math.floor((bx * T) / n));
          store.push({ kind: o.kind, shape: far.shape, m, col: [o.color.r * far.tone, o.color.g * far.tone, o.color.b * far.tone], f: [o.snow, o.rank, 0], tile, rank: pass ? 0 : o.rank });
        }
      }
    }
    this.info.trees = store.length;
    const share = Math.min(1, this.q.far / Math.max(1, store.length));
    // Fewer trees stand in for all of them, so each covers a little more ground.
    const fat = Math.min(1.45, Math.pow(share, -0.35));
    const groups = new Map<number, typeof store>();
    for (const t of store) {
      if (t.rank > share) continue;
      const key = t.tile * 8 + t.shape;
      const g = groups.get(key);
      if (g) g.push(t);
      else groups.set(key, [t]);
    }
    const shapes = farShapes(this.q.farTiles > 2);
    this.info.farDrawn = 0;
    for (const [key, list] of groups) {
      const shape = shapes[key & 7];
      const g = new THREE.BufferGeometry();
      for (const k of Object.keys(shape.attributes)) g.setAttribute(k, shape.attributes[k]);
      const mesh = new THREE.InstancedMesh(g, this.farMat, list.length);
      const m = mesh.instanceMatrix.array as Float32Array;
      const col = new Float32Array(list.length * 3);
      const fx = new Float32Array(list.length * 3);
      const box = new THREE.Box3();
      list.forEach((t, k) => {
        if (t.shape !== FarShape.Crag) for (const e of [0, 1, 2, 8, 9, 10]) t.m[e] *= fat;
        m.set(t.m, k * 16);
        col.set(t.col, k * 3);
        fx.set(t.f, k * 3);
        box.expandByPoint(this.at.set(t.m[12], t.m[13], t.m[14]));
      });
      mesh.instanceColor = new THREE.InstancedBufferAttribute(col, 3);
      g.setAttribute('iFx', new THREE.InstancedBufferAttribute(fx, 3));
      mesh.boundingSphere = box.expandByScalar(14 * this.unit).getBoundingSphere(new THREE.Sphere());
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.info.farDrawn += list.length;
      this.farMeshes.push(mesh);
      this.scene.add(mesh);
    }
  }

  /** Rocks big enough to be seen from across the island. */
  private landmark(bx: number, by: number, o: Spot): boolean {
    return this.rock(bx, by, o) && (o.kind === Kind.Stack || o.kind === Kind.Basalt);
  }

  // -------------------------------------------------------------- update ---
  /** Clear the view to a creature being watched (null = nothing to clear). */
  reveal(p: { x: number; y: number; z: number; r: number } | null): void {
    const u = this.uniforms.uReveal.value;
    if (p) u.set(p.x, p.y, p.z, u.w + (p.r - u.w) * 0.15);
    else u.w = u.w < 0.05 ? 0 : u.w * 0.85;
  }

  /** Move the wind on, and bring detail in around the camera. */
  update(dt: number, camera: THREE.PerspectiveCamera): void {
    if (!this.world || !this.plants || !this.turf) return;
    this.uniforms.uTime.value += dt;
    const near = this.q.near * this.unit;
    const mid = this.q.mid * this.unit;
    const turf = this.q.turf * this.unit;
    camera.updateMatrixWorld();
    const pos = camera.position;
    camera.getWorldDirection(this.dir);
    const waiting = this.plants.ready < mid || this.turf.ready < turf;
    if (waiting || pos.distanceToSquared(this.lastPos) > (near * 0.05) ** 2 || this.dir.dot(this.lastDir) < 0.9985) {
      this.lastPos.copy(pos);
      this.lastDir.copy(this.dir);
      this.frustum.setFromProjectionMatrix(this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      this.gather(pos, near, mid, turf);
    }
    // Detail reaches out only as far as the ground prepared so far; silhouettes hold until then.
    const goal = Math.min(mid, this.plants.ready);
    this.shown = goal < this.shown ? goal : Math.min(goal, this.shown + dt * mid * 2.5);
    const m = Math.max(1, this.shown);
    const n = Math.min(near, m * 0.6);
    // Whatever would brush against the lens dissolves.
    const lens = 11 * this.unit;
    this.ranges.near.value.set(lens * 0.75, lens, n * 0.85, n);
    this.ranges.mid.value.set(n * 0.85, n, m * 0.86, m);
    this.ranges.far.value.set(m * 0.86, m, 1e8, 2e8);
    this.ranges.turf.value.set(lens * 0.45, lens * 0.65, turf * 0.55, turf);
  }

  private gather(pos: THREE.Vector3, near: number, mid: number, turf: number): void {
    this.plants!.gather(pos, this.frustum, mid, this.q.work, this.sphere);
    this.turf!.gather(pos, this.frustum, turf, this.q.work * 0.5, this.sphere);
    for (const b of this.nearBatch.values()) b.n = 0;
    for (const b of this.midBatch.values()) b.n = 0;
    for (const b of this.turfBatch.values()) b.n = 0;
    // Sort instances into levels with a little slack: the shader draws the exact line between them.
    const inner = Math.min(near, Math.min(this.shown, this.plants!.ready) * 0.6) * 0.8;
    const planes = this.frustum.planes;
    const slack = 9 * this.unit;
    for (const { b } of this.plants!.visible) {
      for (const part of b.kinds) {
        const kind = part.kind as Kind;
        const mdl = model(kind);
        const solid = SOLID.has(kind);
        const reach = mdl.mid ? mid : mid * (REACH[kind] ?? 1);
        const max2 = (reach * 1.03) ** 2;
        const near2 = mdl.mid ? (near * 1.07) ** 2 : max2;
        const inner2 = inner * inner;
        let a: Batch | undefined;
        let c: Batch | undefined;
        for (let k = 0; k < part.n; k++) {
          const x = part.m[k * 16 + 12];
          const y = part.m[k * 16 + 13];
          const z = part.m[k * 16 + 14];
          const d2 = (x - pos.x) ** 2 + (y - pos.y) ** 2 + (z - pos.z) ** 2;
          if (d2 > max2) continue;
          let out = false;
          for (let q = 0; q < 4 && !out; q++) out = planes[q].normal.x * x + planes[q].normal.y * y + planes[q].normal.z * z + planes[q].constant < -slack;
          if (out) continue;
          if (d2 < near2) (a ??= this.batch(this.nearBatch, kind, mdl.near, () => (mdl.mid ? (solid ? this.solidNear : this.leafNear) : this.wholeMat(kind)))).one(part, k);
          if (mdl.mid && d2 > inner2) (c ??= this.batch(this.midBatch, kind, mdl.mid, () => (solid ? this.solidMid : this.leafMid))).one(part, k);
        }
      }
    }
    for (const { b, d } of this.turf!.visible) {
      // Tufts come sorted by rank, and the shader drops the higher ranks first with distance.
      const most = (turf * 1.02 - (d - b.r)) / (turf * 0.75);
      for (const part of b.kinds) {
        let take = 0;
        while (take < part.n && part.f[take * 3 + 1] < most) take += 8;
        this.batch(this.turfBatch, part.kind, tuftShapes()[part.kind], () => this.turfMat).add(part, Math.min(take, part.n));
      }
    }
    for (const b of this.nearBatch.values()) b.commit();
    for (const b of this.midBatch.values()) b.commit();
    for (const b of this.turfBatch.values()) b.commit();
  }

  private batch(map: Map<number, Batch>, kind: number, shape: THREE.BufferGeometry, mat: () => THREE.Material): Batch {
    let b = map.get(kind);
    if (!b) map.set(kind, (b = new Batch(this.scene, shape, mat())));
    return b;
  }

  /** What is on screen now, for tuning. */
  stats(): Record<string, number> {
    const tris = (g: THREE.BufferGeometry) => g.getAttribute('position').count / 3;
    const sum = (bs: Iterable<Batch>) => {
      let n = 0;
      let t = 0;
      let draws = 0;
      for (const b of bs) {
        if (!b.n) continue;
        n += b.n;
        t += b.n * tris(b.mesh.geometry);
        draws++;
      }
      return { n, t, draws };
    };
    const a = sum(this.nearBatch.values());
    const b = sum(this.midBatch.values());
    const g = sum(this.turfBatch.values());
    let ft = 0;
    for (const f of this.farMeshes) ft += f.count * tris(f.geometry);
    return { buildMs: Math.round(this.buildMs), trees: this.info.trees, far: this.info.farDrawn, farTris: ft, farDraws: this.farMeshes.length, near: a.n, nearTris: a.t, mid: b.n, midTris: b.t, turf: g.n, turfTris: g.t, draws: a.draws + b.draws + g.draws, chunks: this.plants?.made ?? 0 };
  }

  private clear(): void {
    for (const m of this.farMeshes) {
      this.scene.remove(m);
      m.geometry.dispose();
      m.dispose();
    }
    this.farMeshes = [];
    for (const b of [...this.nearBatch.values(), ...this.midBatch.values(), ...this.turfBatch.values()]) b.dispose();
    this.nearBatch.clear();
    this.midBatch.clear();
    this.turfBatch.clear();
  }

  dispose(): void {
    this.clear();
    for (const m of this.mats) m.dispose();
    this.mats = [];
    this.world = undefined;
  }
}
