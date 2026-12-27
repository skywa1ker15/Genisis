/**
 * The creatures' material: mixes each body's shape from its genes, poses it for
 * what it is doing, and paints its skin. All of it runs on the graphics card,
 * so thousands of animals cost the page little more than a few numbers each.
 */
import * as THREE from 'three';
import { GENE_TRAITS, MORPH_WIDTH, Trait } from './creature-models.ts';

/** Numbers per creature that rarely change, kept in a texture: this many texels each. */
export const LOOK_TEXELS = 16;
/** Creatures per row of that texture. */
export const LOOK_ROW = 100;
/** Numbers per creature that change every frame. */
export const POSE_FLOATS = 20;

const POSE_GLSL = /* glsl */ `
attribute vec4 aRig;   // chain, then up to three joint weights
attribute vec4 aSkin;  // material, along, around, shade
attribute vec4 iPos;   // x, y, z, heading
attribute vec4 iBody;  // slot, scale, ground slope along x and z
attribute vec4 iGait;  // step phase, stride, walk-to-run, head lowered
attribute vec4 iState; // lying down, swimming, wings open, wingbeat strength (forefeet at work, for an animal on the ground)
attribute vec4 iMisc;  // wingbeat phase (or that of the forefeet), roll, pitch, head turned
uniform highp usampler2D uMorph;
uniform highp sampler2D uLook;
uniform float uTime;
varying vec3 vRest;
varying vec4 vSkin;
flat varying vec4 vCoat; // colour, pattern gene
flat varying vec4 vMark; // colour, hunter
flat varying vec4 vKind; // armour, biped, swimmer, seed
flat varying vec2 vMore; // feathered, sail
flat varying vec4 vWarn; // warning colour, how much of it
flat varying vec4 vGlow; // light it gives off, how much of it

vec4 look(int k) {
  int s = int(iBody.x + 0.5);
  return texelFetch(uLook, ivec2((s % ${LOOK_ROW}) * ${LOOK_TEXELS} + k, s / ${LOOK_ROW}), 0);
}
void mixIn(int trait, float w, inout vec3 p, inout vec3 n) {
  if (w < 0.004) return;
  int i = trait * VERTICES + gl_VertexID;
  uvec4 m = texelFetch(uMorph, ivec2(i & ${MORPH_WIDTH - 1}, i / ${MORPH_WIDTH}), 0);
  vec2 a = unpackHalf2x16(m.x);
  vec2 b = unpackHalf2x16(m.y);
  p += w * vec3(a, b.x);
  n += w * vec3(b.y, unpackHalf2x16(m.z));
}
/** Turn about a crosswise axis through (y, z). Positive nods the head down and swings a leg back. */
void nod(inout vec3 p, inout vec3 n, vec2 at, float a) {
  float c = cos(a);
  float s = sin(a);
  vec2 d = p.yz - at;
  p.yz = at + vec2(d.x * c - d.y * s, d.x * s + d.y * c);
  n.yz = vec2(n.y * c - n.z * s, n.y * s + n.z * c);
}
void poseCreature(out vec3 p, out vec3 n) {
  p = position;
  n = normal;
  vec4 w0 = look(0);
  vec4 w1 = look(1);
  vec4 w2 = look(2);
  mixIn(0, w0.x, p, n);
  mixIn(1, w0.y, p, n);
  mixIn(2, w0.z, p, n);
  mixIn(3, w0.w, p, n);
  mixIn(4, w1.x, p, n);
  mixIn(5, w1.y, p, n);
  mixIn(6, w1.z, p, n);
  mixIn(7, w1.w, p, n);
  mixIn(8, w2.x, p, n);
  mixIn(9, w2.y, p, n);
  mixIn(10, w2.z, p, n);
  mixIn(11, w2.w, p, n);
  vec4 w3 = look(12);
  vec4 w4 = look(13);
  if (dot(w3, w3) > 0.0) {
    mixIn(12, w3.x, p, n);
    mixIn(13, w3.y, p, n);
    mixIn(14, w3.z, p, n);
    mixIn(15, w3.w, p, n);
  }
  mixIn(16, w4.x, p, n);
  mixIn(17, w4.y, p, n);
  int chain = int(aRig.x + 0.5);
  if (chain > 5) mixIn(${Trait.Spread}, w1.x * iState.z, p, n);
  n = normalize(n);
  vRest = p;
  vec4 coat = look(9);
  vec4 mark = look(10);
  vec4 more = look(11);
  vCoat = coat;
  vMark = mark;
  vKind = vec4(w2.y, w1.y, w0.w, more.z);
  vMore = vec2(more.w, w4.x);
  vWarn = w4.z > 0.0 ? vec4(look(14).rgb, w4.z) : vec4(0.0);
  // A slow pulse, each animal in its own time.
  vGlow = w4.w > 0.0 ? vec4(look(15).rgb * (0.8 + 0.2 * sin(uTime * 1.6 + more.z * 40.0)), w4.w) : vec4(0.0);
  vSkin = aSkin;

  float phase = iGait.x;
  float stride = iGait.y;
  float run = iGait.z;
  float lying = iState.x;
  float wet = iState.y;
  float air = iState.z;
  vec4 root = look(8); // wing root, belly height
  if (chain == 0) {
    vec4 ja = look(4);
    vec4 jb = look(6);
    vec4 jc = look(7);
    float low = iGait.w;
    float bob = sin(phase * 2.0) * 0.045 * stride * (1.0 - run * 0.4);
    float neck = low > 0.0 ? low * more.x : low * 0.7;
    float tilt = low > 0.0 ? low * more.y : -low * 0.6;
    nod(p, n, jc.xy, (tilt - bob * 0.8) * aRig.w);
    nod(p, n, jb.zw, neck * 0.45 * aRig.z);
    nod(p, n, ja.zw, (neck * 0.55 + bob) * aRig.y);
    // Glance aside.
    float t = iMisc.w * aRig.z;
    if (t != 0.0) {
      float c = cos(t);
      float s = sin(t);
      vec2 d = vec2(p.x, p.z - ja.w);
      p.xz = vec2(d.x * c + d.y * s, ja.w - d.x * s + d.y * c);
      n.xz = vec2(n.x * c + n.z * s, -n.x * s + n.z * c);
    }
  } else if (chain < 5) {
    bool front = chain < 3;
    float left = (chain == 1 || chain == 3) ? 0.0 : 1.0;
    vec4 ja = front ? look(3) : look(5);
    vec4 jb = front ? look(4) : look(6);
    // Walking puts the feet down one at a time; running gathers them in pairs.
    float beat = mix(front ? 0.25 : 0.0, front ? 0.52 : 0.0, run) + left * mix(0.5, 0.13, run);
    float ph = phase + 6.2831853 * beat;
    float arms = front ? 1.0 - 0.75 * w1.y : 1.0;
    float reach = stride * mix(0.4, 0.72, run) * arms;
    float lift = max(0.0, -sin(ph)) * stride * arms;
    float a1 = -cos(ph) * reach + (front ? -0.05 : 0.08) * run * stride;
    float a2 = lift * (front ? mix(1.0, 1.55, run) : mix(0.55, 0.9, run));
    float a3 = lift * (front ? 0.55 : -mix(0.45, 0.55, run));
    // Lying down: every leg folds under the body.
    float up = 1.0 - w0.w;
    if (front) {
      a1 += lying * -1.15 * up;
      a2 += lying * 2.65 * up;
      a3 += lying * 0.3 * up;
    } else {
      a1 += lying * -0.95 * up;
      a2 += lying * 1.75 * up;
      a3 += lying * -2.1 * up;
    }
    // Forefeet at work: scraping at the ground in turn, or stretched out flat in a play bow.
    float paws = iState.w * (1.0 - step(0.001, air)) * arms;
    if (front && paws != 0.0) {
      float dig = max(paws, 0.0);
      float bow = max(-paws, 0.0);
      float ph2 = iMisc.x + left * 3.14159;
      a1 += dig * (-0.5 + 0.55 * sin(ph2)) - bow * 1.05;
      a2 += dig * (0.55 + 0.5 * cos(ph2)) + bow * 0.25;
      a3 += dig * 0.3;
    }
    // Swimming: paddle if it has feet, sweep if it has flippers.
    if (wet > 0.0) {
      float pad = front ? 0.45 : 0.7;
      float sweep = sin(phase * 0.5 + (front ? 0.0 : 1.5)) * 0.22;
      a1 = mix(a1, mix(pad - 0.5 * cos(ph), sweep + 0.1, w0.w), wet);
      a2 = mix(a2, (0.45 + 0.4 * sin(ph)) * up, wet);
      a3 = mix(a3, front ? 0.0 : -0.2 * up, wet);
    }
    // Flying: legs trail.
    a1 = mix(a1, front ? 0.8 : 1.15, air);
    a2 = mix(a2, front ? 1.3 : 0.25, air);
    a3 = mix(a3, front ? 0.2 : 0.35, air);
    nod(p, n, jb.xy, a3 * aRig.w);
    nod(p, n, ja.zw, a2 * aRig.z);
    nod(p, n, ja.xy, a1 * aRig.y);
  } else if (chain == 5) {
    float along = aRig.y;
    vec4 jc = look(7);
    float idle = (1.0 - stride) * (1.0 - wet) * (1.0 - air);
    float sway = sin(uTime * 2.1 + more.z * 40.0 - along * 1.8) * (0.07 * idle * (1.0 - 0.6 * lying)) + sin(phase - along * 2.2) * 0.1 * stride * (1.0 - air);
    p.x += sway * along * (0.6 + along);
    nod(p, n, jc.zw, (0.3 * run * stride - 0.12 * lying) * along * (1.0 - wet));
  } else {
    // Wings beat from the shoulder, the outer half following a little behind.
    float side = chain == 6 ? 1.0 : -1.0;
    float beat = iMisc.x;
    float bend = air * (iState.w * (0.62 * sin(beat) + 0.75 * aRig.y * sin(beat - 0.95)) + 0.12 + 0.1 * aRig.y * (1.0 - iState.w));
    float c = cos(bend);
    float s = sin(bend) * side;
    vec2 d = p.xy - vec2(root.x * side, root.y);
    p.xy = vec2(root.x * side, root.y) + vec2(d.x * c - d.y * s, d.x * s + d.y * c);
    n.xy = vec2(n.x * c - n.y * s, n.x * s + n.y * c);
    p.z += air * iState.w * 0.12 * aRig.y * cos(beat);
  }
  p.y -= lying * max(0.0, root.w - 0.035);
  p.y += air * iState.w * -0.05 * sin(iMisc.x - 0.4);
  // Running rocks the body; a swimmer's body ripples toward the tail.
  float gallop = run * stride * (1.0 - wet) * (1.0 - air);
  nod(p, n, vec2(0.45, 0.0), gallop * 0.085 * sin(phase + 1.2) + iMisc.z);
  p.y += gallop * 0.055 * max(0.0, cos(phase + 1.9)) + (1.0 - run) * stride * 0.012 * sin(phase * 2.0);
  float ripple = wet * w0.w;
  if (ripple > 0.0) p.y += ripple * (0.012 + 0.13 * smoothstep(0.15, -1.15, p.z)) * sin(phase + p.z * 3.6);
  float roll = iMisc.y;
  if (roll != 0.0) {
    float c = cos(roll);
    float s = sin(roll);
    float mid = root.w + 0.14;
    vec2 d = vec2(p.x, p.y - mid);
    p.xy = vec2(d.x * c - d.y * s, mid + d.x * s + d.y * c);
    n.xy = vec2(n.x * c - n.y * s, n.x * s + n.y * c);
  }
  float c = cos(iPos.w);
  float s = sin(iPos.w);
  p *= iBody.y;
  p.xz = vec2(p.x * c + p.z * s, -p.x * s + p.z * c);
  n.xz = vec2(n.x * c + n.z * s, -n.x * s + n.z * c);
  p.y += dot(p.xz, iBody.zw);
  p += iPos.xyz;
}`;

const SKIN_GLSL = /* glsl */ `
varying vec3 vRest;
varying vec4 vSkin;
flat varying vec4 vCoat;
flat varying vec4 vMark;
flat varying vec4 vKind;
flat varying vec2 vMore;
flat varying vec4 vWarn;
flat varying vec4 vGlow;
#define vFeather vMore.x
float skinGlow = 0.0;
float skinGloss = 0.0;
float skinFuzz = 1.0;
float cHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float cNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(cHash(i), cHash(i + vec3(1, 0, 0)), f.x), mix(cHash(i + vec3(0, 1, 0)), cHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(cHash(i + vec3(0, 0, 1)), cHash(i + vec3(1, 0, 1)), f.x), mix(cHash(i + vec3(0, 1, 1)), cHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
/** Distance to the nearest and second nearest of scattered points: spots and patches. */
vec2 cCells(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 d = vec2(9.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y);
    float h = cHash(vec3(i + g, 3.7));
    vec2 r = g + 0.5 + 0.38 * vec2(cos(h * 40.0), sin(h * 71.0)) - f;
    float l = dot(r, r);
    if (l < d.x) d = vec2(l, d.x); else if (l < d.y) d.y = l;
  }
  return sqrt(d);
}
vec3 skin() {
  int m = int(vSkin.x + 0.5);
  float u = vSkin.y;
  float v = vSkin.z;
  float seed = vKind.w;
  vec3 coat = vCoat.rgb;
  vec3 mark = vMark.rgb;
  float gene = vCoat.a;
  float hunter = vMark.a;
  vec3 dark = coat * vec3(0.24, 0.21, 0.2);
  vec3 pale = mix(coat, vec3(0.78, 0.72, 0.62), 0.62);
  vec3 bone = vec3(0.62, 0.53, 0.38);
  vec3 c = coat;
  if (m <= 3) {
    float blotch = smoothstep(0.24, 0.32, gene) * (1.0 - smoothstep(0.42, 0.5, gene));
    float spots = smoothstep(0.42, 0.5, gene) * (1.0 - smoothstep(0.66, 0.72, gene));
    float stripes = smoothstep(0.66, 0.74, gene);
#ifdef FAR
    // Too small to see markings: the colour they average to.
    c = mix(c, mark, blotch * 0.55 + spots * 0.24 + stripes * 0.34);
#else
    vec3 q = vRest + seed * 7.0;
    float n = cNoise(q * 9.0);
    c *= 0.88 + 0.24 * cNoise(q * vec3(38.0, 38.0, 16.0)) * (0.5 + 0.5 * n) + 0.08 * n;
    vec2 side = vec2(vRest.z - abs(vRest.x) * 0.8 + seed * 3.0, vRest.y + abs(vRest.x) * 0.7);
    // The top of a leg is painted by the same rules as the flank it grows out of, so no seam shows.
    float limb = m == 2 ? smoothstep(0.12, 0.34, u) : 0.0;
    float under = m == 1 ? smoothstep(0.62, 0.45, v) * smoothstep(0.75, 0.35, u) : m == 3 ? smoothstep(0.95, 0.5, u) : mix(smoothstep(0.68, 0.5, v), smoothstep(0.85, 0.4, u), limb);
    if (blotch > 0.01) {
      vec2 e = cCells(side * 7.5 + n * 0.55);
      c = mix(c, mark, blotch * smoothstep(0.05, 0.13, e.y - e.x) * (0.1 + 0.9 * under) * 0.85);
    }
    if (spots > 0.01) {
      vec2 e = cCells(side * 12.5 + n * 0.4);
      // Hunters carry open rosettes, others plain dapples.
      float solid = smoothstep(0.38, 0.26, e.x);
      float ring = solid * mix(1.0, smoothstep(0.1, 0.2, e.x), hunter * (1.0 - limb) * float(m == 0 || m == 2));
      c = mix(c, mark, spots * ring * (0.3 + 0.7 * under) * 0.85);
    }
    if (stripes > 0.01) {
      float along = (vRest.z - vRest.y * 0.25 - max(0.0, vRest.z - 0.3) * vRest.y * 1.1) * 31.0;
      float w = m == 3 ? sin(u * 24.0 + n * 3.0) : m == 1 ? sin(u * 20.0 + v * 6.0 + n * 3.0) : mix(sin(along + n * 3.2), sin(vRest.y * 46.0 + n * 2.0), limb);
      float taper = m == 0 || m == 2 ? mix(v * 0.75, u * 0.8, limb) : 0.2;
      c = mix(c, mark, stripes * smoothstep(taper, taper + 0.3, w) * (0.12 + 0.88 * under) * 0.8);
    }
#endif
    // Countershading: a dark line along the spine, pale throat and belly, dark lower legs.
    if (m == 0 || m == 2) {
#ifdef FAR
      float limb = m == 2 ? smoothstep(0.12, 0.34, u) : 0.0;
#endif
      c = mix(c, dark, smoothstep(0.14, 0.0, v) * 0.45 * (1.0 - limb));
      c = mix(c, pale, smoothstep(0.58, 0.86, v) * 0.85 * (1.0 - limb));
    }
    if (m == 0) {
#ifdef FAR
      c = mix(c, mix(dark, bone * 0.62, 0.5), smoothstep(0.32, 0.2, v) * vKind.x * step(u, 0.72));
#endif
    } else if (m == 1) {
      c = mix(c, pale, smoothstep(0.55, 0.85, v) * 0.8);
      c = mix(c, pale, smoothstep(0.5, 0.72, u) * (1.0 - hunter * 0.5) * 0.35);
#ifndef FAR
      float nose = smoothstep(0.885, 0.93, u) * smoothstep(0.85, 0.6, v);
      c = mix(c, vec3(0.035, 0.028, 0.026), nose * (1.0 - vKind.y) * (1.0 - 0.8 * vKind.z));
      float mouth = smoothstep(0.035, 0.012, abs(v - 0.64 - 0.05 * (1.0 - u))) * smoothstep(0.56, 0.64, u);
      c = mix(c, vec3(0.03, 0.02, 0.02), mouth * 0.8 * (1.0 - vKind.y));
      float socket = smoothstep(0.1, 0.035, distance(vec2(u * 1.6, v), vec2(0.4 * 1.6, 0.36)));
      c = mix(c, dark, socket * 0.55);
      skinGloss = nose * 0.6;
#endif
      // A beak takes over from the muzzle in the two-legged flyers.
      float beak = smoothstep(0.52, 0.6, u) * smoothstep(0.35, 0.75, vKind.y);
      c = mix(c, mix(vec3(0.72, 0.42, 0.08), vec3(0.09, 0.08, 0.08), step(0.5, fract(seed * 7.0))) * (1.0 - 0.35 * smoothstep(0.75, 1.0, u)), beak);
      skinGloss = max(skinGloss, beak * 0.6);
      skinFuzz = 1.0 - beak;
    } else if (m == 2) {
      c = mix(c, dark, smoothstep(0.42, 0.7, u) * (1.0 - hunter * 0.55) * (1.0 - vKind.z) * 0.8);
      c = mix(c, vec3(0.55, 0.36, 0.1), smoothstep(0.4, 0.52, u) * smoothstep(0.35, 0.8, vKind.y));
      float hoof = smoothstep(mix(0.865, 0.88, hunter), mix(0.88, 1.05, hunter), u) * (1.0 - vKind.z) * (1.0 - smoothstep(0.3, 0.7, vKind.y));
      c = mix(c, mix(vec3(0.05, 0.043, 0.038), c * 0.55, hunter), hoof);
      skinGloss = hoof * 0.45 * (1.0 - hunter);
      skinFuzz = 1.0 - hoof;
    } else {
      c = mix(c, dark, smoothstep(0.55, 0.85, u) * 0.75);
    }
#ifndef FAR
    // Wet, sleek hide with fine scales for swimmers and the armoured.
    float scaly = max(vKind.z * 0.45, vKind.x * 0.5);
    if (scaly > 0.05 && m != 1) {
      vec2 g = vec2(vRest.z * 34.0, (vRest.y + abs(vRest.x) * 0.8) * 40.0);
      g.x += 0.5 * mod(floor(g.y), 2.0);
      vec2 f = fract(g) - 0.5;
      c *= 1.0 - scaly * 0.42 * smoothstep(0.3, 0.52, length(f * vec2(1.0, 0.9) + vec2(0.0, 0.08)));
    }
    skinGloss = max(skinGloss, vKind.z * 0.55);
    skinFuzz *= 1.0 - 0.8 * vKind.z;
#endif
    if (vWarn.a > 0.0) {
      // Warning colours: the whole coat turns vivid, crossed by black bands or spots.
      float bold = smoothstep(0.0, 0.6, vWarn.a);
#ifdef FAR
      float bar = smoothstep(-0.25, 0.25, sin((m == 3 ? u * 9.0 : m == 2 ? vRest.y * 16.0 : vRest.z * 15.0) + seed));
#else
      float bar;
      if (fract(gene * 3.0) < 0.5) {
        float w = m == 3 ? u * 17.0 : m == 2 ? mix(vRest.z * 19.0, vRest.y * 27.0, smoothstep(0.2, 0.32, u)) : vRest.z * 19.0;
        bar = smoothstep(-0.12, 0.12, sin(w + seed + 0.9 * cNoise(vRest * 7.0)));
      } else bar = smoothstep(0.4, 0.33, cCells(vec2(vRest.z - abs(vRest.x) * 0.8, vRest.y + abs(vRest.x) * 0.7) * 8.0 + seed).x);
#endif
      c = mix(c, vWarn.rgb * (0.9 + 0.2 * smoothstep(0.9, 0.2, v)), bold);
      c = mix(c, vec3(0.012, 0.01, 0.014), bold * bar * (m == 1 ? smoothstep(0.75, 0.5, u) : 1.0));
      if (m == 3) c = mix(c, vec3(0.03, 0.0, 0.01), bold * smoothstep(0.88, 0.95, u));
      skinGloss = max(skinGloss, bold * 0.45);
      skinFuzz *= 1.0 - 0.7 * bold;
    }
    if (vGlow.a > 0.0) {
      // Lanterns along the flanks and running lines up the neck, down the tail and legs.
#ifdef FAR
      skinGlow = 0.1 + 0.6 * smoothstep(0.3, 0.12, abs(v - 0.42));
#else
      vec2 e = cCells(vec2(vRest.z - abs(vRest.x) * 0.8, vRest.y + abs(vRest.x) * 0.7) * 8.5 + seed * 9.0);
      float r = mix(0.1, 0.25, vGlow.a);
      float dots = smoothstep(r, r * 0.6, e.x) + 0.12 * smoothstep(r * 1.9, r * 0.8, e.x);
      float line = m == 2 ? 0.0 : smoothstep(0.05, 0.02, abs(v - 0.45 - 0.05 * sin(vRest.z * 14.0)));
      skinGlow = max(dots * smoothstep(0.92, 0.7, v), line * smoothstep(0.25, 0.7, vGlow.a));
      if (m == 3) skinGlow = max(skinGlow, smoothstep(0.6, 1.0, u));
      if (m == 1) skinGlow *= smoothstep(0.8, 0.55, u);
      c *= 1.0 - 0.45 * vGlow.a * (1.0 - skinGlow); // a darker coat sets the lights off
#endif
      c = mix(c, vGlow.rgb * 0.8, min(1.0, skinGlow * (0.4 + vGlow.a)));
    }
  } else if (m == 4) {
    vec3 iris = mix(vec3(0.06, 0.035, 0.02), vec3(0.75, 0.46, 0.06), smoothstep(0.3, 0.8, max(hunter, vKind.y)));
    c = mix(vec3(0.012), iris, smoothstep(0.17, 0.2, u) * (1.0 - smoothstep(0.34, 0.4, u)));
    skinGloss = 1.0;
    skinFuzz = 0.0;
  } else if (m == 5) {
    c = mix(mix(coat, dark, smoothstep(0.55, 1.0, u) * 0.7), vec3(0.62, 0.36, 0.3) * (0.4 + 0.6 * coat), smoothstep(0.45, 0.25, v) * smoothstep(1.0, 0.75, u) * 0.75);
  } else if (m == 6) {
    c = mix(vec3(0.2, 0.145, 0.095), bone, smoothstep(0.1, 0.95, u));
#ifndef FAR
    c *= 0.86 + 0.14 * sin(u * 70.0) * smoothstep(0.75, 0.2, u);
#endif
    skinGloss = 0.35;
    skinFuzz = 0.0;
    skinGlow = smoothstep(0.55, 1.0, u) * 0.7;
  } else if (m == 7) {
    vec3 shell = mix(dark, bone * 0.62, 0.5);
    c = mix(shell * 0.45, shell * 1.25, smoothstep(0.0, 0.75, u));
#ifndef FAR
    c *= 0.85 + 0.3 * cNoise(vRest * 40.0);
#endif
    skinGloss = 0.3;
    skinFuzz = 0.1;
  } else if (m == 8) {
    c = mix(dark * 0.8, mix(dark, mark, 0.35), u);
    c *= 0.75 + 0.5 * step(0.5, fract(v * 24.0));
    if (vMore.y > 0.0) {
      // The sail: skin stretched thin between dark ribs, its colour deepening toward a bright rim.
      float low = min(coat.r, min(coat.g, coat.b));
      vec3 hue = (coat - low) / max(0.001, max(coat.r, max(coat.g, coat.b)) - low);
      vec3 web = mix(mix(coat, hue * 0.55, 0.45), mix(hue.brg, hue, 0.2) * 0.5 + 0.015, smoothstep(0.15, 0.75, u));
      if (vWarn.a > 0.0) web = mix(web, vWarn.rgb, smoothstep(0.0, 0.45, vWarn.a) * smoothstep(0.1, 0.5, u));
      float rib = smoothstep(0.2, 0.09, abs(fract(v * 13.0) - 0.5));
      web *= 1.0 - 0.75 * rib * (1.0 - 0.4 * u);
      web = mix(web, vec3(0.85, 0.75, 0.55), smoothstep(0.9, 0.97, u) * 0.7);
      c = mix(c, web, smoothstep(0.02, 0.15, vMore.y));
      skinGlow = max(rib * smoothstep(0.2, 0.9, u), smoothstep(0.86, 0.96, u));
      skinFuzz = 0.0;
    }
  } else if (m == 9) {
    // Wing: overlapping feathers, or skin stretched over long fingers.
    float quill = fract(u * 13.0 + v * 0.8);
    vec3 plume = mix(coat * 1.05, dark, smoothstep(0.35, 0.8, v) * 0.55 + smoothstep(0.55, 1.0, u) * 0.5);
    plume = mix(plume, pale, smoothstep(0.05, 0.0, abs(v - 0.42)) * 0.55);
    plume *= 1.0 - 0.45 * smoothstep(0.16, 0.0, quill) * smoothstep(0.3, 0.5, v);
#ifndef FAR
    vec2 cov = vec2(u * 26.0, v * 14.0);
    cov.x += 0.5 * mod(floor(cov.y), 2.0);
    plume *= 1.0 - 0.3 * smoothstep(0.32, 0.55, length(fract(cov) - vec2(0.5, 0.35))) * smoothstep(0.5, 0.36, v);
#endif
    float bone1 = smoothstep(0.16, 0.0, abs(fract(u * 5.0 - v * 0.5) - 0.5)) * smoothstep(0.03, 0.12, v);
    vec3 web = mix(mix(coat, vec3(0.42, 0.2, 0.14), 0.45) * 0.62, dark, max(bone1 * 0.8, smoothstep(0.14, 0.02, v)));
    c = mix(web, plume, vFeather);
    if (vWarn.a > 0.0) c = mix(c, mix(vWarn.rgb, vec3(0.012), step(0.45, fract(u * 5.0 + v * 0.6))), smoothstep(0.0, 0.6, vWarn.a) * 0.9);
    if (vGlow.a > 0.0) skinGlow = 0.8 * smoothstep(0.12, 0.05, abs(fract(u * 7.0) - 0.5)) * smoothstep(0.1, 0.03, abs(v - 0.6));
    skinFuzz = 0.5 * vFeather;
  } else {
    vec3 fin = mix(coat, dark, 0.35 + 0.4 * u) * (0.85 + 0.15 * sin(v * 60.0) * u);
    float quill = fract(v * 5.0);
    vec3 plume = mix(mix(coat, dark, 0.45), pale, smoothstep(0.86, 0.94, u)) * (1.0 - 0.4 * smoothstep(0.2, 0.0, quill));
    c = mix(fin, plume, smoothstep(0.2, 0.6, vKind.y));
    skinGloss = 0.5 * vKind.z;
  }
  return c * vSkin.w;
}`;

export interface CreatureUniforms {
  uLook: { value: THREE.Texture };
  uTime: { value: number };
}

/** One material per level of detail (they differ in vertex count and in how much is worth drawing). */
export function creatureMaterial(morphs: THREE.Texture, vertices: number, shared: CreatureUniforms, far: boolean, plain: boolean): THREE.Material {
  const mat = plain ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0 });
  mat.defines = { ...mat.defines, VERTICES: vertices, ...(far ? { FAR: '' } : {}) };
  mat.customProgramCacheKey = () => `creature:${GENE_TRAITS}`;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared, { uMorph: { value: morphs } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${POSE_GLSL}`)
      .replace('#include <beginnormal_vertex>', 'vec3 posed;\nvec3 objectNormal;\nposeCreature(posed, objectNormal);')
      .replace('#include <begin_vertex>', 'vec3 transformed = posed;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${SKIN_GLSL}`)
      .replace('#include <color_fragment>', 'diffuseColor.rgb = skin();')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.22, skinGloss);')
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  // Light catches the ends of the fur around the outline, and keeps animals readable after dark.
  vec3 toEye = normalize(vViewPosition);
  float edge = 1.0 - clamp(dot(normal, toEye), 0.0, 1.0);
  float sky = 0.0;
#if NUM_DIR_LIGHTS > 0
  for (int i = 0; i < NUM_DIR_LIGHTS; i++) sky += dot(directionalLights[i].color, vec3(0.11));
#endif
  sky = clamp(sky, 0.12, 0.8);
  vec3 tip = diffuseColor.rgb * 0.8 + 0.06;
  totalEmissiveRadiance += tip * pow(edge, 2.5) * skinFuzz * sky * 0.55 + diffuseColor.rgb * 0.035;
  // Daylight glows through a wing from its far side.
  if (vSkin.x > 8.5 && vSkin.x < 9.5) totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(1.25, 0.85, 0.7), vec3(0.9), vFeather) * sky * 0.6;
  // So it does through a sail.
  if (vMore.y > 0.0 && vSkin.x > 7.5 && vSkin.x < 8.5) totalEmissiveRadiance += diffuseColor.rgb * sky * 0.35 * smoothstep(0.02, 0.15, vMore.y);
  if (vGlow.a > 0.0) {
    // Living light: brightest after dark, a tint by day.
    float day = 0.0;
#if NUM_DIR_LIGHTS > 0
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) day += directionalLights[i].color.r;
#endif
    float dark = 1.0 - smoothstep(0.5, 1.9, day);
    float lit = min(1.0, skinGlow) * vGlow.a;
    totalEmissiveRadiance += (vGlow.rgb * lit + 0.05 * lit * lit) * mix(0.3, 2.3, dark) + vGlow.rgb * vGlow.a * dark * 0.07;
  }
  // The glint in the eye.
  if (vSkin.x > 3.5 && vSkin.x < 4.5) totalEmissiveRadiance += vec3(0.9) * smoothstep(0.93, 0.975, dot(normal, normalize(toEye + vec3(-0.35, 0.75, 0.0)))) * (0.25 + sky);
}`,
      );
  };
  return mat;
}

/** Soft dark patch under each animal, softer and wider the higher it flies; at night a glowing one lights the ground instead. */
export function shadowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    vertexShader: /* glsl */ `
attribute vec4 iPos;
attribute vec4 iBody; // half width, half length, ground slope along x and z
attribute vec4 iFade; // strength, then the colour of the light it sheds
varying vec2 vUv;
flat varying vec4 vFade;
void main() {
  vUv = position.xz;
  vFade = iFade;
  float c = cos(iPos.w);
  float s = sin(iPos.w);
  vec2 q = position.xz * iBody.xy;
  vec3 p = vec3(q.x * c + q.y * s, 0.0, -q.x * s + q.y * c);
  p.y = dot(p.xz, iBody.zw);
  gl_Position = projectionMatrix * viewMatrix * vec4(p + iPos.xyz, 1.0);
}`,
    fragmentShader: /* glsl */ `
varying vec2 vUv;
flat varying vec4 vFade;
void main() {
  float d = dot(vUv, vUv);
  if (d > 1.0) discard;
  gl_FragColor = vec4(vFade.yzw, vFade.x * (1.0 - d) * (1.0 - d * 0.5));
}`,
  });
}

/** Dust kicked up where animals fight, charge and dig: three soft puffs to an animal, rising and thinning, facing the viewer. */
export function dustMaterial(shared: CreatureUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { uTime: shared.uTime },
    vertexShader: /* glsl */ `
attribute vec4 iPos;  // place, own number
attribute vec4 iBody; // size, strength, daylight
uniform float uTime;
varying vec2 vUv;
flat varying vec3 vLook; // own number, strength, daylight
void main() {
  vUv = position.xz;
  vLook = vec3(iPos.w, iBody.y, iBody.z);
  vec3 right = vec3(viewMatrix[0].x, viewMatrix[1].x, viewMatrix[2].x);
  vec3 up = vec3(viewMatrix[0].y, viewMatrix[1].y, viewMatrix[2].y);
  vec3 p = iPos.xyz + vec3(0.0, 0.42 * iBody.x, 0.0) + (right * position.x + up * position.z * 0.62) * iBody.x * 1.15;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`,
    fragmentShader: /* glsl */ `
uniform float uTime;
varying vec2 vUv;
flat varying vec3 vLook;
void main() {
  float a = 0.0;
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float life = fract(uTime * (0.75 + 0.2 * fract(vLook.x * 7.0 + k * 0.3)) + vLook.x * 9.0 + k * 0.333);
    vec2 at = vec2((fract(vLook.x * 13.0 + k * 0.41) - 0.5) * (0.5 + life), -0.55 + 0.75 * life);
    float d = length(vUv - at) / (0.16 + 0.34 * life);
    a += (1.0 - smoothstep(0.2, 1.0, d)) * (1.0 - life) * smoothstep(0.0, 0.12, life);
  }
  a *= vLook.y * 0.75 * smoothstep(1.0, 0.8, max(abs(vUv.x), abs(vUv.y)));
  if (a < 0.01) discard;
  gl_FragColor = vec4(vec3(0.62, 0.52, 0.38) * mix(0.16, 0.95, vLook.z), a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}

/** Ripples and the trailing V behind anything swimming at the surface. */
export function wakeMaterial(shared: CreatureUniforms): THREE.Material {
  const mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uTime: shared.uTime });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 iPos;\nattribute vec4 iBody;\nvarying vec3 vWake;')
      .replace(
        '#include <begin_vertex>',
        `float c = cos(iPos.w);
float s = sin(iPos.w);
vec2 q = vec2(position.x, position.z) * iBody.x;
vWake = vec3(position.x, position.z, iBody.y);
vec3 transformed = vec3(q.x * c + q.y * s, 0.0, -q.x * s + q.y * c) + iPos.xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWake;\nuniform float uTime;')
      .replace(
        '#include <color_fragment>',
        `vec2 w = vWake.xy;
float back = -w.y; // distance behind the shoulders
float arm = abs(abs(w.x) - 0.17 - max(0.0, back) * 0.36) / (0.05 + 0.1 * max(0.0, back));
float vee = smoothstep(1.0, 0.0, arm) * smoothstep(-0.3, 0.1, back) * smoothstep(1.35, 0.1, back) * vWake.z * (0.7 + 0.3 * sin(back * 21.0 - uTime * 5.0));
float churn = smoothstep(0.24, 0.0, abs(w.x)) * smoothstep(0.3, 0.6, back) * smoothstep(1.7, 0.6, back) * (0.5 + 0.5 * sin(back * 17.0 + uTime * 7.0)) * vWake.z;
float r = length(w * vec2(1.3, 1.0));
float rings = smoothstep(0.75, 1.0, sin(r * 15.0 - uTime * 3.0)) * smoothstep(1.0, 0.35, r) * smoothstep(0.2, 0.4, r) * (1.0 - 0.6 * vWake.z);
diffuseColor = vec4(0.93, 0.97, 1.0, clamp(vee * 0.5 + churn * 0.3 + rings * 0.3, 0.0, 0.8));`,
      );
  };
  return mat;
}
