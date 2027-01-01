/**
 * The ground as drawn: textures made from the painted maps (see ground-maps.ts), and the surface
 * shader that turns them into grass, sand, rock and water.
 */
import * as THREE from 'three';
import { lavaGlow, type World } from '@genesis/engine';
import { type GroundData, type TerrainMesh } from './ground-maps.ts';
import { AIR_GLSL, tierDefine, type Air, type Tier } from './scenery.ts';
import type { SurfaceTextures } from './textures.ts';
import { GROUND_SPELLS, groundSpells, veilCode } from './vfx.ts';

export function terrainGeometry(m: Omit<TerrainMesh, 'heights'>): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
  geo.setIndex(new THREE.BufferAttribute(m.index, 1));
  geo.computeBoundingSphere();
  return geo;
}

/** `anisotropy` 1 marks low quality, which also makes do with the nearest mip: half the reads. */
function dataMap(data: Uint8Array<ArrayBuffer>, size: number, mips: boolean, anisotropy = 4): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = !mips ? THREE.LinearFilter : anisotropy > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
  t.generateMipmaps = mips;
  if (mips) t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/** What the shader reads about a world. */
export class GroundMaps {
  readonly uniforms = {
    tRelief: { value: null as THREE.Texture | null },
    tFresh: { value: null as THREE.Texture | null },
    tAlbedo: { value: null as THREE.Texture | null },
    tMat: { value: null as THREE.Texture | null },
    tMat2: { value: null as THREE.Texture | null },
    uSize: { value: 1 },
    uLava: { value: 0 },
    /** Spells over the ground (x, z, reach, strength) and what each one is; the places are shared with vfx.ts. */
    uSpell: { value: Array.from({ length: GROUND_SPELLS }, () => new THREE.Vector4(0, 0, 1, 0)) },
    uSpellKind: { value: new Array<number>(GROUND_SPELLS).fill(0) },
    uSpells: { value: 0 },
  };
  /** The sea's own map (see makeSea). */
  readonly sea: THREE.DataTexture;

  constructor(world: World, d: GroundData, tier: Tier) {
    const fine = tier === 'low' ? 1 : 4;
    const u = this.uniforms;
    u.uSize.value = world.size;
    u.tRelief.value = dataMap(d.relief, d.reliefSide, true, fine);
    u.tFresh.value = dataMap(d.fresh, d.freshSide, false);
    u.tAlbedo.value = dataMap(d.albedo, d.side, true, fine);
    u.tMat.value = dataMap(d.mat, d.side, true, fine);
    u.tMat2.value = dataMap(d.mat2, d.side, true, fine);
    this.sea = dataMap(d.sea, d.seaSide, false);
    const over = groundSpells(world);
    u.uSpells.value = over.length;
    u.uSpellKind.value = Array.from({ length: GROUND_SPELLS }, (_, i) => (over[i] ? veilCode(over[i]) : 0));
    u.uLava.value = lavaGlow(world);
  }

  /** Every texture, so they can be handed to the graphics card one at a time. */
  textures(): THREE.Texture[] {
    const u = this.uniforms;
    return [u.tRelief.value!, u.tFresh.value!, u.tAlbedo.value!, u.tMat.value!, u.tMat2.value!, this.sea];
  }

  dispose(): void {
    for (const t of this.textures()) t.dispose();
  }
}

// ---------------------------------------------------------------- shader ---
/** The ground's material. Low quality keeps the maps, the water and the light but skips the close-up layers. */
export function groundMaterial(air: Air, maps: GroundMaps, tier: Tier, tex: SurfaceTextures): THREE.Material {
  const mat = tier !== 'high' ? new THREE.MeshLambertMaterial() : new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  // Haze comes from the shared air instead.
  mat.fog = false;
  mat.defines = { ...(mat.defines ?? {}), TIER: tierDefine(tier) };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, air, maps.uniforms, { tNoise: { value: tex.noise }, tDetail: { value: tex.detail }, tWave: { value: tex.wave } });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_PARS}`)
      .replace('#include <color_fragment>', GROUND_SURFACE)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(gNormal, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += gEmis;')
      .replace('#include <aomap_fragment>', GROUND_LIGHT)
      .replace('#include <opaque_fragment>', GROUND_FINISH);
  };
  mat.customProgramCacheKey = () => `ground-${tier}`;
  return mat;
}

const GROUND_PARS = /* glsl */ `
uniform sampler2D tRelief;
uniform sampler2D tFresh;
uniform sampler2D tAlbedo;
uniform sampler2D tMat;
uniform sampler2D tMat2;
uniform sampler2D tNoise;
uniform sampler2D tDetail;
uniform sampler2D tWave;
uniform float uSize;
uniform float uLava;
uniform vec4 uSpell[${GROUND_SPELLS}];
uniform float uSpellKind[${GROUND_SPELLS}];
uniform int uSpells;
varying vec3 vWPos;
${AIR_GLSL}
vec3 gNormal;
vec3 gEmis;
float gRough;
float gWater;
float gOpen;
float gFoam;
float gIce;
float gSparkle;
float gShade;`;

const GROUND_SURFACE = /* glsl */ `
{
  vec3 wp = vWPos;
  vec2 gp = wp.xz;
  vec2 muv = (gp + 0.5) / uSize + 0.5;
#if TIER > 0
  vec4 nA = texture2D(tNoise, gp * 0.0131);
#endif
  // Height shears the lookup, or patterns would smear into streaks down a cliff.
  vec2 gq = gp + wp.y * vec2(0.62, 0.47);
  vec4 nB = texture2D(tNoise, gq * 0.071 + 0.37);
#if TIER == 0
  vec4 nA = nB;
#endif
  // Borders between kinds of ground wander instead of following the grid.
  vec2 wander = ((nB.rg - 0.5) * 3.4 + (nA.gr - 0.5) * 5.0) / uSize;
  vec4 alb = texture2D(tAlbedo, muv + wander);
  vec4 m1 = texture2D(tMat, muv + wander);
  vec4 m2 = texture2D(tMat2, muv + wander);
  vec4 relief = texture2D(tRelief, muv);
  vec3 base = alb.rgb * alb.rgb;
  gOpen = relief.b;
  vec3 N = vec3(relief.r * 2.0 - 1.0, 0.0, relief.g * 2.0 - 1.0);
  N.y = sqrt(max(0.02, 1.0 - dot(N.xz, N.xz)));
  float steep = 1.0 - N.y;
  float dist = length(cameraPosition - wp);
  float sand = m1.r;
  float rock = clamp(m1.g * 1.15 + smoothstep(0.26, 0.5, steep + (nB.g - 0.5) * 0.18) * (1.0 - m2.r * 0.35), 0.0, 1.0);
  float basalt = m1.b;
  float snow = m1.a;
  // Spells passing over: snow under a blizzard, plants gone brown, bleached ground, flowers.
  float blight = 0.0;
  float bleach = 0.0;
  float bloom = 0.0;
  for (int i = 0; i < ${GROUND_SPELLS}; i++) {
    if (i >= uSpells) break;
    vec4 s = uSpell[i];
    float e = smoothstep(1.0, 0.74, length(gp - s.xy) / s.z + (nA.r - 0.5) * 0.45) * min(1.0, s.w * 1.15);
    float kind = uSpellKind[i];
    if (kind < 1.5) snow = max(snow, e * 0.95);
    else if (kind > 2.5 && kind < 3.5) blight = max(blight, e);
    else if (kind > 3.5 && kind < 4.5) bleach = max(bleach, e);
    else if (kind > 4.5 && kind < 5.5) bloom = max(bloom, e);
  }
  float land = smoothstep(-0.1, 0.15, wp.y);
  gRough = 0.96;
  gEmis = vec3(0.0);
  gFoam = 0.0;
  gIce = 0.0;
  gSparkle = 0.0;
  vec2 bump = vec2(0.0);

  // Broad mottling, so no field is one flat colour from afar.
  float mott = nA.r * 0.6 + nB.r * 0.4;
  vec3 tone = mix(vec3(0.72, 0.76, 0.74), vec3(1.26, 1.22, 1.16), mott);
#if TIER > 0
  // From afar these layers are finer than a pixel: fade to their middling values, and past that do not read them at all.
  float close = smoothstep(420.0, 60.0, dist);
  float seen = smoothstep(640.0, 420.0, dist);
  vec4 fineN = vec4(0.5);
  vec4 turf = vec4(0.5);
  if (seen > 0.0) {
    fineN = mix(fineN, texture2D(tNoise, gq * 0.29), seen);
    turf = mix(turf, texture2D(tDetail, gq * 0.165), seen);
  }
  // Turf: darker roots between lighter tufts.
  float tuft = mix(0.5, 1.0 - fineN.b, 0.55 + 0.45 * close);
  vec3 grassTone = mix(vec3(0.62, 0.70, 0.60), vec3(1.30, 1.24, 1.02), tuft * 0.6 + fineN.g * 0.45);
  tone *= mix(vec3(1.0), grassTone, m2.r);
  // Forest floor: litter and shade, broken by moss.
  vec3 litter = mix(vec3(0.55, 0.47, 0.40), vec3(1.12, 1.10, 0.90), smoothstep(0.25, 0.8, fineN.r));
  tone *= mix(vec3(1.0), litter, m2.g * 0.8);
  bump += (turf.rg - 0.5) * (0.35 + 0.75 * m2.r + 0.5 * m2.g) * (1.0 - sand * 0.6);
  // Wind ripples on open sand.
  float dune = nA.g * 7.0 + dot(gp, vec2(0.86, 0.5)) * 1.9;
  bump += vec2(0.86, 0.5) * cos(dune) * 0.20 * sand * close * land * (1.0 - rock);
  tone *= mix(1.0, 0.94 + 0.12 * fineN.g, sand);
#endif
#if TIER > 0
  // Ground nothing covers yet is a patchwork of grit, silt and pale crust.
  float bare = (1.0 - m2.r) * (1.0 - m2.g) * land * (1.0 - m2.b);
  tone *= mix(vec3(1.0), mix(vec3(0.66, 0.64, 0.64), vec3(1.16, 1.12, 1.04), smoothstep(0.36, 0.62, nA.b * 0.55 + fineN.r * 0.45)), bare * 0.75);
  bump += (turf.ba - 0.5) * 0.7 * bare * (1.0 - sand * 0.5);
#endif
  base *= tone;
  if (blight + bleach + bloom > 0.0) {
    float growth = clamp(m2.r + m2.g, 0.0, 1.0);
    base = mix(base, mix(vec3(0.085, 0.045, 0.020), vec3(0.26, 0.165, 0.07), nB.g) * mix(0.8, 1.2, mott), blight * growth * (0.55 + 0.45 * smoothstep(0.25, 0.6, nB.r)));
    base = mix(base, vec3(0.62, 0.50, 0.30) * mix(0.85, 1.15, mott), bleach * 0.5 * land);
    if (bloom > 0.0) {
      // Drifts of one colour running into the next, each made of separate heads of flower.
      vec4 heads = texture2D(tNoise, gp * 0.23);
      float drift = nA.b;
      vec3 petal = drift < 0.42 ? vec3(0.86, 0.13, 0.34) : drift < 0.52 ? vec3(0.95, 0.70, 0.80) : drift < 0.62 ? vec3(0.95, 0.52, 0.04) : vec3(0.42, 0.18, 0.82);
      float patchy = smoothstep(0.34, 0.56, nB.g * 0.6 + nA.r * 0.4);
      base = mix(base, petal, bloom * patchy * (0.35 + 0.6 * smoothstep(0.42, 0.58, heads.g)) * smoothstep(0.02, 0.3, growth) * (1.0 - rock) * (1.0 - smoothstep(0.1, 0.4, snow)));
    }
  }

  // Bare rock: beds of harder and softer stone in the cliffs, cracked and weathered.
  if (rock > 0.01 || m2.b > 0.01) {
    float bed = wp.y + (nA.r - 0.5) * 9.0 + (nB.r - 0.5) * 2.0;
    float strata = texture2D(tNoise, vec2(bed * 0.021, 0.21 + nA.g * 0.02)).g;
#if TIER > 0
    float fineBed = texture2D(tNoise, vec2(bed * 0.093, 0.71)).r;
#else
    float fineBed = strata;
#endif
    vec3 stone = mix(vec3(0.60, 0.57, 0.55), vec3(1.34, 1.28, 1.18), strata * 0.65 + fineBed * 0.35);
#if TIER > 0
    // Seen from the side, a cliff needs its texture laid down its face, not from above.
    if (seen > 0.0) {
    vec3 tw = pow(abs(N), vec3(3.0));
    tw /= tw.x + tw.y + tw.z;
    vec2 px = wp.zy * vec2(0.030, 0.062);
    vec2 pz = wp.xy * vec2(0.030, 0.062);
    vec4 rk = texture2D(tNoise, gp * 0.041) * tw.y + texture2D(tNoise, px) * tw.x + texture2D(tNoise, pz) * tw.z;
    vec4 rn = texture2D(tDetail, gp * 0.052) * tw.y + texture2D(tDetail, px * 1.3) * tw.x + texture2D(tDetail, pz * 1.3) * tw.z;
    // Fissures open only here and there, so the face does not read as a net.
    stone *= mix(1.0, mix(1.0, 0.55 + 0.45 * smoothstep(0.0, 0.16, rk.a), smoothstep(0.45, 0.7, rk.r)) * (0.68 + 0.64 * rk.g), seen);
    bump = mix(bump, (rn.ba - 0.5) * 2.1 * seen, max(rock, m2.b * 0.8));
    }
#endif
    vec3 rockCol = mix(vec3(0.255, 0.235, 0.205), base, 0.35) * stone;
    base = mix(base, rockCol, rock * (1.0 - m2.b * 0.7) * mix(0.55, 1.0, land));
    // Badlands: the same beds, but painted.
    vec3 painted = mix(vec3(0.42, 0.135, 0.065), vec3(0.62, 0.34, 0.17), smoothstep(0.25, 0.7, strata));
    painted = mix(painted, vec3(0.70, 0.55, 0.38), smoothstep(0.62, 0.8, fineBed));
    painted = mix(painted, vec3(0.24, 0.09, 0.07), smoothstep(0.34, 0.2, fineBed));
    base = mix(base, painted * (0.75 + 0.5 * mott), m2.b * 0.85);
    gRough = mix(gRough, 0.86, rock);
  }

  // Volcanic rock: near black, blistered, with a dull sheen.
  if (basalt > 0.01) {
    vec4 bn = texture2D(tNoise, gq * 0.085 + 0.11);
    base *= mix(1.0, 0.42 + 0.95 * bn.g * (0.72 + 0.28 * smoothstep(0.0, 0.25, bn.a)), basalt);
#if TIER > 0
    bump = mix(bump, (texture2D(tDetail, gq * 0.085 + 0.11).ba - 0.5) * 2.4, basalt);
#endif
    gRough = mix(gRough, 0.7, basalt);
  }

  // Heat: below a half it is burning ground, above it is molten rock.
  float heat = m2.a;
  if (heat > 0.02) {
    vec2 downhill = N.xz / max(length(N.xz), 0.05);
    float hot = smoothstep(0.42, 0.95, heat) * max(uLava, step(0.96, heat) * 0.5);
    float slide = uTime * 0.05;
    float ca = fract(slide);
    float cb = fract(slide + 0.5);
    vec4 fa = texture2D(tNoise, gp * 0.075 - downhill * ca * 0.22);
    vec4 fb = texture2D(tNoise, gp * 0.075 + 0.43 - downhill * cb * 0.22);
    vec4 fl = mix(fa, fb, abs(ca * 2.0 - 1.0));
    float crust = smoothstep(0.10, 0.62, fl.a) * (0.5 + 0.7 * fl.g);
    float melt = clamp(hot * 1.5 - crust * (1.25 - hot * 0.55), 0.0, 1.0);
    gEmis += (vec3(1.0, 0.075, 0.004) * melt * 3.4 + vec3(1.0, 0.42, 0.06) * melt * melt * melt * 3.6);
    gEmis += vec3(0.55, 0.045, 0.004) * hot * 0.35;
    float ember = smoothstep(0.12, 0.42, heat) * (1.0 - smoothstep(0.45, 0.6, heat));
    vec4 en = texture2D(tNoise, gp * 0.21 + vec2(0.0, uTime * 0.010));
    gEmis += vec3(1.0, 0.16, 0.015) * ember * (0.25 + 2.6 * smoothstep(0.35, 0.0, en.a) * (0.6 + 0.4 * sin(uTime * 3.0 + en.r * 40.0)));
    base *= 1.0 - 0.8 * smoothstep(0.1, 0.5, heat);
  }

  // Snow settles on level ground first and slides off cliffs.
  float lie = snow * 1.5 - (1.0 - snow) * (nB.g * 0.9 + 0.1) - smoothstep(0.13, 0.42, steep + (nB.g - 0.5) * 0.12) * 1.25 + (gOpen < 0.7 ? 0.12 : 0.0);
  lie = smoothstep(0.0, 0.28, lie) * land;
  if (lie > 0.0) {
    base = mix(base, mix(vec3(0.36, 0.47, 0.64), vec3(0.66, 0.71, 0.77), smoothstep(0.55, 0.85, gOpen + (nB.r - 0.5) * 0.12)), lie);
    bump = mix(bump, (texture2D(tDetail, gp * 0.021).rg - 0.5) * 0.8, lie);
    gRough = mix(gRough, 0.55, lie);
    gSparkle = lie;
  }

  // Shoreline: sand darkened by the last wave, and a strip of wrack above it.
  if (wp.y < 4.0) {
    float wash = 0.35 + 0.35 * sin(uTime * 0.75 + nA.g * 14.0);
    float wet = smoothstep(1.3 + wash, 0.15, wp.y + (nB.r - 0.5) * 1.2);
    base *= mix(1.0, 0.50, wet * land);
    gRough = mix(gRough, 0.32, wet * land * (1.0 - rock * 0.5));
    base *= 1.0 - 0.18 * land * smoothstep(0.35, 0.0, abs(wp.y - 2.1 - nB.g * 1.2)) * step(0.5, fract(nB.b * 7.0));
  }
  // Under the sea: colour drains away with depth, red first, and sunlight dances on the bottom.
  if (wp.y < 0.0) {
    float depth = -wp.y;
    float weed = m2.g;
#if TIER > 0
    vec4 sw = texture2D(tNoise, gp * 0.23 + vec2(sin(uTime * 0.5 + gp.y * 0.12) * 0.012, 0.0));
#else
    vec4 sw = nB;
#endif
    base *= mix(vec3(1.0), mix(vec3(0.25, 0.40, 0.18), vec3(1.25, 1.35, 0.75), sw.g), weed * 0.9);
    base = mix(base, base * (0.55 + 0.9 * sw.b), rock);
    float cau = texture2D(tWave, gp * 0.055 + vec2(uTime * 0.010, 0.0)).a;
#if TIER > 0
    cau *= texture2D(tWave, gp.yx * 0.049 - vec2(uTime * 0.012, uTime * 0.005)).a;
#else
    cau *= cau;
#endif
    base *= exp(-depth * vec3(0.23, 0.052, 0.040)) * (0.82 + 2.4 * cau * exp(-depth * 0.16) * uDay);
    gRough = 1.0;
    bump *= 0.5;
  }

  // Fresh water, drawn from the smooth map rather than the mesh.
  vec4 fw = texture2D(tFresh, muv);
  float bank = (fw.r - 0.5) * 8.0 + (nB.g - 0.5) * (0.35 + 1.5 * smoothstep(0.25, 0.7, steep));
  gWater = smoothstep(-0.12, 0.22, bank) * smoothstep(-0.6, 0.05, wp.y);
  float damp = smoothstep(-2.4, -0.1, bank) * (1.0 - gWater) * land;
  base *= 1.0 - 0.32 * damp * damp * (1.0 - lie);
  gRough = mix(gRough, 0.45, damp * 0.8 * (1.0 - lie));
  if (gWater > 0.001) {
    vec2 flow = (fw.gb * 255.0 - 128.0) / 127.0;
    float run = clamp(length(flow), 0.0, 1.0);
    float fall = fw.a * run;
    // Two copies of the ripple pattern carried downstream in turn hide the reset.
    float ca = fract(uTime * 0.38);
    float cb = fract(uTime * 0.38 + 0.5);
    float speed = 1.6 + 5.0 * fall;
    vec4 ra = texture2D(tWave, (gp - flow * ca * speed) * 0.115);
    vec4 rb = texture2D(tWave, (gp - flow * cb * speed) * 0.115 + 0.37);
    vec4 rip = mix(ra, rb, abs(ca * 2.0 - 1.0));
    vec2 still = texture2D(tWave, gp * 0.045 + uTime * vec2(0.006, 0.004)).xy - 0.5;
    vec2 tilt = mix(still * 0.05, (rip.xy - 0.5) * (0.20 + 0.5 * fall), run);
    float deep = mix(clamp(0.25 + fw.a * 1.3, 0.0, 1.0) * smoothstep(0.0, 2.6, bank), 0.35 * smoothstep(0.0, 1.3, bank), run);
    vec3 bed = mix(vec3(0.075, 0.175, 0.150), vec3(0.006, 0.070, 0.125), deep);
    bed = mix(bed, base * 0.5, smoothstep(0.9, 0.0, bank) * 0.55);
    float froth = run * smoothstep(0.12, 0.6, fall) * smoothstep(0.38, 0.8, rip.a + fall * 0.35);
    froth = max(froth, run * smoothstep(0.02, 0.2, fall) * smoothstep(0.35, 0.05, bank) * smoothstep(0.55, 0.85, rip.a) * 0.5);
    gFoam = froth * gWater;
    // Frozen over: grey-blue, cracked, dusted with snow.
    gIce = smoothstep(0.12, 0.45, snow + (nB.r - 0.5) * 0.25) * (1.0 - smoothstep(0.35, 0.7, fall));
    vec3 ice = mix(vec3(0.42, 0.58, 0.66), vec3(0.80, 0.87, 0.92), smoothstep(0.35, 0.75, nB.r + snow * 0.3)) * (0.85 + 0.15 * smoothstep(0.0, 0.12, nA.a));
    base = mix(base, mix(mix(bed, vec3(0.78, 0.84, 0.86), froth), ice, gIce), gWater);
    N = normalize(mix(N, vec3(tilt.x, 1.0, tilt.y) + vec3(N.x, 0.0, N.z) * run * 0.6, gWater * (1.0 - gIce)));
    bump *= 1.0 - gWater;
    gRough = mix(gRough, mix(0.9, 0.35, gIce), gWater);
  }
#if TIER == 0
  bump = vec2(0.0);
#endif
  float soft = mix(0.45, 1.0, smoothstep(700.0, 90.0, dist));
  gNormal = normalize(N + vec3(bump.x, 0.0, bump.y) * soft);
  diffuseColor.rgb = base;
}`;

const GROUND_LIGHT = /* glsl */ `
{
  float open = mix(1.0, clamp(gOpen * 1.35, 0.25, 1.15), 1.0 - gWater);
  float shade = gShade = cloudShade(vWPos.xz);
  reflectedLight.directDiffuse *= shade * mix(1.0, open, 0.35);
  reflectedLight.indirectDiffuse *= open * mix(0.85, 1.0, shade);
#ifdef STANDARD
  reflectedLight.directSpecular *= shade * open;
#endif
}`;

const GROUND_FINISH = /* glsl */ `
{
  vec3 to = cameraPosition - vWPos;
  float dist = length(to);
  vec3 view = to / dist;
  float shade = gShade;
  if (gWater > 0.001) {
    float open = gWater * (1.0 - gIce) * (1.0 - gFoam * 0.85);
    float fres = 0.10 + 0.90 * pow(1.0 - max(dot(gNormal, view), 0.0), 4.0) * 0.9;
    vec3 r = reflect(-view, gNormal);
    r.y = abs(r.y) + 0.03;
    vec3 lamp = uDay > 0.03 ? uSunDir : uMoonDir;
    float nh = max(dot(gNormal, normalize(lamp + view)), 0.0);
    outgoingLight = mix(outgoingLight, airColor(normalize(r)) * mix(0.8, 1.0, shade), fres * open);
    outgoingLight += (uDay > 0.03 ? uSunCol * uDay : vec3(0.16, 0.20, 0.34)) * (pow(nh, 420.0) * 5.0 + pow(nh, 50.0) * 0.10) * open * shade;
  }
#if TIER > 0
  if (gSparkle > 0.3 && uDay > 0.1) {
    // Single crystals catching the sun, only near enough to see.
    vec3 g = texture2D(tNoise, vWPos.xz * 0.9 + view.xz * 0.35).rgb;
    float glint = smoothstep(0.80, 0.97, g.g * 0.62 + g.r * 0.42) * smoothstep(260.0, 40.0, dist);
    outgoingLight += uSunCol * glint * gSparkle * shade * uDay * 0.9;
  }
#endif
  outgoingLight += diffuseColor.rgb * vec3(0.7, 0.8, 1.0) * flashAt(vWPos) * 1.6;
  outgoingLight = throughAir(outgoingLight, vWPos);
}
#include <opaque_fragment>`;
