/**
 * Draws the creatures and plays back the recording of the latest run.
 *
 * Positions and actions come from the replay (what really happened, frame by
 * frame); looks come from each creature's own genes as recorded when it
 * entered the recording. Nothing here decides what a creature does.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Act, GENES, Gene, REPLAY_EMPTY, REPLAY_NEW, REPLAY_SCALE, type Replay, type ReplayLook, type World } from '@genesis/engine';
import type { Quality } from './viewer.ts';

const FRAMES_PER_SECOND = 2.2;
const HOLD_SECONDS = 2.5;

/** Body parts, so the shader can move each one: stored per vertex in `aRig.x`. */
const enum Part {
  Body = 0,
  Head = 1,
  LegA = 2, // front-left and back-right: step together
  LegB = 3,
  Tail = 4,
  Crest = 5,
  Shell = 6,
}
const HIP_Y = 0.34;
const NECK = new THREE.Vector3(0, 0.62, 0.36);
const TAIL_BASE = new THREE.Vector3(0, 0.6, -0.45);

/** One creature's body, every vertex tagged with the part it belongs to and a shade. */
function bodyGeometry(detailed: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const seg = detailed ? 1 : 0;
  const add = (g: THREE.BufferGeometry, part: Part, shade: (y: number, z: number) => [number, number, number], pivot = 0) => {
    const geo = g.index ? g.toNonIndexed() : g;
    const pos = geo.getAttribute('position');
    const rig = new Float32Array(pos.count * 2);
    const col = new Float32Array(pos.count * 3);
    for (let v = 0; v < pos.count; v++) {
      rig[v * 2] = part;
      rig[v * 2 + 1] = pivot;
      const [r, gg, b] = shade(pos.getY(v), pos.getZ(v));
      col[v * 3] = r;
      col[v * 3 + 1] = gg;
      col[v * 3 + 2] = b;
    }
    geo.setAttribute('aRig', new THREE.BufferAttribute(rig, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.deleteAttribute('uv');
    parts.push(geo);
  };
  const plain = (k: number) => () => [k, k, k] as [number, number, number];
  // Lighter underneath, a little darker along the spine.
  const coat = (y: number) => {
    const k = y < 0.4 ? 1.28 : y > 0.72 ? 0.86 : 1;
    return [k, k, k * 0.97] as [number, number, number];
  };

  const body = new THREE.SphereGeometry(0.5, 8 + seg * 4, 6 + seg * 2);
  body.scale(0.62, 0.58, 1);
  body.translate(0, 0.5, 0);
  add(body, Part.Body, coat);

  const head = new THREE.SphereGeometry(0.25, 7 + seg * 3, 5 + seg * 2);
  head.scale(0.9, 0.85, 1.1);
  head.translate(0, 0.7, 0.56);
  add(head, Part.Head, coat);
  const snout = new THREE.ConeGeometry(0.12, 0.24, 6);
  snout.rotateX(Math.PI / 2);
  snout.translate(0, 0.64, 0.82);
  add(snout, Part.Head, plain(1.12));
  for (const x of [-0.11, 0.11]) {
    const eye = new THREE.SphereGeometry(0.045, 5, 4);
    eye.translate(x, 0.76, 0.76);
    add(eye, Part.Head, plain(0.05));
    const ear = new THREE.ConeGeometry(0.06, 0.16, 4);
    ear.rotateZ(x < 0 ? 0.45 : -0.45);
    ear.translate(x * 1.3, 0.92, 0.5);
    add(ear, Part.Head, plain(0.85));
  }

  for (const [x, z] of [[-0.19, 0.28], [0.19, 0.28], [-0.19, -0.28], [0.19, -0.28]] as const) {
    const leg = detailed ? new THREE.CylinderGeometry(0.07, 0.05, HIP_Y, 5) : new THREE.BoxGeometry(0.11, HIP_Y, 0.11);
    leg.translate(x, HIP_Y / 2, z);
    add(leg, (x < 0) === (z > 0) ? Part.LegA : Part.LegB, (y) => (y < 0.06 ? [0.35, 0.33, 0.3] : [0.92, 0.92, 0.92]));
  }

  // Tail drawn at full length along -z; the shader shortens it to the creature's own tail gene.
  const tail = new THREE.ConeGeometry(0.09, 0.6, 5);
  tail.rotateX(-Math.PI / 2 - 0.35);
  tail.translate(TAIL_BASE.x, TAIL_BASE.y - 0.08, TAIL_BASE.z - 0.28);
  add(tail, Part.Tail, plain(0.92));

  // A row of dorsal spines; the shader raises them with the crest gene.
  const spines = detailed ? 6 : 4;
  for (let k = 0; k < spines; k++) {
    const z = 0.32 - (k / (spines - 1)) * 0.7;
    const top = 0.5 + 0.29 * Math.sqrt(Math.max(0, 1 - (z / 0.5) ** 2));
    const spine = new THREE.ConeGeometry(0.06, 0.22, 4);
    spine.translate(0, top + 0.09, z);
    add(spine, Part.Crest, plain(1.35), top - 0.02);
  }

  // Armour: plates over the back, hidden inside the body until the armour gene grows them.
  const shell = new THREE.SphereGeometry(0.5, detailed ? 10 : 7, detailed ? 5 : 3, 0, Math.PI * 2, 0, Math.PI * 0.5);
  shell.scale(0.68, 0.66, 1.06);
  shell.translate(0, 0.5, -0.02);
  add(shell, Part.Shell, (y, z) => {
    const ring = Math.abs(Math.sin(z * 14)) > 0.75 || y < 0.56 ? 0.42 : 0.62;
    return [ring, ring * 0.94, ring * 0.82];
  });

  const geo = mergeGeometries(parts)!;
  geo.computeVertexNormals();
  return geo;
}

/** Bends legs, head and tail per creature, and paints stripes, all on the GPU. */
function creatureMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0, flatShading: true, vertexColors: true });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec2 aRig;
attribute vec4 aAnim; // gait phase, stride, head lowered, tail swing
attribute vec4 aBody; // armour, tail, crest, stripes (0..1)
varying vec3 vLocal;
varying float vStripe;
varying float vPart;`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
float part = aRig.x;
vPart = part;
vStripe = aBody.w;
if (part > 1.5 && part < 3.5) {
  float side = part < 2.5 ? 1.0 : -1.0;
  float swing = sin(aAnim.x) * side * aAnim.y * 0.6;
  float dy = transformed.y - ${HIP_Y.toFixed(2)};
  transformed.z += -dy * sin(swing);
  transformed.y = ${HIP_Y.toFixed(2)} + dy * cos(swing);
  transformed.y += max(0.0, sin(aAnim.x + side * 1.5708)) * aAnim.y * 0.05;
} else if (part > 0.5 && part < 1.5) {
  vec3 neck = vec3(${NECK.x.toFixed(2)}, ${NECK.y.toFixed(2)}, ${NECK.z.toFixed(2)});
  vec3 d = transformed - neck;
  float a = aAnim.z * 0.95 + sin(aAnim.x * 0.5) * 0.04;
  transformed = neck + vec3(d.x, d.y * cos(a) - d.z * sin(a), d.y * sin(a) + d.z * cos(a));
} else if (part > 3.5 && part < 4.5) {
  vec3 base = vec3(${TAIL_BASE.x.toFixed(2)}, ${TAIL_BASE.y.toFixed(2)}, ${TAIL_BASE.z.toFixed(2)});
  vec3 d = transformed - base;
  float len = 0.25 + 1.45 * aBody.y;
  d.z *= len;
  d.y *= 0.7 + 0.6 * aBody.y;
  d.x *= 0.6 + 0.8 * aBody.y;
  float along = clamp(-d.z, 0.0, 2.0);
  d.x += sin(aAnim.x * 0.5 + along * 2.0) * aAnim.w * along;
  transformed = base + d;
} else if (part > 4.5 && part < 5.5) {
  float h = aBody.z < 0.18 ? 0.0 : (aBody.z - 0.18) * 1.9;
  transformed.y = aRig.y + (transformed.y - aRig.y) * h;
  transformed.x *= 0.5 + h * 0.6;
} else if (part > 5.5) {
  float k = aBody.x < 0.2 ? 0.8 : mix(0.93, 1.06, (aBody.x - 0.2) / 0.8);
  transformed = vec3(0.0, 0.5, 0.0) + (transformed - vec3(0.0, 0.5, 0.0)) * k;
}
vLocal = transformed;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vLocal;
varying float vStripe;
varying float vPart;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if (vPart < 1.5 && vStripe > 0.35) {
  float band = smoothstep(0.15, 0.55, sin(vLocal.z * 26.0 + vLocal.y * 7.0));
  float spot = smoothstep(0.55, 0.85, sin(vLocal.x * 31.0) * sin(vLocal.z * 29.0));
  float mark = vStripe > 0.7 ? band : spot;
  diffuseColor.rgb *= 1.0 - mark * 0.42 * (vStripe - 0.35) / 0.65 * step(0.42, vLocal.y);
}`,
      );
  };
  return mat;
}

export interface Playback {
  tick: number;
  startTick: number;
  endTick: number;
  atEnd: boolean;
}

export class CreatureLayer {
  readonly mesh: THREE.InstancedMesh;
  /** Soft dark patches on the ground under each creature. */
  private shadows: THREE.InstancedMesh;
  private anim: THREE.InstancedBufferAttribute;
  private body: THREE.InstancedBufferAttribute;
  private gait: Float32Array;
  private slots: number;
  private frames: number;
  private looksByFrame: ReplayLook[][] = [];
  private validFrom: Uint8Array;
  // Current pose of every slot.
  readonly px: Float32Array;
  readonly pz: Float32Array;
  readonly py: Float32Array;
  readonly shown: Uint8Array;
  private heading: Float32Array;
  private len: Float32Array;
  private girth: Float32Array;
  private t = 0;
  private hold = 0;
  private applied = -1;
  private clock = 0;
  paused = false;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler(0, 0, 0, 'YXZ');
  private v = new THREE.Vector3();
  private sc = new THREE.Vector3();
  private col = new THREE.Color();

  constructor(
    private scene: THREE.Scene,
    private world: World,
    private replay: Replay | null,
    private groundY: (cell: number) => number,
    quality: Quality,
  ) {
    const L = world.life;
    this.slots = Math.max(1, replay ? Math.max(replay.slots, L.count) : L.count);
    this.frames = replay ? replay.ticks.length : 0;
    const geo = bodyGeometry(quality !== 'low');
    this.anim = new THREE.InstancedBufferAttribute(new Float32Array(this.slots * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.body = new THREE.InstancedBufferAttribute(new Float32Array(this.slots * 4), 4);
    for (let s = 0; s < this.slots; s++) this.body.setXYZW(s, 0, 0.3, 0, 0);
    geo.setAttribute('aAnim', this.anim);
    geo.setAttribute('aBody', this.body);
    this.mesh = new THREE.InstancedMesh(geo, creatureMaterial(), this.slots);
    this.mesh.frustumCulled = false;
    this.gait = new Float32Array(this.slots);
    for (let s = 0; s < this.slots; s++) this.gait[s] = (s * 0.618) % 1 * Math.PI * 2;
    const blob = new THREE.CircleGeometry(0.5, 12).rotateX(-Math.PI / 2);
    this.shadows = new THREE.InstancedMesh(blob, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false }), this.slots);
    this.shadows.frustumCulled = false;
    this.shadows.renderOrder = 1;
    this.px = new Float32Array(this.slots);
    this.pz = new Float32Array(this.slots);
    this.py = new Float32Array(this.slots);
    this.shown = new Uint8Array(this.slots);
    this.heading = new Float32Array(this.slots);
    this.len = new Float32Array(this.slots).fill(1);
    this.girth = new Float32Array(this.slots).fill(1);
    this.validFrom = new Uint8Array(this.slots);
    for (let s = 0; s < this.slots; s++) this.heading[s] = ((s * 2654435761) >>> 0) / 4294967296 * Math.PI * 2;

    if (replay && this.frames > 0) {
      this.looksByFrame = Array.from({ length: this.frames }, () => []);
      for (const l of replay.looks) if (l.frame < this.frames) this.looksByFrame[l.frame].push(l);
      for (let k = 0; k < this.frames; k++) {
        const act = replay.act[k];
        for (let s = 0; s < replay.slots; s++) if (act[s] !== REPLAY_EMPTY && act[s] & REPLAY_NEW) this.validFrom[s] = k;
      }
      // Start a few seconds before the end so the first thing seen is the newest part of the recording.
      this.t = 0;
    } else {
      // No recording yet: show everyone where the checkpoint has them.
      for (let s = 0; s < L.count; s++) {
        if (L.id[s] === 0) continue;
        const o = s * GENES;
        this.applyLook(s, L.genome[o + Gene.Size], L.genome[o + Gene.Hue], L.genome[o + Gene.Pattern], L.genome[o + Gene.Build], Math.min(255, (L.age[s] / Math.max(1, L.maturity[s])) * 255), L.genome[o + Gene.Armor], L.genome[o + Gene.Tail], L.genome[o + Gene.Crest]);
      }
    }
    const black = new THREE.Color(0, 0, 0);
    if (!this.mesh.instanceColor) for (let s = 0; s < this.slots; s++) this.mesh.setColorAt(s, black);
    for (let s = 0; s < this.slots; s++) this.shadows.setMatrixAt(s, new THREE.Matrix4().makeScale(0, 0, 0));
    scene.add(this.mesh, this.shadows);
    this.update(0);
  }

  private applyLook(slot: number, size: number, hue: number, pattern: number, build: number, grown: number, armor: number, tail: number, crest: number): void {
    if (slot >= this.slots) return;
    const u = size / 255;
    const mass = 0.25 + 2.75 * u * u;
    const scale = (0.75 + 0.95 * Math.sqrt(mass)) * (0.45 + 0.55 * Math.min(1, grown / 255)) * Math.max(1, this.world.size / 400);
    const b = build / 255;
    this.len[slot] = scale * (1.25 - 0.45 * b);
    this.girth[slot] = scale * (0.8 + 0.5 * b);
    const p = pattern / 255;
    this.col.setHSL(hue / 255, 0.3 + 0.35 * (1 - p), 0.26 + 0.38 * p);
    this.mesh.setColorAt(slot, this.col);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    // The young have not yet grown their armour or crest.
    const adult = Math.min(1, grown / 255);
    this.body.setXYZW(slot, (armor / 255) * adult, tail / 255, (crest / 255) * adult, p);
    this.body.needsUpdate = true;
  }

  /** True if the creature now drawn in this slot is the one alive in the live world. */
  isLiveOccupant(slot: number): boolean {
    if (slot < 0 || slot >= this.world.life.count || this.world.life.id[slot] === 0) return false;
    if (!this.replay || this.frames === 0) return true;
    return Math.floor(this.t) >= this.validFrom[slot];
  }

  /** Nearest drawn creature to a point on the ground, or -1. */
  nearest(x: number, z: number, radius: number): number {
    let best = -1;
    let bestD = radius * radius;
    for (let s = 0; s < this.slots; s++) {
      if (!this.shown[s]) continue;
      const dx = this.px[s] - x;
      const dz = this.pz[s] - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  get playback(): Playback | null {
    if (!this.replay || this.frames === 0) return null;
    const r = this.replay;
    const f = Math.min(this.frames - 1, this.t);
    return { tick: r.ticks[0] + f * r.interval, startTick: r.ticks[0], endTick: r.ticks[this.frames - 1], atEnd: this.t >= this.frames - 1 };
  }

  restart(): void {
    this.t = 0;
    this.hold = 0;
    this.applied = -1;
  }

  /** Advance the recording and pose every creature. */
  update(dt: number): void {
    const size = this.world.size;
    const half = size / 2;
    this.clock += dt;
    const r = this.replay;
    let f0 = 0;
    let f1 = 0;
    let a = 0;
    if (r && this.frames > 0) {
      if (!this.paused) {
        if (this.t >= this.frames - 1) {
          this.hold += dt;
          if (this.hold > HOLD_SECONDS) this.restart();
        } else this.t = Math.min(this.frames - 1, this.t + dt * FRAMES_PER_SECOND);
      }
      f0 = Math.floor(this.t);
      f1 = Math.min(this.frames - 1, f0 + 1);
      a = this.t - f0;
      if (this.applied > f0) this.applied = -1;
      while (this.applied < f0) {
        this.applied++;
        for (const l of this.looksByFrame[this.applied]) this.applyLook(l.slot, l.size, l.hue, l.pattern, l.build, l.grown, l.armor, l.tail, l.crest);
      }
    }
    const L = this.world.life;
    const m4 = this.m4;
    for (let s = 0; s < this.slots; s++) {
      let x = 0;
      let y = 0;
      let act = REPLAY_EMPTY;
      if (r && this.frames > 0 && s < r.slots) {
        const a0 = r.act[f0][s];
        const a1 = r.act[f1][s];
        if (a0 !== REPLAY_EMPTY && a1 !== REPLAY_EMPTY && !(a1 & REPLAY_NEW && f1 !== f0)) {
          x = (r.x[f0][s] + (r.x[f1][s] - r.x[f0][s]) * a) / REPLAY_SCALE;
          y = (r.y[f0][s] + (r.y[f1][s] - r.y[f0][s]) * a) / REPLAY_SCALE;
          act = a0 & 0x7f;
        } else if (a0 !== REPLAY_EMPTY && a < 0.6) {
          x = r.x[f0][s] / REPLAY_SCALE; // about to vanish: it dies before the next frame
          y = r.y[f0][s] / REPLAY_SCALE;
          act = a0 & 0x7f;
        }
      } else if (!r && s < L.count && L.id[s] !== 0) {
        x = L.x[s];
        y = L.y[s];
        act = L.act[s];
      }
      if (act === REPLAY_EMPTY) {
        if (this.shown[s]) {
          this.shown[s] = 0;
          m4.makeScale(0, 0, 0);
          this.mesh.setMatrixAt(s, m4);
          this.shadows.setMatrixAt(s, m4);
        }
        continue;
      }
      const wx = x - half;
      const wz = y - half;
      const cell = Math.min(size - 1, Math.max(0, y | 0)) * size + Math.min(size - 1, Math.max(0, x | 0));
      const ground = Math.max(0, this.groundY(cell));
      // Face the way it is travelling.
      if (this.shown[s]) {
        const dx = wx - this.px[s];
        const dz = wz - this.pz[s];
        if (dx * dx + dz * dz > 1e-5) {
          const want = Math.atan2(dx, dz);
          let d = want - this.heading[s];
          d = Math.atan2(Math.sin(d), Math.cos(d));
          this.heading[s] += d * Math.min(1, dt * 8 + 0.05);
        }
      }
      // Gait: legs swing faster and wider the faster it moves; head down to graze or drink; tail swings when idle or running.
      let stride = 0;
      let rate = 2;
      let head = 0;
      let wag = 0.12;
      let squash = 1;
      let lift = 0;
      if (act === Act.Flee || act === Act.Hunt) {
        stride = 1;
        rate = 15;
        wag = 0.06;
        head = -0.12;
      } else if (act === Act.Wander || act === Act.SeekFood || act === Act.SeekWater || act === Act.SeekMate || act === Act.Follow) {
        stride = 0.55;
        rate = 8;
        wag = 0.15;
      } else if (act === Act.Graze || act === Act.Scavenge) {
        stride = 0.12;
        rate = 2.5;
        head = 0.75 + Math.sin(this.clock * 2.3 + s) * 0.12;
        wag = 0.22;
      } else if (act === Act.Drink) {
        head = 0.95;
        wag = 0.1;
      } else if (act === Act.Rest) {
        squash = 0.72;
        head = 0.35;
        wag = 0.03;
        rate = 0.8;
      } else wag = 0.28;
      this.gait[s] += dt * rate;
      if (stride > 0.5) lift = Math.abs(Math.sin(this.gait[s])) * 0.08 * stride;
      this.anim.setXYZW(s, this.gait[s], stride, head, wag);
      this.px[s] = wx;
      this.pz[s] = wz;
      this.py[s] = ground;
      this.shown[s] = 1;
      this.e.set(0, this.heading[s], 0);
      this.q.setFromEuler(this.e);
      this.v.set(wx, ground + lift * this.girth[s] - (squash < 1 ? 0.12 * this.girth[s] : 0), wz);
      this.sc.set(this.girth[s], this.girth[s] * squash, this.len[s]);
      this.mesh.setMatrixAt(s, m4.compose(this.v, this.q, this.sc));
      this.v.set(wx, ground + 0.04, wz);
      this.sc.set(this.girth[s] * 1.1, 1, this.len[s] * 1.25);
      this.shadows.setMatrixAt(s, m4.compose(this.v, this.q, this.sc));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.shadows.instanceMatrix.needsUpdate = true;
    this.anim.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh, this.shadows);
    for (const m of [this.mesh, this.shadows]) {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
  }
}
