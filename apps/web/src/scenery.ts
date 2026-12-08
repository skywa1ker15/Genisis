/**
 * Scenery: everything that makes the island look like a place rather than a
 * diagram: the sky dome, the sea, surface detail on the ground and drifting
 * clouds. All of it is drawing only; none of it reads or changes the world.
 */
import * as THREE from 'three';

const NOISE = /* glsl */ `
float gHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float gNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x), mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float gFbm(vec2 p) {
  float a = 0.5;
  float s = 0.0;
  for (int k = 0; k < 4; k++) {
    s += a * gNoise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return s;
}`;

// ------------------------------------------------------------------- sky ---
export interface Sky {
  mesh: THREE.Mesh;
  uniforms: {
    uTop: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uSunCol: { value: THREE.Color };
    uMoonDir: { value: THREE.Vector3 };
    uNight: { value: number };
    uTime: { value: number };
  };
}

/** A dome around the camera: gradient sky, sun and moon discs, stars at night, thin high cloud. */
export function makeSky(): Sky {
  const uniforms = {
    uTop: { value: new THREE.Color(0x3f7fd0) },
    uHorizon: { value: new THREE.Color(0xa9d0f0) },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(0xfff2d6) },
    uMoonDir: { value: new THREE.Vector3(0, -1, 0) },
    uNight: { value: 0 },
    uTime: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false,
    vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
}`,
    fragmentShader: /* glsl */ `
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uMoonDir;
uniform float uNight;
uniform float uTime;
varying vec3 vDir;
${NOISE}
void main() {
  vec3 d = normalize(vDir);
  float up = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(uHorizon, uTop, pow(smoothstep(-0.02, 0.75, up), 0.6));
  // Warm glow around the sun, strongest near the horizon.
  float s = max(0.0, dot(d, normalize(uSunDir)));
  col += uSunCol * (pow(s, 6.0) * 0.18 + pow(s, 48.0) * 0.35) * (1.0 - uNight);
  col += uSunCol * smoothstep(0.9993, 0.9997, s) * 4.0 * (1.0 - uNight);
  // The moon and its halo.
  float m = max(0.0, dot(d, normalize(uMoonDir)));
  col += vec3(0.75, 0.82, 1.0) * (smoothstep(0.9990, 0.9994, m) * 1.6 + pow(m, 90.0) * 0.12) * uNight;
  // Stars.
  vec2 sp = d.xz / (abs(d.y) + 0.35) * 90.0;
  float star = step(0.9965, gHash(floor(sp))) * (0.55 + 0.45 * sin(uTime * 2.0 + gHash(floor(sp) + 3.0) * 40.0));
  col += vec3(star) * uNight * smoothstep(0.02, 0.3, d.y);
  // High, thin cloud.
  float c = gFbm(d.xz / (d.y + 0.25) * 1.6 + vec2(uTime * 0.008, 0.0));
  float cloud = smoothstep(0.55, 0.85, c) * smoothstep(0.03, 0.35, d.y);
  col = mix(col, mix(uHorizon, vec3(1.0), 0.55) * (1.0 - 0.75 * uNight), cloud * 0.5);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return { mesh, uniforms };
}

// ------------------------------------------------------------------- sea ---
export interface Sea {
  mesh: THREE.Mesh;
  uniforms: {
    uTime: { value: number };
    uDepth: { value: THREE.Texture | null };
    uSize: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uSunCol: { value: THREE.Color };
    uSky: { value: THREE.Color };
    uDeep: { value: THREE.Color };
    uShallow: { value: THREE.Color };
    uLight: { value: number };
    uFogColor: { value: THREE.Color };
    uFogDensity: { value: number };
  };
}

/** How far above or below sea level the stored depth texture reaches (in height units). */
export const DEPTH_RANGE = 0.12;

/**
 * The sea: rolling swell, sky reflection that strengthens at glancing angles, sun glitter,
 * water that pales over the shallows, and surf where it meets the shore.
 * The depth texture holds the seabed height around sea level.
 */
export function makeSea(): Sea {
  const uniforms = {
    uTime: { value: 0 },
    uDepth: { value: null as THREE.Texture | null },
    uSize: { value: 1 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(0xffffff) },
    uSky: { value: new THREE.Color(0x9cc3ea) },
    uDeep: { value: new THREE.Color(0x0d3a66) },
    uShallow: { value: new THREE.Color(0x3fb6c4) },
    uLight: { value: 1 },
    uFogColor: { value: new THREE.Color(0x9cc3ea) },
    uFogDensity: { value: 0.0005 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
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
uniform float uTime;
uniform sampler2D uDepth;
uniform float uSize;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSky;
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform float uLight;
uniform vec3 uFogColor;
uniform float uFogDensity;
varying vec3 vWorld;
${NOISE}
float swell(vec2 p) {
  return gNoise(p * 0.11 + vec2(uTime * 0.09, uTime * 0.05)) * 0.6 + gNoise(p * 0.37 - vec2(uTime * 0.16, -uTime * 0.11)) * 0.3 + gNoise(p * 1.3 + vec2(-uTime * 0.3, uTime * 0.22)) * 0.1;
}
void main() {
  vec2 p = vWorld.xz;
  vec2 uv = p / uSize + 0.5;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  // Depth of water here, in height units; open ocean beyond the map.
  float depth = mix(${DEPTH_RANGE.toFixed(3)}, (0.5 - texture2D(uDepth, uv).r) * 2.0 * ${DEPTH_RANGE.toFixed(3)}, inside);
  if (depth < -0.004) discard;
  // Surface normal from the slope of the swell.
  float e = 0.6;
  float h0 = swell(p);
  vec3 n = normalize(vec3((h0 - swell(p + vec2(e, 0.0))) * 1.6, 1.0, (h0 - swell(p + vec2(0.0, e))) * 1.6));
  vec3 view = normalize(cameraPosition - vWorld);
  float fres = pow(1.0 - max(0.0, dot(n, view)), 4.0);
  float shallow = 1.0 - smoothstep(0.0, 0.07, depth);
  vec3 col = mix(uDeep, uShallow, shallow * shallow) * (0.35 + 0.65 * uLight);
  col = mix(col, uSky, clamp(0.08 + fres * 0.75, 0.0, 0.85));
  // Sun glitter.
  vec3 hlf = normalize(normalize(uSunDir) + view);
  col += uSunCol * pow(max(0.0, dot(n, hlf)), 180.0) * 1.6 * uLight;
  // Surf: a broken white line at the water's edge and waves running in behind it.
  float chop = gNoise(p * 0.9 + vec2(uTime * 0.25, 0.0));
  float edge = smoothstep(0.012, 0.0, depth) * (0.55 + 0.45 * chop);
  float run = smoothstep(0.035, 0.004, depth) * smoothstep(0.72, 0.98, sin(depth * 520.0 + uTime * 1.3 + chop * 2.5));
  float foam = clamp(edge + run * 0.7, 0.0, 1.0) * inside;
  col = mix(col, vec3(0.95, 0.98, 1.0) * (0.3 + 0.7 * uLight), foam);
  float alpha = mix(0.62, 0.94, smoothstep(0.0, 0.06, depth));
  alpha = max(alpha, foam) * smoothstep(-0.004, 0.001, depth);
  // Distance haze, the same as the rest of the scene.
  float dist = length(cameraPosition - vWorld);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, fog);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat);
  mesh.renderOrder = 2;
  return { mesh, uniforms };
}

// ----------------------------------------------------------------- ground ---
export interface GroundShader {
  uTime: { value: number };
}

/**
 * Surface detail for the terrain: mottled soil and grass at several scales, a slight
 * roughness to the light, damp sand at the waterline and moving glints on lakes and rivers.
 * Vertices carry `aWater` (1 on fresh water).
 */
export function detailTerrain(mat: THREE.MeshStandardMaterial): GroundShader {
  const u: GroundShader = { uTime: { value: 0 } };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = u.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWater;\nvarying vec3 vWPos;\nvarying float vWater;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWater = aWater;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform float uTime;\nvarying vec3 vWPos;\nvarying float vWater;\n${NOISE}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 gp = vWPos.xz;
  float land = 1.0 - vWater;
  float broad = gFbm(gp * 0.045);
  float mid = gNoise(gp * 0.8);
  float fine = gNoise(gp * 4.3);
  diffuseColor.rgb *= mix(1.0, 0.8 + 0.2 * broad + 0.14 * mid + 0.1 * fine, land * step(0.0, vWPos.y));
  // Damp sand just above the waterline.
  diffuseColor.rgb *= 1.0 - 0.22 * smoothstep(1.3, 0.0, vWPos.y) * step(0.0, vWPos.y) * land;
  // Sunlight dappling the seabed.
  float caust = gNoise(gp * 0.55 + vec2(uTime * 0.2, uTime * 0.13)) * gNoise(gp * 0.8 - vec2(uTime * 0.17, 0.0));
  diffuseColor.rgb *= 1.0 + 0.9 * caust * step(vWPos.y, 0.0) * smoothstep(-14.0, -0.5, vWPos.y);
  // Fresh water: deeper blue with slow moving glints.
  float glint = gNoise(gp * 1.7 + vec2(uTime * 0.35, uTime * 0.21));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * (0.78 + 0.5 * glint), vWater);
}`,
      )
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.16, vWater);')
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
{
  vec2 np = vWPos.xz * 1.9;
  float amp = mix(0.2, 0.07, vWater) * step(0.0, vWPos.y);
  vec2 t = np + vec2(uTime * 0.3, uTime * 0.2) * vWater;
  normal = normalize(normal + amp * vec3(gNoise(t + 7.0) - 0.5, 0.0, gNoise(t + 19.0) - 0.5));
}`,
      );
  };
  return u;
}

// ----------------------------------------------------------------- clouds ---
let puffTex: THREE.Texture | undefined;
/** A soft round sprite used for smoke and cloud. */
export function puffTexture(): THREE.Texture {
  if (puffTex) return puffTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 64;
  const g = cv.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.35)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  puffTex = new THREE.CanvasTexture(cv);
  return puffTex;
}

export interface Clouds {
  group: THREE.Group;
  material: THREE.SpriteMaterial;
  update(dt: number): void;
}

/** A scatter of low cumulus drifting across the island on the wind. */
export function makeClouds(size: number, count: number, seed: number): Clouds {
  const group = new THREE.Group();
  const material = new THREE.SpriteMaterial({ map: puffTexture(), transparent: true, opacity: 0.42, depthWrite: false, fog: false });
  let s = (seed >>> 0) || 1;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  const span = size * 1.7;
  for (let c = 0; c < count; c++) {
    const cloud = new THREE.Group();
    cloud.position.set((rnd() - 0.5) * span, size * (0.17 + rnd() * 0.07), (rnd() - 0.5) * span);
    const puffs = 4 + Math.floor(rnd() * 4);
    const w = size * (0.045 + rnd() * 0.05);
    for (let k = 0; k < puffs; k++) {
      const sp = new THREE.Sprite(material);
      sp.position.set((rnd() - 0.5) * w * 2.2, (rnd() - 0.3) * w * 0.35, (rnd() - 0.5) * w * 1.1);
      const r = w * (0.8 + rnd() * 0.9);
      sp.scale.set(r * 1.5, r, 1);
      cloud.add(sp);
    }
    cloud.userData.speed = size * (0.004 + rnd() * 0.004);
    group.add(cloud);
  }
  return {
    group,
    material,
    update(dt: number) {
      for (const cloud of group.children) {
        cloud.position.x += (cloud.userData.speed as number) * dt;
        if (cloud.position.x > span / 2) cloud.position.x -= span;
      }
    },
  };
}
