/**
 * Scenery: the air and the sea. One set of light and weather values is shared by the sky, the
 * water, the ground and the clouds, so they always agree. All of it is drawing only; none of
 * it reads or changes the world.
 */
import * as THREE from 'three';
import type { SurfaceTextures } from './textures.ts';

export type Tier = 'low' | 'medium' | 'high';
export const tierDefine = (t: Tier): number => (t === 'low' ? 0 : t === 'medium' ? 1 : 2);

// ------------------------------------------------------------ atmosphere ---
/** Light and air, updated once per frame and read by every outdoor shader. */
export function makeAir() {
  const empty = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType);
  empty.needsUpdate = true;
  return {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(0xfff2d6) },
    uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
    uMoonPhase: { value: 0.5 },
    uTop: { value: new THREE.Color(0x3f7fd0) },
    uHorizon: { value: new THREE.Color(0xa9d0f0) },
    /** Sunset and sunrise colour, added low in the sky on the sun's side. */
    uGlow: { value: new THREE.Color(0) },
    uDay: { value: 1 },
    uAurora: { value: 0 },
    uFogDensity: { value: 0.0005 },
    /** Where cloud stands over the ground (one channel), and how it is laid over the world. */
    uCloudMap: { value: empty as THREE.Texture },
    uCloudSpan: { value: 1 },
    uCloudShift: { value: new THREE.Vector2() },
    uCloudDark: { value: 0 },
    /** Lightning: position and brightness. */
    uFlash: { value: new THREE.Vector4(0, 0, 0, 0) },
  };
}
export type Air = ReturnType<typeof makeAir>;

export const AIR_GLSL = /* glsl */ `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uMoonDir;
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uGlow;
uniform float uDay;
uniform float uFogDensity;
uniform sampler2D uCloudMap;
uniform float uCloudSpan;
uniform vec2 uCloudShift;
uniform float uCloudDark;
uniform vec4 uFlash;
/** The clear sky in a direction, without discs, stars or cloud. */
vec3 airColor(vec3 d) {
  float up = max(d.y, 0.0);
  vec3 col = mix(uHorizon, uTop, 1.0 - exp(-up * 3.4));
  vec2 flatD = d.xz / max(length(d.xz), 1e-4);
  float side = dot(flatD, uSunDir.xz / max(length(uSunDir.xz), 1e-4)) * 0.5 + 0.5;
  // Warm light hugs the horizon under the sun; a faint pink belt stands opposite.
  col += uGlow * (exp(-up * 7.0) * (0.10 + 0.9 * side * side * side) + exp(-up * 2.6) * side * side * 0.28);
  float s = max(dot(d, uSunDir), 0.0);
  col += uSunCol * (pow(s, 10.0) * 0.07 + pow(s, 90.0) * 0.22) * uDay;
  return col;
}
/** Distance haze takes the colour of the sky behind it. */
vec3 throughAir(vec3 col, vec3 wpos) {
  vec3 to = wpos - cameraPosition;
  float dist = length(to);
  // Air thins with height, so peaks stand clear above the haze.
  float thick = uFogDensity * dist * mix(1.0, 0.62, clamp(wpos.y / 160.0, 0.0, 1.0));
  float f = 1.0 - exp(-thick * thick);
  to /= max(dist, 1e-3);
#if TIER == 0
  float side = dot(to.xz, uSunDir.xz) * 0.5 + 0.5;
  return mix(col, uHorizon + uGlow * side * side * 0.7, f);
#else
  return mix(col, airColor(normalize(vec3(to.x, 0.015, to.z))), f);
#endif
}
float cloudShade(vec2 xz) {
  return 1.0 - uCloudDark * texture2D(uCloudMap, (xz + uCloudShift) / uCloudSpan + 0.5).r;
}
float flashAt(vec3 p) {
  vec3 d = p - uFlash.xyz;
  return uFlash.w / (1.0 + dot(d, d) * 0.0006);
}`;

// ------------------------------------------------------------------- sky ---
/** A dome around the camera: sky, sun and moon, stars, high thin cloud and, on cold dark nights, the aurora. */
export function makeSky(air: Air, tier: Tier, tex: SurfaceTextures): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...air, tNoise: { value: tex.noise } },
    defines: { TIER: tierDefine(tier) },
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: /* glsl */ `
uniform sampler2D tNoise;
uniform float uMoonPhase;
uniform float uAurora;
varying vec3 vDir;
${AIR_GLSL}
float h21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = airColor(d);
  float night = 1.0 - uDay;
  float s = dot(d, uSunDir);
  col += uSunCol * smoothstep(0.99955, 0.99975, s) * 14.0 * smoothstep(-0.05, 0.02, uSunDir.y);
  if (night > 0.02 && d.y > -0.05) {
    // Stars on a cube around the viewer: even density, no pinch overhead.
    vec3 a = abs(d);
    vec2 sp = (a.y >= a.x && a.y >= a.z) ? d.xz / a.y : (a.x >= a.z ? d.yz / a.x + 3.0 : d.xy / a.z + 7.0);
    sp *= 70.0;
    vec2 cell = floor(sp);
    float r = h21(cell);
    vec2 at = fract(sp) - 0.5 - (vec2(h21(cell + 5.0), h21(cell + 9.0)) - 0.5) * 0.7;
    float mag = max(0.0, r - 0.86) / 0.14;
    float twinkle = 0.75 + 0.25 * sin(uTime * 1.7 + r * 900.0);
    float star = mag * mag * mag * smoothstep(0.13, 0.0, length(at)) * twinkle;
    float veil = smoothstep(0.0, 0.25, d.y) * night * night;
    col += mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.86, 0.7), h21(cell + 2.0)) * star * 1.8 * veil;
    // The milky way: a band of faint, broken light.
    float across = dot(d, normalize(vec3(0.55, 0.35, -0.6))) * 3.6;
    float band = exp(-across * across);
    col += vec3(0.10, 0.12, 0.19) * band * texture2D(tNoise, sp * 0.004).r * 0.55 * veil;
    // The moon, lit from one side according to its phase.
    vec3 mx = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
    vec3 my = cross(uMoonDir, mx);
    float m = dot(d, uMoonDir);
    vec2 q = vec2(dot(d, mx), dot(d, my)) / 0.032;
    float r2 = dot(q, q);
    if (m > 0.0 && r2 < 1.0) {
      float z = sqrt(1.0 - r2);
      float ph = (uMoonPhase - 0.5) * 6.2832;
      float lit = smoothstep(-0.05, 0.2, q.x * sin(ph) + z * cos(ph));
      float mare = 0.72 + 0.5 * texture2D(tNoise, q * 0.09 + 0.3).r;
      col = mix(col, vec3(0.95, 0.96, 1.0) * mare * (0.05 + 1.7 * lit), smoothstep(1.0, 0.9, r2) * night);
    }
    float full = 0.5 - 0.5 * cos(uMoonPhase * 6.2832);
    col += vec3(0.5, 0.6, 0.9) * (pow(max(m, 0.0), 400.0) * 0.35 + pow(max(m, 0.0), 24.0) * 0.05) * night * full;
  }
#if TIER > 0
  if (uAurora > 0.01 && d.y > 0.0) {
    // Curtains over the northern horizon, folded by noise and drifting slowly.
    float north = smoothstep(0.1, -0.75, d.z);
    float az = d.x / max(0.15, -d.z + 0.35);
    vec3 glow = vec3(0.0);
    for (int k = 0; k < 3; k++) {
      float fk = float(k);
      float fold = texture2D(tNoise, vec2(az * 0.10 + fk * 0.31 + uTime * 0.0016, 0.13 + fk * 0.27)).r;
      float base = 0.10 + fk * 0.075 + (fold - 0.5) * 0.30;
      float rise = d.y - base;
      float rays = 0.55 + 0.9 * texture2D(tNoise, vec2(az * 0.85 + fold * 1.4 - uTime * 0.004, fk * 0.4)).g;
      float body = smoothstep(0.0, 0.025, rise) * exp(-max(rise, 0.0) * 8.5);
      glow += mix(vec3(0.10, 0.95, 0.45), vec3(0.45, 0.22, 0.85), clamp(rise * 5.0, 0.0, 1.0)) * body * rays * rays;
    }
    col += glow * north * uAurora * 0.34;
  }
#endif
  // High, thin cloud, lit pink at dawn and dusk.
  if (d.y > 0.02) {
    vec2 cp = d.xz / (d.y + 0.22);
    float c = texture2D(tNoise, cp * vec2(0.055, 0.12) + vec2(uTime * 0.0006, 0.0)).r;
    c = c * 0.65 + texture2D(tNoise, cp * vec2(0.21, 0.36) + c * 0.12 - vec2(uTime * 0.0011, 0.0)).r * 0.35;
    float cloud = smoothstep(0.52, 0.86, c) * smoothstep(0.02, 0.22, d.y);
    vec3 lit = mix(uHorizon, vec3(1.0), 0.45 * uDay) + uGlow * 0.55;
    col = mix(col, lit, cloud * mix(0.12, 0.55, uDay));
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

// ------------------------------------------------------------------- sea ---
export interface Sea {
  mesh: THREE.Mesh;
  /** What shows through the clear edge of the sea where the floor is too deep to draw. */
  deep: THREE.Mesh;
  uniforms: {
    uSeaMap: { value: THREE.Texture | null };
    uSize: { value: number };
  };
}

/** How far above or below sea level the stored depth reaches (in scene units). */
export const DEPTH_RANGE = 24;
/** Water this deep hides the floor completely, which is then neither drawn nor blended. */
export const OPAQUE_DEPTH = 21;
/** How far out from the shore the stored distance reaches (in cells). */
export const SHORE_RANGE = 32;

/**
 * The sea: chop at several scales, the real sky reflected more strongly at glancing angles, sun
 * glitter, water that clears over the shallows, swell that breaks along the shore, and floes
 * where the water is cold enough to freeze.
 * The map holds r: seabed height around sea level, g: distance to shore, b: ice.
 */
export function makeSea(air: Air, tier: Tier, tex: SurfaceTextures): Sea {
  const own = {
    uSeaMap: { value: null as THREE.Texture | null },
    uSize: { value: 1 },
    tWave: { value: tex.wave },
    tNoise: { value: tex.noise },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...air, ...own },
    defines: { TIER: tierDefine(tier) },
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: /* glsl */ `
uniform sampler2D uSeaMap;
uniform sampler2D tWave;
uniform sampler2D tNoise;
uniform float uSize;
varying vec3 vWorld;
${AIR_GLSL}
void main() {
  vec2 p = vWorld.xz;
  vec2 uv = (p + 0.5) / uSize + 0.5;
  vec4 map = texture2D(uSeaMap, uv);
  // Beyond the simulated map the open ocean simply goes on.
  vec2 rim = min(uv, 1.0 - uv);
  float inside = smoothstep(0.0, 0.03, min(rim.x, rim.y));
  float depth = mix(${DEPTH_RANGE.toFixed(1)}, (0.5 - map.r) * ${(DEPTH_RANGE * 2).toFixed(1)}, inside);
  if (depth < -0.35) discard;
  float shore = mix(${SHORE_RANGE.toFixed(1)}, map.g * ${SHORE_RANGE.toFixed(1)}, inside);
  vec3 to = cameraPosition - vWorld;
  float dist = length(to);
  vec3 view = to / dist;

  // Wind roughens some stretches of water and leaves others slick.
#if TIER > 0
  vec4 patchy = texture2D(tNoise, p * 0.00095 + vec2(uTime * 0.0004, 0.0));
#else
  vec4 patchy = vec4(0.5);
#endif
  // Bend the coordinates a little so the repeating wave pattern never lines up with itself.
  vec2 q = p + vec2(sin(p.y * 0.0113) + 0.6 * sin(p.y * 0.0271 + p.x * 0.009), sin(p.x * 0.0127 + 1.3) + 0.6 * sin(p.x * 0.0243 - p.y * 0.008)) * 11.0;
  float rough = 0.55 + 0.75 * smoothstep(0.3, 0.75, patchy.r);
  #if TIER > 0
  vec2 far = texture2D(tWave, q * 0.0085 + vec2(uTime * 0.0042, uTime * 0.0021)).xy + texture2D(tWave, vec2(q.x * 0.35 - q.y * 0.94, q.y * 0.35 + q.x * 0.94) * 0.0047 + vec2(uTime * 0.0021, 0.0)).xy - 1.0;
#else
  vec2 far = texture2D(tWave, q * 0.0085 + vec2(uTime * 0.0042, uTime * 0.0021)).xy * 1.5 - 0.75;
#endif
  vec4 w1 = texture2D(tWave, vec2(q.x * 0.8 + q.y * 0.6, q.y * 0.8 - q.x * 0.6) * 0.031 + vec2(-uTime * 0.011, uTime * 0.007));
  // Beyond a few hundred units single waves would only read as scratches.
  float calmFar = 1.0 - 0.92 * smoothstep(120.0, 800.0, dist);
  vec2 slope = far * 0.075 * (1.0 - 0.7 * smoothstep(250.0, 1700.0, dist)) + (w1.xy - 0.5) * 0.17 * calmFar;
#if TIER > 0
  vec4 w2 = texture2D(tWave, vec2(p.x * 0.6 - p.y * 0.8, p.y * 0.6 + p.x * 0.8) * 0.093 + vec2(uTime * 0.026, uTime * 0.015));
  slope += (w2.xy - 0.5) * 0.19 * calmFar;
#endif
  float calm = smoothstep(0.0, 5.0, shore);
  slope *= rough * (0.45 + 0.55 * calm);
  vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
  float shade = cloudShade(p);
  float light = 0.05 + 0.95 * uDay;

  // What the water itself scatters back: turquoise where shallow, ink where deep.
  float clear = exp(-max(depth, 0.0) * 0.16);
  vec3 body = mix(vec3(0.005, 0.048, 0.105), vec3(0.02, 0.27, 0.29), clear);
  body = mix(body, vec3(0.010, 0.085, 0.15), 0.6 * patchy.g * (1.0 - clear));
  // Light passing through the crests.
  body += vec3(0.0, 0.05, 0.05) * w1.b * calm * max(0.0, uSunDir.y);
  body *= light * mix(0.55, 1.0, shade) * mix(vec3(1.0), uSunCol, 0.35);
  body += mix(vec3(0.005, 0.014, 0.034), vec3(0.012, 0.046, 0.062), clear) * (1.0 - uDay);

  // Far waves are smaller than a pixel: flatten them and spread their glitter instead.
  float grazing = 1.0 - max(dot(n, view), 0.0);
  float fres = 0.02 + 0.98 * pow(grazing, 5.0) * 0.72;
  vec3 refl = reflect(-view, n);
  refl.y = abs(refl.y) + 0.04;
  vec3 sky = airColor(normalize(refl)) * mix(0.8, 1.0, shade);
  vec3 col = mix(body, sky, fres);

  // Sun (or moon) glitter: a broad sheen with sharp sparks in it.
  vec3 lamp = uDay > 0.03 ? uSunDir : uMoonDir;
  vec3 lampCol = uDay > 0.03 ? uSunCol * uDay : vec3(0.20, 0.26, 0.42);
  vec3 hlf = normalize(lamp + view);
  float nh = max(dot(n, hlf), 0.0);
  float far01 = clamp(dist / 900.0, 0.0, 1.0);
  float spark = pow(nh, mix(700.0, 260.0, far01)) * mix(4.5, 1.6, far01) + pow(nh, 60.0) * 0.16 * uDay;
  col += lampCol * spark * shade;

  // Swell runs in from deep water, steepens and breaks into foam as it nears the shore.
  float lace = w1.a;
#if TIER > 0
  lace = texture2D(tWave, p * 0.11 + vec2(uTime * 0.006, -uTime * 0.004)).a;
#endif
  float along = texture2D(tNoise, p * 0.012 + vec2(uTime * 0.0012, 0.0)).g;
  float phase = shore * 0.78 + uTime * 0.85 + along * 9.0;
  float crest = pow(0.5 + 0.5 * sin(phase), 9.0);
  float reach = smoothstep(13.0, 3.0, shore) * smoothstep(13.0, 3.0, depth);
  float breaker = crest * reach * smoothstep(0.25, 0.6, along + 0.25 * lace) * (0.55 + 0.7 * lace);
  float trail = pow(0.5 + 0.5 * sin(phase - 0.9), 3.0) * reach * smoothstep(0.42, 0.75, lace) * 0.5;
  float lap = 0.55 + 0.45 * sin(uTime * 0.75 + along * 14.0);
  float edge = smoothstep(1.5 + lap, 0.1, shore + max(depth, 0.0) * 0.8 + (lace - 0.4) * 1.6);
  float caps = smoothstep(0.86, 1.0, w1.b * (0.72 + 0.4 * patchy.r)) * smoothstep(0.35, 0.7, lace) * (1.0 - far01) * calm * 0.35;
  float foam = clamp(edge * 0.95 + breaker + trail + caps, 0.0, 1.0) * mix(1.0, inside, step(0.5, 1.0 - caps));
  vec3 foamCol = (vec3(0.80, 0.86, 0.90) * light * mix(0.6, 1.0, shade) + vec3(0.02, 0.03, 0.05)) * mix(vec3(1.0), uSunCol, 0.3);
  col = mix(col, foamCol, foam);

  // Floes: plates split by dark leads, thicker toward the shore.
  float alpha = 1.0 - exp(-max(depth, 0.0) * 0.20);
  alpha = max(alpha, smoothstep(${(OPAQUE_DEPTH - 8).toFixed(1)}, ${(OPAQUE_DEPTH - 1).toFixed(1)}, depth));
  alpha = clamp(alpha + fres * 0.8 + spark * 0.5, 0.0, 1.0);
  alpha = max(alpha, foam);
  if (map.b > 0.08 && inside > 0.0) {
    vec4 f = texture2D(tNoise, p * 0.0095 + vec2(uTime * 0.00012, 0.0));
    // Fast ice along the shore, loosening into separate plates further out.
    float cover = smoothstep(0.08, 0.7, map.b) * inside * (0.55 + 0.6 * smoothstep(26.0, 2.0, shore));
    float plate = smoothstep(0.0, 0.05, f.a * 0.8 - (0.95 - cover * 0.9)) * smoothstep(0.0, 0.12, cover - 0.35 * f.r);
    vec3 iceCol = mix(vec3(0.42, 0.62, 0.72), vec3(0.86, 0.92, 0.96), smoothstep(0.2, 0.7, f.g + cover * 0.3)) * light * mix(0.6, 1.0, shade) + vec3(0.018, 0.028, 0.055) * (1.0 - uDay);
    col = mix(col, iceCol, plate);
    alpha = max(alpha, plate * 0.97);
  }
  alpha = mix(1.0, alpha, inside) * smoothstep(-0.3, 0.05, depth);
  col += vec3(0.55, 0.65, 0.9) * flashAt(vWorld) * 0.35;
  gl_FragColor = vec4(throughAir(col, vWorld), alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat);
  mesh.renderOrder = 2;
  // Looking slantwise through clear shallows, the eye runs on into deep water beyond them.
  const deep = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.ShaderMaterial({
      uniforms: { ...air },
      defines: { TIER: tierDefine(tier) },
      vertexShader: /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
      fragmentShader: /* glsl */ `
varying vec3 vWorld;
${AIR_GLSL}
void main() {
  vec3 col = vec3(0.007, 0.075, 0.125) * (0.05 + 0.95 * uDay) + vec3(0.005, 0.014, 0.034) * (1.0 - uDay);
  gl_FragColor = vec4(throughAir(col, vWorld), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    }),
  );
  deep.position.y = -OPAQUE_DEPTH;
  deep.renderOrder = 1;
  return { mesh, deep, uniforms: own };
}
