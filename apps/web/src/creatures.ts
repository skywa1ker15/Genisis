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

function bodyGeometry(detailed: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.5, detailed ? 8 : 6, detailed ? 6 : 4);
  body.scale(0.62, 0.58, 1);
  body.translate(0, 0.5, 0);
  parts.push(body);
  const head = new THREE.SphereGeometry(0.27, detailed ? 7 : 5, detailed ? 5 : 4);
  head.translate(0, 0.68, 0.55);
  parts.push(head);
  if (detailed) {
    for (const [x, z] of [[-0.2, 0.3], [0.2, 0.3], [-0.2, -0.3], [0.2, -0.3]]) {
      const leg = new THREE.BoxGeometry(0.11, 0.34, 0.11);
      leg.translate(x, 0.17, z);
      parts.push(leg);
    }
    const tail = new THREE.ConeGeometry(0.08, 0.36, 4);
    tail.rotateX(-Math.PI / 2.6);
    tail.translate(0, 0.62, -0.58);
    parts.push(tail);
  }
  const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()))!;
  geo.computeVertexNormals();
  return geo;
}

export interface Playback {
  tick: number;
  startTick: number;
  endTick: number;
  atEnd: boolean;
}

export class CreatureLayer {
  readonly mesh: THREE.InstancedMesh;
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
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, flatShading: true });
    this.mesh = new THREE.InstancedMesh(bodyGeometry(quality !== 'low'), mat, this.slots);
    this.mesh.frustumCulled = false;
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
        this.applyLook(s, L.genome[o + Gene.Size], L.genome[o + Gene.Hue], L.genome[o + Gene.Pattern], L.genome[o + Gene.Build], Math.min(255, (L.age[s] / Math.max(1, L.maturity[s])) * 255));
      }
    }
    const black = new THREE.Color(0, 0, 0);
    if (!this.mesh.instanceColor) for (let s = 0; s < this.slots; s++) this.mesh.setColorAt(s, black);
    scene.add(this.mesh);
    this.update(0);
  }

  private applyLook(slot: number, size: number, hue: number, pattern: number, build: number, grown: number): void {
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
        for (const l of this.looksByFrame[this.applied]) this.applyLook(l.slot, l.size, l.hue, l.pattern, l.build, l.grown);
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
      let lift = 0;
      let pitch = 0;
      let squash = 1;
      const phase = this.clock + s * 0.37;
      if (act === Act.Flee || act === Act.Hunt) lift = Math.abs(Math.sin(phase * 13)) * 0.22;
      else if (act === Act.Wander || act === Act.SeekFood || act === Act.SeekWater || act === Act.SeekMate || act === Act.Follow) lift = Math.abs(Math.sin(phase * 7)) * 0.1;
      else if (act === Act.Graze || act === Act.Drink || act === Act.Scavenge) pitch = 0.28 + Math.sin(phase * 3) * 0.1;
      else if (act === Act.Rest) squash = 0.78;
      this.px[s] = wx;
      this.pz[s] = wz;
      this.py[s] = ground;
      this.shown[s] = 1;
      this.e.set(pitch, this.heading[s], 0);
      this.q.setFromEuler(this.e);
      this.v.set(wx, ground + lift * this.girth[s], wz);
      this.sc.set(this.girth[s], this.girth[s] * squash, this.len[s]);
      this.mesh.setMatrixAt(s, m4.compose(this.v, this.q, this.sc));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
