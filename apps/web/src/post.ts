/**
 * The last step of a frame on medium and high quality: the scene is drawn into a wide-range
 * buffer with antialiasing, bright things bleed a little light, and one final pass applies the
 * tone curve, a gentle grade and a vignette. If the device cannot do this, `makePost` returns
 * null and the viewer draws straight to the screen as low quality always does.
 */
import * as THREE from 'three';

const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export interface Post {
  /** Bloom and grade values the viewer drives with the time of day. */
  night: number;
  /** Shimmering air: screen position, reach and strength (0 = off). */
  heat: THREE.Vector4;
  /** What the scene itself is drawn into. */
  readonly target: THREE.WebGLRenderTarget;
  /** Full-screen passes added to each frame. */
  readonly passes: number;
  setSize(width: number, height: number, pixelRatio: number): void;
  render(scene: THREE.Scene, camera: THREE.Camera, time: number): void;
  dispose(): void;
}

/** Three packed floats in four bytes: half the traffic of half floats, and no picture here needs an alpha channel. */
const SLIM = { format: THREE.RGBFormat, type: THREE.HalfFloatType, internalFormat: 'R11F_G11F_B10F' } as const;

/** Can this device draw into (and blend in) such buffers? */
function supported(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (!gl.createVertexArray) return false; // WebGL 1
  if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) return false;
  const probe = new THREE.WebGLRenderTarget(4, 4, { ...SLIM, depthBuffer: false });
  const before = renderer.getRenderTarget();
  renderer.setRenderTarget(probe);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  renderer.setRenderTarget(before);
  probe.dispose();
  return ok;
}

export function makePost(renderer: THREE.WebGLRenderer, quality: 'medium' | 'high'): Post | null {
  try {
    if (!supported(renderer)) return null;
  } catch {
    return null;
  }
  const levels = quality === 'high' ? 5 : 4;
  const target = new THREE.WebGLRenderTarget(4, 4, { ...SLIM, samples: quality === 'high' ? 4 : 2, depthBuffer: true });
  const chain = Array.from({ length: levels }, () => new THREE.WebGLRenderTarget(4, 4, { ...SLIM, depthBuffer: false }));
  const texel = { value: new THREE.Vector2() };
  const src = { value: null as THREE.Texture | null };
  const flat = { depthTest: false, depthWrite: false, toneMapped: false } as const;
  // Halve the picture with a wide filter; the first step also keeps only what is bright.
  const down = (first: boolean) =>
    new THREE.ShaderMaterial({
      ...flat,
      uniforms: { tSrc: src, uTexel: texel },
      vertexShader: QUAD_VERT,
      fragmentShader: /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
vec3 take(vec2 o) {
  vec3 c = texture2D(tSrc, vUv + o * uTexel).rgb;
  ${first ? 'c = min(c, vec3(9.0)); float l = max(c.r, max(c.g, c.b)); c *= smoothstep(0.85, 2.1, l); c /= 1.0 + l * 0.12;' : ''}
  return c;
}
void main() {
  vec3 c = take(vec2(0.0)) * 4.0 + take(vec2(-1.0, -1.0)) + take(vec2(1.0, -1.0)) + take(vec2(-1.0, 1.0)) + take(vec2(1.0, 1.0));
  gl_FragColor = vec4(c / 8.0, 1.0);
}`,
    });
  const bright = down(true);
  const half = down(false);
  const up = new THREE.ShaderMaterial({
    ...flat,
    transparent: true,
    blending: THREE.AdditiveBlending,
    uniforms: { tSrc: src, uTexel: texel },
    vertexShader: QUAD_VERT,
    fragmentShader: /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 2.0;
  c += texture2D(tSrc, vUv + vec2(1.0, 0.0) * uTexel).rgb + texture2D(tSrc, vUv - vec2(1.0, 0.0) * uTexel).rgb;
  c += texture2D(tSrc, vUv + vec2(0.0, 1.0) * uTexel).rgb + texture2D(tSrc, vUv - vec2(0.0, 1.0) * uTexel).rgb;
  gl_FragColor = vec4(c / 6.0 * 0.9, 1.0);
}`,
  });
  const uniforms = {
    tScene: { value: target.texture },
    tBloom: { value: chain[0].texture },
    uBloom: { value: 0.12 },
    uNight: { value: 0 },
    uTime: { value: 0 },
    uHeat: { value: new THREE.Vector4() },
    uAspect: { value: 1 },
  };
  // Tone mapping and colour space come from the renderer because this pass draws to the screen.
  const finish = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms,
    vertexShader: QUAD_VERT,
    fragmentShader: /* glsl */ `
uniform sampler2D tScene;
uniform sampler2D tBloom;
uniform float uBloom;
uniform float uNight;
uniform float uTime;
uniform vec4 uHeat;
uniform float uAspect;
varying vec2 vUv;
void main() {
  vec2 uv = vUv;
  if (uHeat.w > 0.0) {
    vec2 d = (uv - uHeat.xy) * vec2(uAspect, 1.0);
    float k = uHeat.w * smoothstep(uHeat.z, 0.0, length(d));
    uv += k * 0.0022 * vec2(sin(uv.y * 210.0 - uTime * 9.0), cos(uv.x * 160.0 + uTime * 7.0)) * uHeat.z * 4.0;
  }
  vec3 col = texture2D(tScene, uv).rgb;
  col += texture2D(tBloom, uv).rgb * uBloom;
  // Grade: cool, slightly drained shadows at night; a touch more colour and contrast by day.
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, mix(1.10, 0.86, uNight));
  col *= mix(vec3(1.02, 1.0, 0.975), vec3(0.88, 0.97, 1.16), uNight);
  col = max(col, 0.0);
  vec2 q = (vUv - 0.5) * vec2(1.0, 0.92);
  col *= 1.0 - dot(q, q) * 0.42;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  // Break up banding in the smooth sky and water gradients.
  gl_FragColor.rgb += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
}`,
  });
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  tri.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const quad = new THREE.Mesh(tri, finish);
  quad.frustumCulled = false;
  const stage = new THREE.Scene();
  stage.add(quad);
  const flatCam = new THREE.Camera();
  const pass = (mat: THREE.ShaderMaterial, from: THREE.WebGLRenderTarget | null, to: THREE.WebGLRenderTarget | null) => {
    if (from) {
      src.value = from.texture;
      texel.value.set(1 / from.width, 1 / from.height);
    }
    quad.material = mat;
    renderer.setRenderTarget(to);
    renderer.render(stage, flatCam);
  };

  return {
    night: 0,
    heat: new THREE.Vector4(),
    target,
    passes: levels * 2,
    setSize(width, height, pixelRatio) {
      const w = Math.max(2, Math.floor(width * pixelRatio));
      const h = Math.max(2, Math.floor(height * pixelRatio));
      target.setSize(w, h);
      chain.forEach((t, k) => t.setSize(Math.max(1, w >> (k + 1)), Math.max(1, h >> (k + 1))));
      uniforms.uAspect.value = w / h;
    },
    render(scene, camera, time) {
      const auto = renderer.autoClear;
      renderer.autoClear = true;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.autoClear = false;
      pass(bright, target, chain[0]);
      for (let k = 1; k < levels; k++) pass(half, chain[k - 1], chain[k]);
      for (let k = levels - 1; k > 0; k--) pass(up, chain[k], chain[k - 1]);
      uniforms.uBloom.value = 0.16 + 0.14 * this.night;
      uniforms.uNight.value = this.night;
      uniforms.uTime.value = time;
      uniforms.uHeat.value.copy(this.heat);
      pass(finish, null, null);
      renderer.autoClear = auto;
    },
    dispose() {
      target.dispose();
      for (const t of chain) t.dispose();
      for (const m of [bright, half, up, finish]) m.dispose();
      tri.dispose();
    },
  };
}
