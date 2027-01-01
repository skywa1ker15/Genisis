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
import type { World } from '@genesis/engine';
import { Kind, farShapes, model, plantSheet, tuftShapes } from './flora-models.ts';
import { BUDGET, CHUNK_BLOCKS, PATCH, Planter, type Budget, type Bundle, type FarPlan, type FloraQuality } from './planting.ts';

const STORMS = 3;

const SOLID = new Set<Kind>([Kind.Cactus, Kind.Succulent, Kind.BoulderA, Kind.BoulderB, Kind.Scree, Kind.Basalt, Kind.Stack, Kind.Ice, Kind.Drift, Kind.Shells, Kind.Brain, Kind.Stag]);
/** How far small things stay visible, as a share of the middle distance. */
const REACH: Partial<Record<Kind, number>> = { [Kind.Fern]: 0.55, [Kind.Shells]: 0.35, [Kind.Cushion]: 0.6, [Kind.Heather]: 0.7, [Kind.Reed]: 0.8, [Kind.Scree]: 0.75, [Kind.Succulent]: 0.6 };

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
  private unit = 1;
  private lastPos = new THREE.Vector3(1e9, 0, 0);
  private lastDir = new THREE.Vector3();
  private shown = 0;
  private share = 1;
  private frustum = new THREE.Frustum();
  private pv = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private dir = new THREE.Vector3();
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

  // --------------------------------------------------------------- build ---
  /** Plant the island for a checkpoint. `heights` is the ground as drawn, `far` the silhouettes worked out for it (see Planter.farPlan). */
  build(world: World, heights: Float32Array, far: FarPlan): void {
    this.clear();
    const p = new Planter(world, heights, this.q.density, this.q.tufts);
    this.unit = p.unit;
    this.uniforms.uWind.value = 0.45 + 0.25 * p.winter;
    const half = world.size / 2;
    const storms = [...world.storms].sort((a, b) => b.power * b.r - a.power * a.r);
    this.uniforms.uStorm.value.forEach((u, k) => {
      const st = storms[k];
      if (st) u.set(st.x - half, st.y - half, Math.max(1, st.r), st.power);
      else u.set(0, 0, 1, 0);
    });
    this.plantFar(far);
    this.thin();
    this.plants = new Field(CHUNK_BLOCKS * p.block, world.size, 260, p.makeChunk);
    this.turf = new Field(PATCH, world.size, 420, p.makePatch);
    this.lastPos.set(1e9, 0, 0);
    this.shown = 0;
  }

  private plantFar(plan: FarPlan): void {
    const shapes = farShapes(this.q.farTiles > 2);
    this.info = { trees: plan.trees, farDrawn: 0 };
    for (const t of plan.groups) {
      const shape = shapes[t.shape];
      const g = new THREE.BufferGeometry();
      for (const k of Object.keys(shape.attributes)) g.setAttribute(k, shape.attributes[k]);
      const mesh = new THREE.InstancedMesh(g, this.farMat, 0);
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(t.m, 16);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(t.c, 3);
      mesh.count = t.n;
      g.setAttribute('iFx', new THREE.InstancedBufferAttribute(t.f, 3));
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(t.x, t.y, t.z), t.r);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.info.farDrawn += t.n;
      this.farMeshes.push(mesh);
      this.scene.add(mesh);
    }
  }

  /** Draw a share of the far trees and of the cover underfoot, when the device cannot keep up with them all. */
  ease(share: number): void {
    if (share === this.share) return;
    this.share = share;
    this.thin();
    this.lastPos.set(1e9, 0, 0);
  }
  private thin(): void {
    // Each part's trees come in an order as good as shuffled, so the first half is an even half.
    for (const m of this.farMeshes) m.count = Math.ceil((m.instanceMatrix.count) * (0.4 + 0.6 * this.share));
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
    if (!this.plants || !this.turf) return;
    this.uniforms.uTime.value += dt;
    const near = this.q.near * this.unit;
    const mid = this.q.mid * this.unit * (0.6 + 0.4 * this.share);
    const turf = this.q.turf * this.unit * this.share;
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
    return { trees: this.info.trees, far: this.info.farDrawn, farTris: ft, farDraws: this.farMeshes.length, near: a.n, nearTris: a.t, mid: b.n, midTris: b.t, turf: g.n, turfTris: g.t, draws: a.draws + b.draws + g.draws, chunks: this.plants?.made ?? 0 };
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
    this.plants = this.turf = undefined;
  }
}
