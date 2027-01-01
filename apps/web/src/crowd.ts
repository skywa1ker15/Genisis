/**
 * Everyone, however many: one point for each animal, moved between its recorded places by the graphics
 * card. The page's own share of the work is to hand over each recorded frame once, a slice at a time, so a
 * million animals cost it no more than a thousand. Animals big enough on screen to have a body are left
 * out here and drawn by creatures.ts.
 */
import * as THREE from 'three';
import { Act, type RecordedFrame, type Recording } from '@genesis/engine';
import type { Tints } from './coats.ts';
import { AIR_GLSL, tierDefine, type Air, type Tier } from './scenery.ts';

/** Recorded frames kept on the graphics card: the two being played between, and the next. */
const HELD = 3;
/** Fewest animals handed over per picture. */
const SLICE = 32_768;
/** Specks below a pixel across are thinned out, but never to fewer on the whole map than this share of the picture's pixels: enough to see the crowd, not so many as to hide the land. */
const ALWAYS = 0.1;

interface Held {
  attr: THREE.BufferAttribute;
  data: Uint16Array<ArrayBuffer>;
  frame: number;
  /** Slots handed over so far. */
  done: number;
}

export class Crowd {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private held: Held[] = [];
  private tint: THREE.BufferAttribute;
  private glow: Uint8Array;
  private readonly uniforms;
  private slots: number;

  constructor(private rec: Recording, size: number, private alive: number, unit: number, most: number, heights: THREE.DataTexture, air: Air, tier: Tier) {
    const n = (this.slots = Math.max(1, rec.slots));
    const geo = new THREE.BufferGeometry();
    for (let k = 0; k < HELD; k++) {
      const data = new Uint16Array(n * 4);
      const attr = new THREE.BufferAttribute(data, 4);
      attr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(`aAt${k}`, attr);
      this.held.push({ attr, data, frame: -1, done: 0 });
    }
    this.tint = new THREE.BufferAttribute(new Uint8Array(n * 4), 4, true);
    this.tint.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aTint', this.tint);
    this.glow = new Uint8Array(n);
    geo.setDrawRange(0, n);
    this.uniforms = {
      ...air,
      tHeight: { value: heights },
      uFrom: { value: 0 },
      uTo: { value: 0 },
      uK: { value: 0 },
      uCells: { value: 1 / rec.scale },
      uSize: { value: size },
      uMost: { value: most * unit },
      /** Pixels covered by something one unit tall, one unit away. */
      uZoom: { value: 1000 },
      /** From this many pixels tall, an animal is drawn with a body instead. */
      uBody: { value: 1e9 },
      uLeast: { value: 1 },
      uDot: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.uniforms, defines: { TIER: tierDefine(tier) }, vertexShader: VERTEX, fragmentShader: FRAGMENT });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
  }

  /** Colours and sizes of animals that have just come into the recording. */
  dress(frame: RecordedFrame, tints: Tints): void {
    const { slot, n } = frame.looks;
    if (!n) return;
    const to = this.tint.array as Uint8Array;
    let lo = this.slots;
    let hi = 0;
    for (let i = 0; i < n; i++) {
      const s = slot[i];
      const o = s * 4;
      const q = i * 4;
      to[o] = tints.colour[q];
      to[o + 1] = tints.colour[q + 1];
      to[o + 2] = tints.colour[q + 2];
      to[o + 3] = tints.colour[q + 3];
      this.glow[s] = tints.glow[i];
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
    this.tint.addUpdateRange(lo * 4, (hi - lo + 1) * 4);
    this.tint.needsUpdate = true;
  }

  /** Copy slots of a frame into one of the held buffers, up to `to`. */
  private hand(h: Held, to: number): void {
    const f = this.rec.frames[h.frame];
    const d = h.data;
    const from = h.done;
    const end = Math.min(to, this.slots);
    if (end <= from) return;
    const { x, y, act } = f;
    const { glow } = this;
    for (let s = from, o = from * 4; s < end; s++, o += 4) {
      d[o] = x[s];
      d[o + 1] = y[s];
      d[o + 2] = act[s];
      d[o + 3] = glow[s];
    }
    h.done = end;
    h.attr.addUpdateRange(from * 4, (end - from) * 4);
    h.attr.needsUpdate = true;
  }

  private hold(frame: number, wanted: number[], all: boolean): number {
    let k = this.held.findIndex((h) => h.frame === frame);
    if (k < 0) {
      k = this.held.findIndex((h) => !wanted.includes(h.frame));
      if (k < 0) return 0;
      this.held[k].frame = frame;
      this.held[k].done = 0;
    }
    const h = this.held[k];
    this.hand(h, all ? this.slots : h.done + Math.max(SLICE, Math.ceil(this.slots / 20)));
    return k;
  }

  /** Show the recording part `k` of the way from frame `a` to frame `b`, and get `next` ready. */
  show(a: number, b: number, k: number, next: number[]): void {
    const wanted = [a, b, ...next];
    const u = this.uniforms;
    u.uFrom.value = this.hold(a, wanted, true);
    u.uTo.value = this.hold(b, wanted, true);
    u.uK.value = k;
    for (const f of next) {
      if (f < 0 || f >= this.rec.frames.length) continue;
      const h = this.held.find((q) => q.frame === f);
      if (h && h.done >= this.slots) continue;
      this.hold(f, wanted, false);
      break;
    }
  }

  /** `area` is the size of the picture in pixels as drawn. */
  aim(zoom: number, body: number, dot: number, area: number): void {
    this.uniforms.uLeast.value = Math.min(1, (ALWAYS * area) / Math.max(1, this.alive));
    this.uniforms.uZoom.value = zoom;
    this.uniforms.uBody.value = body;
    this.uniforms.uDot.value = dot;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}

const VERTEX = /* glsl */ `
attribute vec4 aAt0; // x, y in the recording's steps, what it is doing, its own light
attribute vec4 aAt1;
attribute vec4 aAt2;
attribute vec4 aTint; // colour, size
uniform highp sampler2D tHeight;
uniform float uFrom;
uniform float uTo;
uniform float uK;
uniform float uCells;
uniform float uSize;
uniform float uMost;
uniform float uZoom;
uniform float uBody;
uniform float uLeast;
uniform float uDot;
flat varying vec3 vCol;
flat varying vec3 vShape; // pixels across, how much of its side is seen and which way it faces, airborne
${AIR_GLSL}
void main() {
  vec4 a = uFrom < 0.5 ? aAt0 : uFrom < 1.5 ? aAt1 : aAt2;
  vec4 b = uTo < 0.5 ? aAt0 : uTo < 1.5 ? aAt1 : aAt2;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  gl_PointSize = 0.0;
  vCol = vec3(0.0);
  vShape = vec3(0.0);
  // Nobody here, or about to go: it dies before the next frame, and whoever has its place then is someone else.
  bool goes = uK > 0.0 && b.z > 127.5;
  if (a.z > 254.5 || (goes && uK > 0.6)) return;
  vec2 at = (goes ? a.xy : mix(a.xy, b.xy, uK)) * uCells;
  float act = mod(a.z, 64.0);
  float size = aTint.a * uMost;
  float ground = max(0.0, texelFetch(tHeight, ivec2(clamp(at, vec2(0.0), vec2(uSize - 1.0))), 0).r);
  vec3 w = vec3(at.x - uSize * 0.5, ground + size * 0.5 + (act > ${Act.Fly}.0 - 0.5 && act < ${Act.Fly}.0 + 0.5 ? size * 1.5 + 1.2 : 0.0), at.y - uSize * 0.5);
  float px = size * uZoom / max(1.0, distance(cameraPosition, w));
  if (px >= uBody) return;
  float own = fract(float(gl_VertexID) * 0.6180339887);
  // Smaller than a pixel: an even share of them stands for all, always the same ones.
  if (px < uDot && own > max(uLeast, px / uDot)) return;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  gl_PointSize = clamp(px * 1.3, uDot * 1.35, 64.0);
  vec2 run = goes ? vec2(0.0) : b.xy - a.xy;
  float turn = own * 6.2831853;
  vec2 way = dot(run, run) > 1.0 ? normalize(run) : vec2(cos(turn), sin(turn));
  vShape = vec3(gl_PointSize, dot(way, vec2(viewMatrix[0].x, viewMatrix[2].x)), step(${Act.Fly}.0 - 0.5, act) * step(act, ${Act.Fly}.0 + 0.5));
  vec3 coat = aTint.rgb * aTint.rgb;
  vec3 lamp = uDay > 0.03 ? uSunCol * uDay : vec3(0.0);
  vec3 col = coat * (lamp * 0.72 * cloudShade(w.xz) + mix(uHorizon, uTop, 0.35) * 0.42 + vec3(0.035));
  col += coat * (a.w / 255.0) * (1.0 - uDay);
  vCol = throughAir(col, w);
}`;

const FRAGMENT = /* glsl */ `
flat varying vec3 vCol;
flat varying vec3 vShape;
void main() {
  vec3 col = vCol;
  if (vShape.x > 2.6) {
    vec2 p = gl_PointCoord - 0.5;
    if (vShape.x < 5.0) {
      if (dot(p, p) > 0.2) discard;
      col *= 1.18 - 0.55 * gl_PointCoord.y;
    } else {
      // A plain little animal: barrel, head and legs, as wide as it is turned to the side.
      float side = abs(vShape.y);
      p.x *= vShape.y < 0.0 ? -1.0 : 1.0;
      float wide = mix(0.17, 0.33, side);
      vec2 q = vec2(p.x / wide, (p.y + 0.02) / 0.17);
      bool body = dot(q, q) < 1.0;
      vec2 h = vec2((p.x - wide * (0.35 + 0.8 * side)) / 0.12, (p.y + 0.13) / 0.11);
      bool head = dot(h, h) < 1.0;
      float leg = abs(abs(p.x) - wide * 0.62);
      bool legs = vShape.z < 0.5 && p.y > 0.0 && p.y < 0.38 && leg < 0.045;
      bool wings = vShape.z > 0.5 && abs(p.y + 0.08 + abs(p.x) * 0.3) < 0.05;
      if (!(body || head || legs || wings)) discard;
      col *= body || head ? 1.22 - 0.75 * smoothstep(-0.2, 0.18, p.y) : 0.5;
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
