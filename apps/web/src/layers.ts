/**
 * Map layers: figures from the checkpoint painted over the terrain, each with its own legend and
 * scale. A layer is one small texture of values and one strip of colours, repainted only when
 * another layer is chosen or a new checkpoint arrives; the ground's shader does the rest.
 * The marks a chosen animal leaves on the map (its home, what it fears) are drawn here too.
 */
import * as THREE from 'three';
import { BIOMES, FLOW_CELLS, TECHNIQUES, TECHS, Water, biomeAt, type World } from '@genesis/engine';
import { h } from './tracker.ts';

export const LAYERS = [
  { id: 'density', name: 'All animals', icon: '⁘' },
  { id: 'kind', name: 'One kind', icon: '◌' },
  { id: 'hunters', name: 'Hunters and prey', icon: '⚔' },
  { id: 'flows', name: 'Migration', icon: '➔' },
  { id: 'sickness', name: 'Sickness', icon: '✚' },
  { id: 'technique', name: 'A technique', icon: '⚒' },
  { id: 'vegetation', name: 'Plants', icon: '❦' },
  { id: 'water', name: 'Soil moisture', icon: '≈' },
  { id: 'soil', name: 'Soil', icon: '▤' },
  { id: 'habitat', name: 'Habitat', icon: '▦' },
] as const;
export type LayerId = (typeof LAYERS)[number]['id'];
export interface LayerChoice {
  id: LayerId;
  kind?: number;
  tech?: number;
}
export interface LayerLegend {
  title: string;
  /** What is being measured, in one sentence. */
  note: string;
  /** Colours from low to high, with the figures that stand at equal steps along them. */
  ramp?: { colours: string[]; ticks: string[] };
  swatches?: { colour: string; label: string; share: number }[];
  /** Widths of arrows, in animals. */
  arrows?: { thin: number; thick: number };
}

const RAMP = {
  density: ['#2b1b5a', '#6a2a8c', '#b83a78', '#ee6a4a', '#fdb04a', '#fdf0a0'],
  kind: ['#123a4a', '#14697a', '#1fa08c', '#6fd07a', '#e4ee6a'],
  hunters: ['#1f8f83', '#7cc7b4', '#e9e2cf', '#ee9a5c', '#c8321f'],
  sickness: ['#6f7a80', '#a07a9a', '#cc5fa6', '#f03f9a', '#ffd0f0'],
  technique: ['#4a3410', '#94641a', '#d79a2c', '#f7cf62', '#fff6cf'],
  vegetation: ['#c9b07a', '#b5bd62', '#74a840', '#2f7f33', '#0c4a26'],
  water: ['#a8713a', '#d9bf85', '#a9cfc4', '#4a94bf', '#163f86'],
  soil: ['#e6dcc4', '#cdb184', '#a47a48', '#6d4626', '#2f1b10'],
} as const;

/** One colour per habitat, in BIOMES order. */
export const HABITAT_COLOURS: Record<string, string> = {
  Ocean: '#2a6a9a', Lake: '#4a90bd', River: '#5aa2cc', Beach: '#ecdca4', Desert: '#dcb35c', Scrubland: '#a79c50', Grassland: '#8fc24a', Forest: '#2e7a2c', Taiga: '#2f6a58', Rainforest: '#0f8f3f', Wetland: '#4f9a86',
  Tundra: '#a9a88c', 'Bare rock': '#857f7a', 'Snow and ice': '#eef4f8', Savanna: '#c9b83e', Mangrove: '#3c7f5e', Volcanic: '#54383a', 'Coral reef': '#f08a7a', 'Alpine meadow': '#b7d88a', Badlands: '#c05c34', Moorland: '#8a6a94',
};

/** Digests meat well enough to live by hunting, as the engine draws the line. */
const HUNTS = 0.42;

/** Texels along one side at most: the map is sampled every few cells when it is wider. */
const SIDE = 640;
/** Radius, in cells, over which animals are counted. */
const COUNT_CELLS = 10;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** The nearest 1, 2 or 5 followed by noughts, at or above v. */
function round(v: number): number {
  if (v <= 1) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((x) => x >= v * 0.999)!;
}

export interface Painted {
  /** Two bytes a texel: how far along the colours, and how opaque. */
  data: Uint8Array<ArrayBuffer>;
  side: number;
  /** Cells per texel. */
  step: number;
  colours: string[];
  /** Colours are categories, not a scale: never blend one into the next. */
  steps: boolean;
  legend: LayerLegend;
}

/** Three quick box blurs, close to a round, soft brush. */
function smooth(a: Float32Array<ArrayBuffer>, n: number, r: number): Float32Array<ArrayBuffer> {
  let b = new Float32Array(a.length);
  const w = 1 / (2 * r + 1);
  for (let pass = 0; pass < 3; pass++) {
    for (const [along, across] of [[1, n], [n, 1]]) {
      for (let k = 0; k < n; k++) {
        const o = k * across;
        let sum = 0;
        for (let i = 0; i < r; i++) sum += a[o + i * along];
        for (let i = 0; i < n; i++) {
          if (i + r < n) sum += a[o + (i + r) * along];
          if (i - r - 1 >= 0) sum -= a[o + (i - r - 1) * along];
          b[o + i * along] = sum * w;
        }
      }
      [a, b] = [b, a];
    }
  }
  return a;
}

/** Animals per 1,000 cells around every texel, counting those `pick` accepts. */
function crowd(world: World, n: number, step: number, pick: (slot: number) => boolean): { map: Float32Array; count: number } {
  const L = world.life;
  const map = new Float32Array(n * n);
  let count = 0;
  for (let s = 0; s < L.count; s++) {
    if (L.id[s] === 0 || !pick(s)) continue;
    count++;
    map[Math.min(n - 1, (L.y[s] / step) | 0) * n + Math.min(n - 1, (L.x[s] / step) | 0)] += 1000 / (step * step);
  }
  const out = count ? smooth(map, n, Math.max(1, Math.round(COUNT_CELLS / step / 2))) : map;
  for (let i = 0; i < out.length; i++) if (out[i] < 0.01) out[i] = 0; // what rounding leaves behind is not an animal
  return { map: out, count };
}

/** A round figure most crowded places stay under, so a single herd does not flatten the rest. */
function ceiling(map: Float32Array): number {
  const some: number[] = [];
  for (let i = 0; i < map.length; i += 3) if (map[i] > 0.05) some.push(map[i]);
  some.sort((a, b) => a - b);
  return round(some[Math.floor(some.length * 0.985)] ?? 1);
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function paintLayer(world: World, choice: LayerChoice): Painted {
  const { size, stat, life: L } = world;
  const step = Math.max(1, Math.ceil(size / SIDE));
  const n = Math.ceil(size / step);
  const data = new Uint8Array(n * n * 2);
  const put = (i: number, v: number, a: number) => {
    data[i * 2] = clamp01(v) * 255;
    data[i * 2 + 1] = clamp01(a) * 255;
  };
  const done = (colours: readonly string[], legend: LayerLegend, steps = false): Painted => ({ data, side: n, step, colours: [...colours], steps, legend });
  const title = LAYERS.find((l) => l.id === choice.id)!.name;

  /** A count of animals, on a scale that keeps the thinly peopled places visible. */
  const heads = (colours: readonly string[], name: string, what: string, pick: (s: number) => boolean): Painted => {
    const { map, count } = crowd(world, n, step, pick);
    const top = ceiling(map);
    for (let i = 0; i < n * n; i++) if (map[i] > 0) put(i, Math.sqrt(map[i] / top), Math.min(0.92, (map[i] / top) * 24));
    const near = (v: number) => (v >= 10 ? Math.round(v).toLocaleString() : String(+v.toFixed(1)));
    return done(colours, { title: name, note: count ? `${what.replace('#', plural(count, 'animal'))} Colour shows how many live per 1,000 cells around each spot.` : what.replace('#', 'No animals').replace(/^No animals [^.]*\./, 'No animal fits this at the moment.'), ramp: { colours: [...colours], ticks: ['0', near(top / 4), `${near(top)}+`] } });
  };
  /** A field of the land itself, 0..255 per cell. */
  const field = (colours: readonly string[], values: Uint8Array, note: string, ticks: string[], sea = false): Painted => {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let sum = 0;
        let cells = 0;
        for (let v = 0; v < step; v++) {
          for (let u = 0; u < step; u++) {
            const c = Math.min(size - 1, y * step + v) * size + Math.min(size - 1, x * step + u);
            const w = stat.water[c];
            if (w !== Water.Land && !(sea && w === Water.Ocean && values[c] > 0)) continue;
            sum += values[c];
            cells++;
          }
        }
        if (cells) put(y * n + x, sum / cells / 255, 0.88);
      }
    }
    return done(colours, { title, note, ramp: { colours: [...colours], ticks } });
  };

  switch (choice.id) {
    case 'density':
      return heads(RAMP.density, title, '# of every kind.', () => true);
    case 'kind': {
      const kind = choice.kind ?? 0;
      const name = world.species.find((s) => s.id === kind)?.name ?? 'This kind';
      return heads(RAMP.kind, `Where ${name} live`, `# of the kind ${name}.`, (s) => L.species[s] === kind);
    }
    case 'technique': {
      const t = choice.tech ?? 0;
      return heads(RAMP.technique, TECHNIQUES[t].short, `# know ${TECHNIQUES[t].name}.`, (s) => L.know[s * TECHS + t] > 0);
    }
    case 'hunters': {
      const meat = (s: number) => L.meatEff[s] > HUNTS;
      const hunt = crowd(world, n, step, meat);
      const all = crowd(world, n, step, () => true);
      const usual = hunt.count / Math.max(1, all.count);
      const top = ceiling(all.map);
      for (let i = 0; i < n * n; i++) {
        if (all.map[i] <= 0) continue;
        const times = Math.max(0.01, hunt.map[i] / all.map[i]) / Math.max(1e-6, usual);
        put(i, 0.5 + Math.log2(times) / 6, Math.min(0.92, (all.map[i] / top) * 14));
      }
      return done(RAMP.hunters, {
        title,
        note: hunt.count ? `${plural(hunt.count, 'animal')} able to live by hunting among ${all.count.toLocaleString()}: ${(usual * 100).toFixed(1)}% overall. Colour compares each place with that.` : 'No animal here is able to live by hunting at the moment.',
        ramp: { colours: [...RAMP.hunters], ticks: ['⅛ as many hunters', 'as usual', '8 times'] },
      });
    }
    case 'sickness': {
      const ill = crowd(world, n, step, (s) => L.ill[s] > 0);
      const all = crowd(world, n, step, () => true);
      const top = ceiling(all.map);
      for (let i = 0; i < n * n; i++) {
        if (all.map[i] <= 0) continue;
        const share = ill.map[i] / all.map[i];
        put(i, Math.sqrt(share), Math.min(share > 0.004 ? 0.94 : 0.4, (all.map[i] / top) * 20));
      }
      return done(RAMP.sickness, {
        title,
        note: L.mindless ? 'This checkpoint was saved before animals could fall ill one by one.' : `${plural(ill.count, 'animal is', 'animals are')} sick, of ${all.count.toLocaleString()}. Colour shows the share that is sick around each spot.`,
        ramp: { colours: [...RAMP.sickness], ticks: ['0%', '25%', '100%'] },
      });
    }
    case 'vegetation':
      return field(RAMP.vegetation, world.vegetation, 'How thickly plants cover the ground, sea plants in the shallows included.', ['bare', '50%', '100%'], true);
    case 'water':
      return field(RAMP.water, world.moisture, 'Water held in the soil. Rivers and lakes are left as they are.', ['dry', '50%', 'soaked']);
    case 'soil':
      return field(RAMP.soil, world.soil, 'How much the ground can feed: built up by dead plants and animals, silt and ash.', ['poor', '50%', 'rich']);
    case 'habitat': {
      const seen = new Uint32Array(BIOMES.length);
      let land = 0;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const b = biomeAt(world, Math.min(size - 1, y * step + (step >> 1)) * size + Math.min(size - 1, x * step + (step >> 1)));
          if (b === 0) continue; // open sea
          seen[b]++;
          land++;
          data[(y * n + x) * 2] = b;
          data[(y * n + x) * 2 + 1] = 225;
        }
      }
      const swatches = BIOMES.map((label, b) => ({ colour: HABITAT_COLOURS[label], label, share: seen[b] / Math.max(1, land) })).filter((s) => s.share > 0.0005).sort((a, b) => b.share - a.share);
      return done(BIOMES.map((b) => HABITAT_COLOURS[b]), { title, note: 'What kind of country each place is, from its warmth, water, height and plants. Shares are of everything but open sea.', swatches }, true);
    }
    case 'flows': {
      const { list, season } = flowsOf(world, choice.kind);
      const total = list.reduce((a, f) => a + f.n, 0);
      const who = choice.kind ? `${world.species.find((s) => s.id === choice.kind)?.name ?? 'this kind'}` : 'animals';
      return done(RAMP.density, {
        title,
        note: total ? `${total.toLocaleString()} crossings by ${who} between blocks of ${FLOW_CELLS} × ${FLOW_CELLS} cells ${season}. Wider arrows carried more.` : `No crossings by ${who} between blocks of ${FLOW_CELLS} × ${FLOW_CELLS} cells are on record yet.`,
        arrows: total ? { thin: list[list.length - 1].n, thick: list[0].n } : undefined,
      });
    }
  }
}

export interface Flow {
  from: number;
  to: number;
  n: number;
}
/** Crossings between regions, the busiest first: this season's, or last season's while the new one is young. */
export function flowsOf(world: World, kind?: number, most = 70): { list: Flow[]; side: number; season: string } {
  const watch = world.watch;
  const side = watch?.flowSide || Math.ceil(world.size / FLOW_CELLS);
  const sum = (rows: [number, number, number, number][] = []) => {
    const by = new Map<string, Flow>();
    for (const [from, to, sp, n] of rows) {
      if (kind && sp !== kind) continue;
      const key = `${from}>${to}`;
      const f = by.get(key);
      if (f) f.n += n;
      else by.set(key, { from, to, n });
    }
    return [...by.values()].sort((a, b) => b.n - a.n);
  };
  const now = sum(watch?.flows);
  const last = sum(watch?.lastFlows);
  const total = (l: Flow[]) => l.reduce((a, f) => a + f.n, 0);
  const past = total(last) > total(now);
  return { list: (past ? last : now).slice(0, most), side, season: past ? 'last season' : 'so far this season' };
}

/** Finds the scene colour that the renderer's tone curve turns into the one asked for, so the map matches its legend. */
function beforeTone(hex: string, tone: (c: THREE.Color) => void): THREE.Color {
  const want = new THREE.Color(hex);
  const c = want.clone();
  const t = new THREE.Color();
  for (let k = 0; k < 24; k++) {
    tone(t.copy(c));
    for (const ch of ['r', 'g', 'b'] as const) c[ch] = Math.min(4, Math.max(0.001, c[ch] * Math.min(2, Math.max(0.5, (want[ch] + 0.002) / (t[ch] + 0.002)))));
  }
  return c;
}

export class LayerOverlay {
  /** Arrows lie over the map in the scene; everything else is in the ground's own shader. */
  readonly arrows = new THREE.Group();
  private readonly uniforms = { tLayer: { value: null as THREE.DataTexture | null }, tLayerColour: { value: null as THREE.DataTexture | null }, uLayer: { value: 0 }, uLayerStep: { value: 1 } };

  constructor(private readonly tone: (c: THREE.Color) => void) {}

  get on(): boolean {
    return this.uniforms.uLayer.value > 0;
  }

  /** Teach the ground's material to show a layer. Costs one comparison per pixel while none is on. */
  patch(mat: THREE.Material): THREE.Material {
    const first = mat.onBeforeCompile;
    const key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => `${key}+layer`;
    mat.onBeforeCompile = (shader, renderer) => {
      first.call(mat, shader, renderer);
      Object.assign(shader.uniforms, this.uniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D tLayer;\nuniform sampler2D tLayerColour;\nuniform float uLayer;\nuniform float uLayerStep;')
        .replace(
          '#include <opaque_fragment>',
          `if (uLayer > 0.0) {
  // Muted ground, lit the same at any hour, with the layer's colour laid over it and only the lie of the land left in.
  vec2 at = ((vWPos.xz + 0.5 + uSize * 0.5) / uLayerStep) / vec2(textureSize(tLayer, 0));
  vec4 layer = texture2D(tLayer, at);
  vec3 tint = texture2D(tLayerColour, vec2((layer.r * 255.0 + 0.5) / 256.0, 0.5)).rgb;
  float shade = 0.62 + 0.52 * clamp(dot(gNormal, normalize(vec3(-0.5, 0.75, -0.45))), 0.0, 1.0);
  float grey = dot(diffuseColor.rgb, vec3(0.3, 0.6, 0.1)) * 0.6 + 0.035;
  vec3 plain = mix(vec3(grey), diffuseColor.rgb * 0.7, 0.3) * shade;
  outgoingLight = mix(outgoingLight, mix(plain, tint * shade, layer.g), uLayer);
}
#include <opaque_fragment>`,
        );
    };
    return mat;
  }

  /** Paint a layer, or clear the map with null. */
  show(world: World, choice: LayerChoice | null, height: (cell: number) => number): LayerLegend | null {
    this.clearArrows();
    if (!choice) {
      this.uniforms.uLayer.value = 0;
      return null;
    }
    const p = paintLayer(world, choice);
    this.uniforms.tLayer.value?.dispose();
    this.uniforms.tLayerColour.value?.dispose();
    const map = new THREE.DataTexture(p.data, p.side, p.side, THREE.RGFormat, THREE.UnsignedByteType);
    map.minFilter = map.magFilter = p.steps ? THREE.NearestFilter : THREE.LinearFilter;
    map.needsUpdate = true;
    const strip = new Uint16Array(256 * 4);
    const stops = p.colours.map((c) => beforeTone(c, this.tone));
    const c = new THREE.Color();
    for (let i = 0; i < 256; i++) {
      const at = p.steps ? Math.min(i, stops.length - 1) : (i / 255) * (stops.length - 1);
      const k = Math.min(stops.length - 1, Math.floor(at));
      c.copy(stops[k]).lerp(stops[Math.min(stops.length - 1, k + 1)], at - k);
      strip.set([c.r, c.g, c.b, 1].map(THREE.DataUtils.toHalfFloat), i * 4);
    }
    const colour = new THREE.DataTexture(strip, 256, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    colour.minFilter = colour.magFilter = THREE.NearestFilter;
    colour.needsUpdate = true;
    this.uniforms.tLayer.value = map;
    this.uniforms.tLayerColour.value = colour;
    this.uniforms.uLayer.value = 1;
    this.uniforms.uLayerStep.value = p.step;
    if (choice.id === 'flows') this.drawArrows(world, choice.kind, height);
    return p.legend;
  }

  private drawArrows(world: World, kind: number | undefined, height: (cell: number) => number): void {
    const { list, side } = flowsOf(world, kind);
    if (!list.length) return;
    const { size } = world;
    const most = list[0].n;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const middle = (r: number) => ({ x: ((r % side) + 0.5) * FLOW_CELLS - size / 2, z: (Math.floor(r / side) + 0.5) * FLOW_CELLS - size / 2 });
    const above = (x: number, z: number) => Math.max(0, height(Math.min(size - 1, Math.max(0, Math.round(z + size / 2))) * size + Math.min(size - 1, Math.max(0, Math.round(x + size / 2)))));
    const tail = beforeTone('#7a5a2a', this.tone);
    const head = beforeTone('#ffd98a', this.tone);
    const c = new THREE.Color();
    // The smallest first, so the great movements lie on top.
    for (const f of [...list].reverse()) {
      const a = middle(f.from);
      const b = middle(f.to);
      const far = Math.hypot(b.x - a.x, b.z - a.z);
      if (far < 1) continue;
      const dx = (b.x - a.x) / far;
      const dz = (b.z - a.z) / far;
      const wide = (1.8 + 7.2 * Math.sqrt(f.n / most)) * Math.max(1, size / 900);
      // Kept to one side of the straight line and bowed, so there and back do not cover one another.
      const off = wide * 0.75 + 1.5;
      const bow = Math.min(22, far * 0.12);
      const STEPS = 12;
      const from = 0.14;
      const to = 0.86;
      const tip = Math.min(0.35, (wide * 2.4) / far);
      let y = 0;
      for (let k = 0; k <= 8; k++) y = Math.max(y, above(a.x + (dx * far * k) / 8, a.z + (dz * far * k) / 8));
      y += 3;
      const at = pos.length / 3;
      const point = (t: number, w: number) => {
        const s = off + bow * 4 * t * (1 - t);
        const x = a.x + dx * far * t - dz * s;
        const z = a.z + dz * far * t + dx * s;
        pos.push(x - dz * w, y, z + dx * w, x + dz * w, y, z - dx * w);
        c.copy(tail).lerp(head, (t - from) / (to - from));
        const alpha = 0.25 + 0.7 * ((t - from) / (to - from));
        col.push(c.r, c.g, c.b, alpha, c.r, c.g, c.b, alpha);
      };
      for (let k = 0; k <= STEPS; k++) point(from + ((to - tip - from) * k) / STEPS, wide * 0.5 * (0.55 + (0.45 * k) / STEPS));
      point(to - tip, wide * 1.25);
      point(to, 0);
      for (let k = 0; k < STEPS + 2; k++) if (k !== STEPS) idx.push(at + k * 2, at + k * 2 + 1, at + k * 2 + 2, at + k * 2 + 2, at + k * 2 + 1, at + k * 2 + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    mesh.renderOrder = 9;
    this.arrows.add(mesh);
  }

  private clearArrows(): void {
    for (const m of [...this.arrows.children] as THREE.Mesh[]) {
      this.arrows.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  }

  dispose(): void {
    this.clearArrows();
    this.uniforms.tLayer.value?.dispose();
    this.uniforms.tLayerColour.value?.dispose();
  }
}

// ------------------------------------------------- what one animal knows ---
export type PlaceKind = 'home' | 'danger' | 'good' | 'water' | 'store';
export interface Place {
  kind: PlaceKind;
  x: number;
  y: number;
}
export const PLACE_LOOK: Record<PlaceKind, { colour: string; glyph: string }> = {
  home: { colour: '#e8b45a', glyph: '⌂' },
  danger: { colour: '#ef6b6b', glyph: '!' },
  good: { colour: '#6fcf8e', glyph: '★' },
  water: { colour: '#5aa2cc', glyph: '≈' },
  store: { colour: '#c9a27a', glyph: '●' },
};
/** A tie to another animal: friend, rival, or the one it follows. */
export interface Tie {
  slot: number;
  colour: string;
}

/** Pins on the places an animal remembers, and threads to those it knows; the same size on screen from any distance. */
export class MindMarks {
  readonly group = new THREE.Group();
  private readonly pins = new Map<PlaceKind, THREE.SpriteMaterial>();
  private threads: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private ties: Tie[] = [];
  private readonly here = new THREE.Vector3();
  private readonly there = new THREE.Vector3();

  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(16 * 6), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(16 * 6), 3));
    this.threads = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthTest: false, fog: false }));
    this.threads.frustumCulled = false;
    this.threads.renderOrder = 10;
    this.threads.visible = false;
    this.group.add(this.threads);
  }

  private pin(kind: PlaceKind): THREE.SpriteMaterial {
    let mat = this.pins.get(kind);
    if (mat) return mat;
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d')!;
    const { colour, glyph } = PLACE_LOOK[kind];
    g.beginPath();
    g.arc(48, 38, 30, Math.PI * 0.8, Math.PI * 0.2);
    g.lineTo(48, 94);
    g.closePath();
    g.fillStyle = '#10161e';
    g.fill();
    g.lineWidth = 6;
    g.strokeStyle = colour;
    g.stroke();
    g.fillStyle = colour;
    g.font = 'bold 38px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(glyph, 48, 40);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    mat = new THREE.SpriteMaterial({ map, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false });
    this.pins.set(kind, mat);
    return mat;
  }

  set(places: Place[], ties: Tie[], size: number, height: (cell: number) => number): void {
    for (const s of [...this.group.children]) if (s !== this.threads) this.group.remove(s);
    for (const p of places) {
      const s = new THREE.Sprite(this.pin(p.kind));
      s.center.set(0.5, 0);
      s.scale.setScalar(0.05);
      s.position.set(p.x - size / 2, Math.max(0, height(Math.min(size - 1, p.y) * size + Math.min(size - 1, p.x))), p.y - size / 2);
      s.renderOrder = 11;
      this.group.add(s);
    }
    this.ties = ties.slice(0, 16);
    const col = this.threads.geometry.getAttribute('color') as THREE.BufferAttribute;
    const c = new THREE.Color();
    this.ties.forEach((t, k) => {
      c.set(t.colour);
      col.setXYZ(k * 2, c.r * 0.35, c.g * 0.35, c.b * 0.35);
      col.setXYZ(k * 2 + 1, c.r, c.g, c.b);
    });
    col.needsUpdate = true;
  }

  /** Keep the threads tied to animals that move. */
  follow(slot: number, at: { place(slot: number, out: THREE.Vector3): boolean }): void {
    const pos = this.threads.geometry.getAttribute('position') as THREE.BufferAttribute;
    let n = 0;
    if (slot >= 0 && at.place(slot, this.here)) {
      this.ties.forEach((t, k) => {
        const to = at.place(t.slot, this.there) ? this.there : this.here;
        pos.setXYZ(k * 2, this.here.x, this.here.y + 1, this.here.z);
        pos.setXYZ(k * 2 + 1, to.x, to.y + 1, to.z);
      });
      n = this.ties.length;
    }
    this.threads.visible = n > 0;
    this.threads.geometry.setDrawRange(0, n * 2);
    pos.needsUpdate = n > 0;
  }

  dispose(): void {
    this.threads.geometry.dispose();
    this.threads.material.dispose();
    for (const m of this.pins.values()) {
      m.map?.dispose();
      m.dispose();
    }
  }
}

// ------------------------------------------------------------------ panel ---
/** The layers button's panel: a row of layers, a picker where one is needed, and the legend. Folds down to the legend alone. */
export class LayerPanel {
  private choice: LayerChoice | null = null;
  private folded = false;

  constructor(
    private readonly box: HTMLElement,
    private readonly world: () => World | null,
    private readonly show: (choice: LayerChoice | null) => LayerLegend | null,
    /** Called when the panel wants the space at the bottom of the screen. */
    private readonly makeRoom: () => void,
    /** Fetch what the maps are made from. */
    private readonly prepare: () => Promise<unknown>,
  ) {}

  get active(): boolean {
    return this.choice !== null;
  }

  /** Open the panel, starting with `choice` if given. */
  open(choice?: LayerChoice): void {
    this.folded = false;
    this.makeRoom();
    void this.pick(choice ?? this.choice ?? { id: 'density' });
  }
  toggle(): void {
    if (this.box.hidden || this.folded) this.open();
    else this.close();
  }
  close(): void {
    this.choice = null;
    this.show(null);
    this.box.hidden = true;
  }
  /** Leave only the legend, for when something else needs the room. */
  fold(): void {
    if (this.box.hidden || this.folded) return;
    this.folded = true;
    this.render(this.legend);
  }
  /** The world has moved on: paint the same layer again. */
  refresh(): void {
    if (this.choice) void this.pick(this.choice);
  }

  private legend: LayerLegend | null = null;
  private async pick(choice: LayerChoice): Promise<void> {
    const w = this.world();
    if (!w) return;
    this.choice = choice;
    if (w.pieces && !w.pieces.detail) {
      this.box.hidden = false;
      this.box.replaceChildren(h('p', { class: 'layer-note' }, 'Reading the map…'));
      try {
        await this.prepare();
      } catch (e) {
        this.box.replaceChildren(h('p', { class: 'layer-note' }, (e as Error).message));
        return;
      }
      if (this.choice !== choice || this.world() !== w) return; // closed or changed meanwhile
    }
    if (choice.id === 'kind' && !choice.kind) choice.kind = this.kinds(w)[0]?.id;
    if (choice.id === 'technique' && choice.tech === undefined) {
      const crafts = [...(w.watch?.crafts ?? [])].sort((a, b) => b.holders - a.holders);
      choice.tech = crafts[0]?.tech ?? 0;
    }
    this.choice = choice;
    this.legend = this.show(choice);
    this.render(this.legend);
  }

  private kinds(w: World): { id: number; name: string; n: number }[] {
    const n = new Map<number, number>();
    for (let s = 0; s < w.life.count; s++) if (w.life.id[s]) n.set(w.life.species[s], (n.get(w.life.species[s]) ?? 0) + 1);
    return w.species.filter((s) => n.has(s.id)).map((s) => ({ id: s.id, name: s.name, n: n.get(s.id)! })).sort((a, b) => b.n - a.n);
  }

  private render(legend: LayerLegend | null): void {
    const w = this.world();
    const choice = this.choice;
    if (!w || !choice || !legend) return;
    this.box.hidden = false;
    this.box.classList.toggle('folded', this.folded);
    const close = h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Turn the layer off' }, '✕');
    close.addEventListener('click', () => this.close());
    const fold = h('button', { class: 'icon-btn', type: 'button', 'aria-label': this.folded ? 'Choose another layer' : 'Show only the legend', 'aria-expanded': String(!this.folded) }, this.folded ? '▴' : '▾');
    fold.addEventListener('click', () => {
      if (this.folded) return this.open();
      this.fold();
    });
    const head = h('div', { class: 'layer-head' }, h('b', {}, legend.title), fold, close);
    if (this.folded) return this.box.replaceChildren(head, this.scale(legend, 4) ?? '');

    const row = h('div', { class: 'layer-list', role: 'group', 'aria-label': 'Map layers' });
    for (const l of LAYERS) {
      const b = h('button', { type: 'button', class: `chip${l.id === choice.id ? ' on' : ''}`, 'aria-pressed': String(l.id === choice.id) }, h('span', { 'aria-hidden': 'true' }, l.icon), l.name);
      b.addEventListener('click', () => void this.pick({ id: l.id }));
      row.append(b);
    }
    const at = this.box.querySelector('.layer-list')?.scrollLeft ?? 0;
    const parts: Node[] = [head, row];
    if (choice.id === 'kind' || choice.id === 'flows') {
      const kinds = this.kinds(w);
      parts.push(this.select('Kind', [...(choice.id === 'flows' ? [{ value: 0, label: 'Every kind' }] : []), ...kinds.map((k) => ({ value: k.id, label: `${k.name} (${k.n.toLocaleString()})` }))], choice.kind ?? 0, (v) => void this.pick({ ...choice, kind: v || undefined })));
    }
    if (choice.id === 'technique') {
      const held = (t: number) => w.watch?.crafts.find((c) => c.tech === t)?.holders ?? 0;
      parts.push(this.select('Technique', TECHNIQUES.map((t, k) => ({ value: k, label: `${t.short}${held(k) ? ` (${held(k).toLocaleString()})` : ''}` })), choice.tech ?? 0, (v) => void this.pick({ ...choice, tech: v })));
    }
    parts.push(h('p', { class: 'layer-note' }, legend.note));
    const scale = this.scale(legend, 14);
    if (scale) parts.push(scale);
    this.box.replaceChildren(...parts);
    row.scrollLeft = at;
    const on = row.querySelector<HTMLElement>('.on')!;
    if (on.offsetLeft < row.scrollLeft || on.offsetLeft + on.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = on.offsetLeft - 24;
  }

  private select(label: string, options: { value: number; label: string }[], value: number, change: (v: number) => void): HTMLElement {
    const el = h('select', { 'aria-label': label }, ...options.map((o) => h('option', { value: String(o.value), ...(o.value === value ? { selected: '' } : {}) }, o.label)));
    el.addEventListener('change', () => change(Number(el.value)));
    return h('label', { class: 'layer-pick' }, h('span', {}, label), el);
  }

  private scale(legend: LayerLegend, most: number): HTMLElement | null {
    if (legend.ramp) {
      const bar = h('i', {});
      bar.style.background = `linear-gradient(90deg, ${legend.ramp.colours.join(', ')})`;
      return h('div', { class: 'layer-scale' }, bar, h('div', {}, ...legend.ramp.ticks.map((t) => h('span', {}, t))));
    }
    if (legend.swatches)
      return h(
        'div',
        { class: 'layer-swatches' },
        ...legend.swatches.slice(0, most).map((s) => {
          const dot = h('i', {});
          dot.style.background = s.colour;
          return h('span', {}, dot, s.label, h('em', {}, `${(s.share * 100).toFixed(s.share < 0.095 ? 1 : 0)}%`));
        }),
      );
    if (legend.arrows) return h('div', { class: 'layer-arrows' }, h('span', {}, h('i', { class: 'thin' }), `${legend.arrows.thin.toLocaleString()} animals`), h('span', {}, h('i', { class: 'thick' }), `${legend.arrows.thick.toLocaleString()} animals`));
    return null;
  }
}
