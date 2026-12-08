/**
 * The 3D view of the world. It only draws state decoded from a checkpoint —
 * it never simulates. Terrain shape comes from the seed; everything living on
 * it (vegetation, snow line, fires, storms) comes from the persisted fields.
 */
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { SEA_LEVEL, Water, biomeAt, hash2, lavaGlow, seasonalOffset, valueNoise, worldDate, type Replay, type World } from '@genesis/engine';
import { CreatureLayer, type Playback } from './creatures.ts';
import { DEPTH_RANGE, detailTerrain, makeClouds, makeSea, makeSky, puffTexture, type Clouds, type GroundShader } from './scenery.ts';

export type Quality = 'low' | 'medium' | 'high';

const QUALITY: Record<Quality, { step: number; trees: number; pixelRatio: number; rain: number; shadow: number; rocks: number; clouds: number }> = {
  low: { step: 4, trees: 1500, pixelRatio: 1, rain: 400, shadow: 0, rocks: 400, clouds: 6 },
  medium: { step: 2, trees: 5000, pixelRatio: 1.5, rain: 900, shadow: 2048, rocks: 1500, clouds: 10 },
  high: { step: 1, trees: 11000, pixelRatio: 2, rain: 1600, shadow: 4096, rocks: 3500, clouds: 14 },
};

const c = (hex: number) => new THREE.Color(hex);
const COL = {
  sand: c(0xd8c594),
  dry: c(0xb49f74),
  scrub: c(0x9c9a62),
  grass: c(0x7da44a),
  lush: c(0x4f8a3a),
  forest: c(0x2e5f2c),
  taiga: c(0x2f5a44),
  jungle: c(0x1f6a33),
  autumn: c(0xb5762c),
  tundra: c(0x8c8f72),
  rock: c(0x7c7770),
  snow: c(0xf2f5f7),
  wetland: c(0x55784e),
  fresh: c(0x3f86b4),
  seabedShallow: c(0xb9b287),
  seabedDeep: c(0x1b2b3a),
  ember: c(0xff6a1a),
  ash: c(0x4a4541),
  reef: c(0x3fc7c0),
  coral: c(0xe7877a),
  savanna: c(0xc2b25a),
  mangrove: c(0x3c6b3e),
  basalt: c(0x2b2a2c),
  lava: c(0xff4a12),
  badlands: c(0xb4673c),
  moor: c(0x7f6f78),
  alpine: c(0x93b35a),
};

export interface PickResult {
  x: number;
  y: number;
}

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: MapControls;
  private sun = new THREE.DirectionalLight(0xffffff, 2);
  private moon = new THREE.DirectionalLight(0x8fa8ff, 0);
  private hemi = new THREE.HemisphereLight(0xbfd8ff, 0x3a3326, 0.5);
  private terrain?: THREE.Mesh;
  private sea = makeSea();
  private sky = makeSky();
  private ground?: GroundShader;
  private depthTex?: THREE.DataTexture;
  private clouds?: Clouds;
  private rocks?: THREE.InstancedMesh;
  private time = 0;
  private intro?: { t: number; from: THREE.Vector3; to: THREE.Vector3 };
  private abyss?: THREE.Mesh;
  private trees: THREE.InstancedMesh[] = [];
  private fires?: THREE.Points;
  private volcano = new THREE.Group();
  private smoke?: THREE.Points;
  private lavaLight = new THREE.PointLight(0xff5a1a, 0, 0, 1.6);
  private stormGroup = new THREE.Group();
  private marker: THREE.Mesh;
  private rainSets: { points: THREE.Points; top: number; bottom: number }[] = [];
  private world?: World;
  private builtFor = '';
  private quality: Quality;
  private daylight = false;
  private dirty = true;
  private animating = false;
  private raf = 0;
  private hscale = 1;
  private focusAnim?: { from: THREE.Vector3; to: THREE.Vector3; t: number };
  private clock = new THREE.Clock();
  private creatures?: CreatureLayer;
  private replay: Replay | null = null;
  private selected = -1;
  private following = false;
  private lastLitTick = -1;
  private lastReported = -1;
  onPick?: (p: PickResult) => void;
  /** A creature was tapped. `live` is false if it died before the end of the recording. */
  onPickOrganism?: (slot: number, live: boolean) => void;
  /** Called a few times a second while the recording plays. */
  onPlayback?: (p: Playback) => void;

  constructor(private canvas: HTMLCanvasElement, quality: Quality) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: quality !== 'low', powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.camera = new THREE.PerspectiveCamera(48, 1, 1, 9000);
    this.controls = new MapControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.zoomToCursor = true;
    this.controls.addEventListener('change', () => (this.dirty = true));
    this.scene.add(this.sun, this.moon, this.hemi, this.stormGroup, this.sun.target, this.moon.target, this.volcano, this.sky.mesh, this.sea.mesh);
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The shadow map is redrawn only when the sun moves, not every frame.
    this.renderer.shadowMap.autoUpdate = false;
    this.scene.fog = new THREE.FogExp2(0x9cc3ea, 0.0009);

    this.marker = new THREE.Mesh(
      new THREE.RingGeometry(1.6, 2.3, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, depthTest: false }),
    );
    this.marker.renderOrder = 10;
    this.marker.visible = false;
    this.scene.add(this.marker);

    this.installPicking();
    window.addEventListener('resize', this.resize);
    this.resize();
    this.loop();
  }

  private resize = (): void => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].pixelRatio));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  };

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.builtFor = '';
    this.resize();
    if (this.world) {
      const replay = this.replay;
      this.setWorld(this.world);
      this.setReplay(replay);
    }
  }

  setDaylight(on: boolean): void {
    this.daylight = on;
    this.lastLitTick = -1;
    if (this.world) this.applyTimeOfDay(this.world);
    this.dirty = true;
  }

  /** Height in scene units of a cell's ground (or water surface for lakes). */
  private groundY(world: World, i: number): number {
    const s = world.stat;
    const h = s.water[i] === Water.Lake ? s.waterLevel[i] : s.height[i];
    const d = h - SEA_LEVEL;
    return d >= 0 ? d * this.hscale : d * this.hscale * 0.55;
  }

  /** Show a (new) checkpoint. Terrain geometry is reused when the planet is the same. */
  setWorld(world: World): void {
    const first = !this.world;
    this.world = world;
    const size = world.size;
    this.hscale = size * 0.3;
    const key = `${world.seed}:${size}:${this.quality}`;
    if (key !== this.builtFor) {
      this.buildTerrain(world);
      this.builtFor = key;
    }
    this.paintTerrain(world);
    this.buildTrees(world);
    this.buildRocks(world);
    this.buildClouds(world);
    this.buildFires(world);
    this.buildStorms(world);
    this.buildVolcano(world);
    this.applyTimeOfDay(world);
    this.replay = null;
    this.selected = -1;
    this.following = false;
    this.buildCreatures();
    if (first) {
      this.controls.target.set(0, 0, 0);
      // Pull back on tall, narrow screens so the whole landmass is in view.
      const fit = Math.max(1, 1.05 / this.camera.aspect);
      this.camera.position.set(0, size * 0.62 * fit, size * 0.78 * fit);
      this.controls.minDistance = size * 0.05;
      this.controls.maxDistance = size * 2.6;
      this.controls.update();
      // Arrive from high above and settle over the island.
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const to = this.camera.position.clone();
        this.intro = { t: 0, from: new THREE.Vector3(size * 0.9, size * 1.5 * fit, size * 1.7 * fit), to };
        this.camera.position.copy(this.intro.from);
      }
    }
    this.animating = true; // the sea, clouds and smoke are always moving
    this.dirty = true;
  }

  /** Attach the recording of the latest run; creatures then replay what they actually did. */
  setReplay(replay: Replay | null): void {
    this.replay = replay;
    this.buildCreatures();
  }

  private buildCreatures(): void {
    this.creatures?.dispose();
    this.creatures = undefined;
    const world = this.world;
    if (!world || (world.life.count === 0 && !this.replay)) return;
    this.creatures = new CreatureLayer(this.scene, world, this.replay, (cell) => this.groundY(world, cell), this.quality);
    this.lastLitTick = -1;
    this.dirty = true;
  }

  get playing(): boolean {
    return !!this.creatures && !this.creatures.paused;
  }

  setPaused(paused: boolean): void {
    if (this.creatures) this.creatures.paused = paused;
  }

  /** Highlight a creature; optionally keep the camera on it. */
  selectOrganism(slot: number, follow: boolean): void {
    this.selected = slot;
    this.following = follow;
    if (slot >= 0 && follow && this.world) {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const want = this.world.size * 0.09;
      if (offset.length() > want) offset.setLength(want);
      this.camera.position.copy(this.controls.target).add(offset);
    }
    if (slot < 0) this.marker.visible = false;
    this.dirty = true;
  }

  /** A living member of a species (for "show me one"), or -1. */
  findMember(speciesId: number, nth: number): number {
    const L = this.world?.life;
    if (!L) return -1;
    const members: number[] = [];
    for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.species[s] === speciesId) members.push(s);
    return members.length ? members[nth % members.length] : -1;
  }

  private buildTerrain(world: World): void {
    const size = world.size;
    const step = QUALITY[this.quality].step;
    const n = Math.floor((size - 1) / step) + 1;
    const pos = new Float32Array(n * n * 3);
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const x = Math.min(size - 1, gx * step);
        const y = Math.min(size - 1, gy * step);
        const k = (gy * n + gx) * 3;
        pos[k] = x - size / 2;
        pos[k + 1] = this.groundY(world, y * size + x);
        pos[k + 2] = y - size / 2;
      }
    }
    const idx = new Uint32Array((n - 1) * (n - 1) * 6);
    let t = 0;
    for (let gy = 0; gy < n - 1; gy++) {
      for (let gx = 0; gx < n - 1; gx++) {
        const a = gy * n + gx;
        const b = a + 1;
        const d = a + n;
        const e = d + 1;
        idx[t++] = a;
        idx[t++] = d;
        idx[t++] = b;
        idx[t++] = b;
        idx[t++] = d;
        idx[t++] = e;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
    geo.setAttribute('aWater', new THREE.BufferAttribute(new Float32Array(n * n), 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.userData = { n, step };

    if (this.terrain) {
      this.scene.remove(this.terrain);
      this.terrain.geometry.dispose();
    }
    let mat = this.terrain?.material as THREE.MeshStandardMaterial | undefined;
    if (!mat) {
      mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 });
      this.ground = detailTerrain(mat);
    }
    this.terrain = new THREE.Mesh(geo, mat);
    this.terrain.castShadow = true;
    this.terrain.receiveShadow = true;
    this.scene.add(this.terrain);

    // Sun shadows, covering the whole island.
    const shadow = QUALITY[this.quality].shadow;
    this.renderer.shadowMap.enabled = shadow > 0;
    this.sun.castShadow = shadow > 0;
    if (shadow > 0) {
      const cam = this.sun.shadow.camera;
      const half = size * 0.74;
      cam.left = -half;
      cam.right = half;
      cam.top = half;
      cam.bottom = -half;
      cam.near = size * 0.1;
      cam.far = size * 3.2;
      cam.updateProjectionMatrix();
      if (this.sun.shadow.mapSize.x !== shadow) {
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
        this.sun.shadow.mapSize.set(shadow, shadow);
      }
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = (size * 1.6) / shadow + 0.6;
    }

    // The sea reads the seabed around sea level to pale over shallows and break on the shore.
    const depth = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const h = world.stat.water[i] === Water.Ocean ? world.stat.height[i] : Math.max(world.stat.height[i], SEA_LEVEL + 0.01);
      depth[i] = Math.max(0, Math.min(255, Math.round(((h - SEA_LEVEL) / DEPTH_RANGE) * 127.5 + 127.5)));
    }
    this.depthTex?.dispose();
    this.depthTex = new THREE.DataTexture(depth, size, size, THREE.RedFormat, THREE.UnsignedByteType);
    this.depthTex.magFilter = this.depthTex.minFilter = THREE.LinearFilter;
    this.depthTex.needsUpdate = true;
    this.sea.uniforms.uDepth.value = this.depthTex;
    this.sea.uniforms.uSize.value = size;
    this.sea.mesh.scale.set(size * 8, 1, size * 8);
    this.sea.mesh.position.y = 0;
    // A deep floor beyond the map edge, so open ocean looks the same inside and outside the simulated area.
    if (!this.abyss) {
      this.abyss = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: COL.seabedDeep }));
      this.scene.add(this.abyss);
    }
    this.abyss.scale.set(size * 8, 1, size * 8);
    this.abyss.position.y = -SEA_LEVEL * this.hscale * 0.55 - 0.5;
  }

  /** Vertex colours from the persisted fields: vegetation, moisture, snow line, fire. */
  private paintTerrain(world: World): void {
    if (!this.terrain) return;
    const geo = this.terrain.geometry;
    const { n, step } = geo.userData as { n: number; step: number };
    const colors = geo.getAttribute('color') as THREE.BufferAttribute;
    const arr = colors.array as Float32Array;
    const fresh = geo.getAttribute('aWater') as THREE.BufferAttribute;
    const size = world.size;
    const s = world.stat;
    const date = worldDate(world.tick);
    const seasonT = seasonalOffset(date.yearPhase);
    const autumn = date.seasonIndex === 2 ? 1 : date.seasonIndex === 3 ? 0.35 : 0;
    const glow = lavaGlow(world);
    const col = new THREE.Color();
    for (let gy = 0; gy < n; gy++) {
      for (let gx = 0; gx < n; gx++) {
        const x = Math.min(size - 1, gx * step);
        const y = Math.min(size - 1, gy * step);
        const i = y * size + x;
        const w = s.water[i];
        if (w === Water.Ocean) {
          const depth = Math.min(1, (SEA_LEVEL - s.height[i]) / 0.16);
          col.copy(COL.seabedShallow).lerp(COL.seabedDeep, Math.sqrt(depth));
          if (biomeAt(world, i) === 17) col.copy(COL.reef).lerp(COL.coral, hash2(world.seed ^ 0xc0, x >> 1, y >> 1) > 0.78 ? 0.6 : 0.05);
        } else if (w === Water.Lake || w === Water.River) {
          col.copy(COL.fresh);
          if (w === Water.River) col.lerp(COL.grass, 0.25 * (1 - s.river[i] / 255));
        } else {
          const v = world.vegetation[i] / 255;
          const m = world.moisture[i] / 255;
          const t = s.baseTemp[i];
          const b = biomeAt(world, i);
          // Bare ground by climate…
          if (b === 3) col.copy(COL.sand);
          else col.copy(COL.sand).lerp(COL.dry, Math.min(1, s.rainBase[i] * 3 + m));
          if (t < 2) col.lerp(COL.tundra, Math.min(1, (2 - t) / 8));
          // …covered by whatever is actually growing there.
          const canopy = t < 5 ? COL.taiga : t > 19 && m > 0.55 ? COL.jungle : COL.forest;
          if (v > 0.02) {
            const green = col.clone();
            green.copy(v < 0.2 ? COL.scrub : COL.grass);
            if (v > 0.3) green.lerp(COL.lush, Math.min(1, (v - 0.3) / 0.17));
            if (v > 0.47) green.lerp(canopy, Math.min(1, (v - 0.47) / 0.25));
            if (autumn > 0 && t > 4 && t < 20 && v > 0.3) green.lerp(COL.autumn, 0.45 * autumn);
            col.lerp(green, Math.min(1, v * 5));
          }
          if (b === 10) col.lerp(COL.wetland, 0.5);
          else if (b === 14) col.lerp(COL.savanna, 0.55);
          else if (b === 15) col.lerp(COL.mangrove, 0.7);
          else if (b === 19) col.lerp(COL.badlands, 0.75);
          else if (b === 20) col.lerp(COL.moor, 0.5);
          else if (b === 18) col.lerp(COL.alpine, 0.45);
          // Dark basalt on the upper cone, streaked where old lava flows ran; fresh lava glows.
          const vol = s.volcanic[i];
          if (vol > 165) col.lerp(COL.basalt, Math.max(0, Math.min(1, ((vol - 165) / 90) * (0.55 + 0.45 * valueNoise(world.seed ^ 0x1a7a, x / 3, y / 3)) * (1 - v * 1.5))));
          if (glow > 0 && vol > 150 && world.vegetation[i] === 0) col.lerp(COL.lava, glow * Math.min(1, (vol - 150) / 60));
          // Rock shows through on steep ground.
          const steep = s.slope[i];
          if (steep > 0.35) col.lerp(COL.rock, Math.min(1, (steep - 0.35) * 2.2) * (1 - v * 0.6));
          // Snow follows today's temperature, so the snow line moves with the seasons.
          const now = t + seasonT;
          if (now < 0) col.lerp(COL.snow, Math.min(1, -now / 6));
          if (world.burnFlag[i]) col.copy(COL.ember);
          else if (world.vegetation[i] < 12 && world.soil[i] > 0 && s.rainBase[i] > 0.3 && m < 0.35 && t > 6) col.lerp(COL.ash, 0.15);
          const jitter = 0.94 + hash2(world.seed, x, y) * 0.12;
          col.multiplyScalar(jitter);
        }
        (fresh.array as Float32Array)[gy * n + gx] = w === Water.Lake || w === Water.River ? 1 : 0;
        const k = (gy * n + gx) * 3;
        arr[k] = col.r;
        arr[k + 1] = col.g;
        arr[k + 2] = col.b;
      }
    }
    colors.needsUpdate = true;
    fresh.needsUpdate = true;
  }

  private buildTrees(world: World): void {
    for (const t of this.trees) {
      this.scene.remove(t);
      t.dispose();
      (t.material as THREE.Material).dispose();
    }
    this.trees = [];
    const size = world.size;
    const max = QUALITY[this.quality].trees;
    let forest = 0;
    for (let i = 0; i < size * size; i++) if (world.vegetation[i] >= 120 && world.stat.water[i] === Water.Land) forest++;
    if (forest === 0) return;
    const p = Math.min(1, max / forest);
    const geos = Viewer.treeGeos();
    const make = (g: THREE.BufferGeometry) => {
      const m = new THREE.InstancedMesh(g, new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, flatShading: true, vertexColors: true }), Math.min(max, forest));
      m.count = 0;
      return m;
    };
    const conifers = make(geos.conifer);
    const broad = make(geos.broad);
    const palms = make(geos.palm);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();
    const date = worldDate(world.tick);
    const autumn = date.seasonIndex === 2 ? 1 : date.seasonIndex === 3 ? 0.35 : 0;
    const seasonT = seasonalOffset(date.yearPhase);
    let total = 0;
    for (let y = 0; y < size && total < max; y++) {
      for (let x = 0; x < size && total < max; x++) {
        const i = y * size + x;
        const v = world.vegetation[i];
        if (v < 120 || world.stat.water[i] !== Water.Land || world.burnFlag[i]) continue;
        const r = hash2(world.seed ^ 0x51ed, x, y);
        if (r > p) continue;
        const t = world.stat.baseTemp[i];
        const b = biomeAt(world, i);
        const jx = hash2(world.seed ^ 0x77, x, y) - 0.5;
        const jz = hash2(world.seed ^ 0x99, x, y) - 0.5;
        const sc = (0.9 + (v - 120) / 110) * (0.8 + r * 0.5) * (size / 512) * 1.5;
        const mesh = t < 5 || b === 8 ? conifers : b === 15 || (t > 21 && world.stat.height[i] < SEA_LEVEL + 0.012) ? palms : broad;
        pos.set(x - size / 2 + jx * 0.8, this.groundY(world, i) - 0.05, y - size / 2 + jz * 0.8);
        e.set(jx * 0.12, r * Math.PI * 2, jz * 0.12);
        q.setFromEuler(e);
        if (mesh === conifers) scl.set(sc * 0.85, sc * 1.45, sc * 0.85);
        else if (mesh === palms) scl.set(sc, sc * 1.2, sc);
        else scl.set(sc * 1.1, sc * (0.9 + jz * 0.3), sc * 1.1);
        mesh.setMatrixAt(mesh.count, m4.compose(pos, q, scl));
        col.copy(t < 5 ? COL.taiga : t > 19 ? COL.jungle : COL.forest).multiplyScalar(0.75 + r * 0.5);
        if (b === 15) col.lerp(COL.mangrove, 0.5);
        if (autumn > 0 && t > 4 && t < 20 && mesh === broad) col.lerp(COL.autumn, 0.6 * autumn * (0.5 + jx));
        if (t + seasonT < -2) col.lerp(COL.snow, 0.55);
        mesh.setColorAt(mesh.count, col);
        mesh.count++;
        total++;
      }
    }
    for (const mesh of [conifers, broad, palms]) {
      if (mesh.count === 0) {
        mesh.dispose();
        (mesh.material as THREE.Material).dispose();
        continue;
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.trees.push(mesh);
      this.scene.add(mesh);
    }
  }

  /** Tree shapes; the trunk is painted brown through vertex colours so the instance colour only tints the leaves. */
  private static treeGeoCache?: { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry; palm: THREE.BufferGeometry };
  private static treeGeos(): { conifer: THREE.BufferGeometry; broad: THREE.BufferGeometry; palm: THREE.BufferGeometry } {
    if (Viewer.treeGeoCache) return Viewer.treeGeoCache;
    const paint = (g: THREE.BufferGeometry, rgb: [number, number, number]) => {
      const geo = g.index ? g.toNonIndexed() : g;
      geo.deleteAttribute('uv');
      const n = geo.getAttribute('position').count;
      const col = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) col.set(rgb, k * 3);
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return geo;
    };
    const bark: [number, number, number] = [1.1, 0.75, 0.55];
    const trunk = (h: number, r: number) => paint(new THREE.CylinderGeometry(r * 0.7, r, h, 5).translate(0, h / 2, 0), bark);
    const conifer = mergeGeometries([
      trunk(0.45, 0.09),
      paint(new THREE.ConeGeometry(0.6, 0.95, 6).translate(0, 0.75, 0), [1, 1, 1]),
      paint(new THREE.ConeGeometry(0.45, 0.8, 6).translate(0, 1.2, 0), [1.08, 1.08, 1.08]),
      paint(new THREE.ConeGeometry(0.28, 0.55, 6).translate(0, 1.6, 0), [1.15, 1.15, 1.15]),
    ])!;
    const broad = mergeGeometries([
      trunk(0.7, 0.1),
      paint(new THREE.IcosahedronGeometry(0.55, 0).scale(1, 0.85, 1).translate(0, 1.05, 0), [1, 1, 1]),
      paint(new THREE.IcosahedronGeometry(0.36, 0).translate(0.25, 1.3, 0.1), [1.12, 1.12, 1.12]),
      paint(new THREE.IcosahedronGeometry(0.32, 0).translate(-0.22, 1.25, -0.15), [0.92, 0.92, 0.92]),
    ])!;
    const fronds: THREE.BufferGeometry[] = [paint(new THREE.CylinderGeometry(0.05, 0.08, 1.4, 5).translate(0, 0.7, 0).rotateZ(0.08), bark)];
    for (let k = 0; k < 6; k++) {
      const f = new THREE.ConeGeometry(0.12, 0.85, 3).rotateZ(Math.PI / 2 + 0.35).translate(0.42, 1.38, 0).rotateY((k / 6) * Math.PI * 2);
      fronds.push(paint(f, [1.05, 1.05, 1.05]));
    }
    const palm = mergeGeometries(fronds)!;
    for (const g of [conifer, broad, palm]) g.computeVertexNormals();
    Viewer.treeGeoCache = { conifer, broad, palm };
    return Viewer.treeGeoCache;
  }

  private buildFires(world: World): void {
    if (this.fires) {
      this.scene.remove(this.fires);
      this.fires.geometry.dispose();
      (this.fires.material as THREE.Material).dispose();
      this.fires = undefined;
    }
    const cells = world.burnCells;
    if (cells.length === 0) return;
    const count = Math.min(cells.length, 3000);
    const pos = new Float32Array(count * 3);
    const size = world.size;
    for (let k = 0; k < count; k++) {
      const i = cells[Math.floor((k * cells.length) / count)];
      pos[k * 3] = (i % size) - size / 2;
      pos[k * 3 + 1] = this.groundY(world, i) + 1.2;
      pos[k * 3 + 2] = Math.floor(i / size) - size / 2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.fires = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: 0xff8a2a, size: 3.2, sizeAttenuation: true, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.scene.add(this.fires);
  }

  private buildStorms(world: World): void {
    for (const ch of [...this.stormGroup.children]) {
      this.stormGroup.remove(ch);
      const m = ch as THREE.Mesh;
      m.geometry?.dispose();
      (m.material as THREE.Material)?.dispose();
    }
    this.rainSets = [];
    const size = world.size;
    const cloudY = this.hscale * 0.62 + 18;
    for (const st of world.storms) {
      const cloud = new THREE.Mesh(
        new THREE.SphereGeometry(1, 20, 10),
        new THREE.MeshStandardMaterial({ color: 0x4d5560, transparent: true, opacity: 0.78, roughness: 1, depthWrite: false }),
      );
      cloud.scale.set(st.r, st.r * 0.16, st.r);
      cloud.position.set(st.x - size / 2, cloudY, st.y - size / 2);
      this.stormGroup.add(cloud);

      const drops = Math.round(QUALITY[this.quality].rain * (0.5 + st.power * 0.5));
      const pos = new Float32Array(drops * 3);
      for (let k = 0; k < drops; k++) {
        const a = hash2(st.id, k, 1) * Math.PI * 2;
        const rr = Math.sqrt(hash2(st.id, k, 2)) * st.r * 0.92;
        pos[k * 3] = cloud.position.x + Math.cos(a) * rr;
        pos[k * 3 + 1] = hash2(st.id, k, 3) * cloudY;
        pos[k * 3 + 2] = cloud.position.z + Math.sin(a) * rr;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const points = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xa9c4e2, size: 0.7, transparent: true, opacity: 0.4, depthWrite: false }));
      this.stormGroup.add(points);
      this.rainSets.push({ points, top: cloudY, bottom: 0 });
    }
  }

  /** Boulders on steep, rocky, volcanic and badland ground. */
  private buildRocks(world: World): void {
    if (this.rocks) {
      this.scene.remove(this.rocks);
      this.rocks.dispose();
      (this.rocks.material as THREE.Material).dispose();
      this.rocks = undefined;
    }
    const size = world.size;
    const s = world.stat;
    const max = QUALITY[this.quality].rocks;
    const spots: number[] = [];
    for (let i = 0; i < size * size; i++) {
      if (s.water[i] !== Water.Land) continue;
      const rocky = s.slope[i] > 0.42 || s.volcanic[i] > 170 || (s.rainBase[i] < 0.2 && s.slope[i] > 0.18);
      if (rocky && hash2(world.seed ^ 0x70c, i % size, (i / size) | 0) < 0.16) spots.push(i);
    }
    if (!spots.length) return;
    const keep = Math.min(1, max / spots.length);
    if (!Viewer.rockGeo) {
      const g = new THREE.DodecahedronGeometry(0.5, 0);
      g.scale(1, 0.7, 0.85);
      Viewer.rockGeo = g;
    }
    const mesh = new THREE.InstancedMesh(Viewer.rockGeo, new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, flatShading: true }), Math.min(max, spots.length));
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const col = new THREE.Color();
    let count = 0;
    for (const i of spots) {
      if (count >= mesh.count) break;
      const x = i % size;
      const y = (i / size) | 0;
      const r = hash2(world.seed ^ 0x3311, x, y);
      if (r > keep) continue;
      const k = (0.7 + hash2(world.seed ^ 0x99aa, x, y) * 1.8) * (size / 512);
      pos.set(x - size / 2 + r - 0.5, this.groundY(world, i) + k * 0.12, y - size / 2 + hash2(world.seed ^ 0x12, x, y) - 0.5);
      e.set(r * 6.3, r * 40, r * 17);
      q.setFromEuler(e);
      scl.set(k * (0.8 + r), k, k * (1.3 - r * 0.5));
      mesh.setMatrixAt(count, m4.compose(pos, q, scl));
      col.copy(s.volcanic[i] > 170 ? COL.basalt : s.rainBase[i] < 0.2 ? COL.badlands : COL.rock).multiplyScalar(0.7 + r * 0.5);
      mesh.setColorAt(count, col);
      count++;
    }
    mesh.count = count;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.rocks = mesh;
    this.scene.add(mesh);
  }
  private static rockGeo?: THREE.BufferGeometry;

  private buildClouds(world: World): void {
    if (this.clouds) {
      this.scene.remove(this.clouds.group);
      this.clouds.material.dispose();
    }
    this.clouds = makeClouds(world.size, QUALITY[this.quality].clouds, world.seed);
    this.scene.add(this.clouds.group);
  }

  /** Smoke over the crater (thicker as pressure builds and after an eruption) and the glow of fresh lava. */
  private buildVolcano(world: World): void {
    if (this.smoke) {
      this.volcano.remove(this.smoke);
      this.smoke.geometry.dispose();
      (this.smoke.material as THREE.Material).dispose();
      this.smoke = undefined;
    }
    this.volcano.remove(this.lavaLight);
    const v = world.stat.volcano;
    if (!v || !world.volcano) return;
    const size = world.size;
    const cx = Math.round(v.x);
    const cy = Math.round(v.y);
    const top = this.groundY(world, Math.min(size - 1, Math.max(0, cy)) * size + Math.min(size - 1, Math.max(0, cx)));
    this.volcano.position.set(v.x - size / 2, Math.max(0, top), v.y - size / 2);
    const glow = lavaGlow(world);
    const unrest = Math.min(1, Math.max(0, (world.volcano.pressure - 60) / 100));
    const thickness = Math.max(glow, unrest);
    const count = Math.round(40 + 260 * thickness);
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let k = 0; k < count; k++) {
      seed[k] = hash2(world.seed ^ 0x5e0, k, 1);
      pos[k * 3 + 1] = seed[k];
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.userData = { seed, height: v.r * (0.9 + 1.4 * thickness), spread: v.r * 0.35, t: 0 };
    const mat = new THREE.PointsMaterial({
      size: Math.max(4, v.r * 0.32),
      map: puffTexture(),
      color: glow > 0.3 ? 0x5a504c : 0xd8d4cf,
      transparent: true,
      opacity: 0.35 + 0.35 * thickness,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.smoke = new THREE.Points(geo, mat);
    this.smoke.frustumCulled = false;
    this.volcano.add(this.smoke);
    if (glow > 0) {
      this.lavaLight.intensity = glow * size * 9;
      this.lavaLight.position.set(0, v.r * 0.25, 0);
      this.volcano.add(this.lavaLight);
    }
  }

  /** Smoke rises, drifts downwind and spreads; each puff loops back to the crater. */
  private animateSmoke(dt: number): void {
    const smoke = this.smoke;
    if (!smoke) return;
    const u = smoke.geometry.userData as { seed: Float32Array; height: number; spread: number; t: number };
    u.t += dt;
    const a = smoke.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = a.array as Float32Array;
    for (let k = 0; k < u.seed.length; k++) {
      const life = (u.seed[k] + u.t * 0.05) % 1;
      const ang = u.seed[k] * 97.3;
      const r = u.spread * (0.15 + life * 1.3);
      arr[k * 3] = Math.cos(ang) * r * 0.6 + life * u.spread * 1.6;
      arr[k * 3 + 1] = life * u.height;
      arr[k * 3 + 2] = Math.sin(ang) * r * 0.6 + life * u.spread * 0.5;
    }
    a.needsUpdate = true;
  }

  /** Light the scene for the checkpoint's time of day (or neutral daylight if requested). */
  private applyTimeOfDay(world: World, tick = world.tick): void {
    const d = worldDate(tick);
    const phase = this.daylight ? 0.44 : d.dayPhase;
    const ang = (phase - 0.25) * Math.PI * 2;
    const elev = Math.sin(ang);
    const size = world.size;
    this.sun.position.set(Math.cos(ang) * size, Math.max(0.05, elev) * size * 0.9, size * 0.35);
    this.moon.position.set(-Math.cos(ang) * size, Math.max(0.2, -elev) * size * 0.9, -size * 0.3);
    const day = THREE.MathUtils.smoothstep(elev, -0.12, 0.25);
    const dusk = Math.max(0, 1 - Math.abs(elev) / 0.3) * (elev > -0.15 ? 1 : 0);
    this.sun.intensity = 2.6 * day;
    this.sun.color.setHex(0xfff4e0).lerp(c(0xff9a55), dusk * 0.85);
    this.moon.intensity = 1.1 * (1 - day);
    this.hemi.intensity = 0.5 + 0.3 * day;
    this.hemi.color.setHex(0x7088c0).lerp(c(0xbfd8ff), day);
    // Sky: deep blue overhead, pale at the horizon, warm at dawn and dusk, near black at night.
    const horizon = c(0x0b1226).lerp(c(0xa8cdee), day).lerp(c(0xf2a26a), dusk * 0.6);
    const top = c(0x04070f).lerp(c(0x2f6fc4), day).lerp(c(0x6a5a9a), dusk * 0.25);
    if (world.drought.active) horizon.lerp(c(0xd9c9a0), 0.22 * day);
    this.scene.background = null;
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(horizon);
    fog.density = 0.5 / (size * 1.6);
    const su = this.sky.uniforms;
    su.uTop.value.copy(top);
    su.uHorizon.value.copy(horizon);
    su.uSunDir.value.copy(this.sun.position).normalize();
    su.uMoonDir.value.copy(this.moon.position).normalize();
    su.uSunCol.value.copy(this.sun.color);
    su.uNight.value = 1 - day;
    const wu = this.sea.uniforms;
    wu.uSunDir.value.copy(day > 0.02 ? this.sun.position : this.moon.position).normalize();
    wu.uSunCol.value.copy(day > 0.02 ? this.sun.color : c(0x9db4ff)).multiplyScalar(day > 0.02 ? 1 : 0.35);
    wu.uSky.value.copy(horizon).lerp(top, 0.35);
    wu.uLight.value = 0.16 + 0.84 * day;
    wu.uFogColor.value.copy(horizon);
    wu.uFogDensity.value = fog.density;
    (this.abyss!.material as THREE.MeshBasicMaterial).color.copy(COL.seabedDeep).multiplyScalar(0.35 + 0.65 * day);
    if (this.clouds) this.clouds.material.color.copy(c(0x39435c).lerp(c(0xffffff), day).lerp(c(0xffc9a0), dusk * 0.5));
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Move the camera to look at a cell and drop a marker on it. */
  focus(x: number, y: number, zoom = true): void {
    if (!this.world) return;
    const size = this.world.size;
    const i = Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x));
    const gy = Math.max(0, this.groundY(this.world, i));
    const to = new THREE.Vector3(x - size / 2, gy, y - size / 2);
    this.marker.position.set(to.x, gy + 0.6, to.z);
    this.marker.scale.setScalar(Math.max(1, size / 200));
    this.marker.visible = true;
    if (zoom) {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const want = size * 0.28;
      if (offset.length() > want) offset.setLength(want);
      this.focusAnim = { from: this.controls.target.clone(), to, t: 0 };
      (this.focusAnim as { offset?: THREE.Vector3 }).offset = offset;
    }
    this.dirty = true;
  }

  /** Ask for a redraw on the next frame (e.g. after the page layout changed). */
  invalidate(): void {
    this.dirty = true;
  }

  clearMarker(): void {
    this.selected = -1;
    this.following = false;
    this.marker.visible = false;
    this.dirty = true;
  }

  private installPicking(): void {
    let down: { x: number; y: number; t: number } | null = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.intro = undefined; // the visitor has taken the camera
    });
    this.canvas.addEventListener('wheel', () => (this.intro = undefined), { passive: true });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || !this.world || !this.terrain) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const held = performance.now() - down.t;
      down = null;
      if (moved > 7 || held > 450) return;
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.camera);
      const hit = ray.intersectObject(this.terrain, false)[0];
      if (!hit) return;
      const size = this.world.size;
      if (this.creatures) {
        const reach = Math.max(1.6, this.camera.position.distanceTo(hit.point) * 0.02);
        const slot = this.creatures.nearest(hit.point.x, hit.point.z, reach);
        if (slot >= 0) {
          this.selectOrganism(slot, false);
          this.onPickOrganism?.(slot, this.creatures.isLiveOccupant(slot));
          return;
        }
      }
      this.selected = -1;
      const x = Math.min(size - 1, Math.max(0, Math.round(hit.point.x + size / 2)));
      const y = Math.min(size - 1, Math.max(0, Math.round(hit.point.z + size / 2)));
      this.focus(x, y, false);
      this.onPick?.({ x, y });
    });
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, this.clock.getDelta());
    if (this.focusAnim) {
      const f = this.focusAnim as { from: THREE.Vector3; to: THREE.Vector3; t: number; offset: THREE.Vector3 };
      f.t = Math.min(1, f.t + dt * 1.6);
      const e = f.t * f.t * (3 - 2 * f.t);
      this.controls.target.lerpVectors(f.from, f.to, e);
      this.camera.position.copy(this.controls.target).add(f.offset);
      if (f.t >= 1) this.focusAnim = undefined;
      this.dirty = true;
    }
    if (this.creatures && this.world && !document.hidden) {
      this.creatures.update(dt);
      const pb = this.creatures.playback;
      if (pb) {
        // The sun follows the recording's own clock.
        const lit = Math.floor(pb.tick / 3);
        if (!this.daylight && lit !== this.lastLitTick) {
          this.lastLitTick = lit;
          this.applyTimeOfDay(this.world, pb.tick);
        }
        const rep = Math.floor(pb.tick);
        if (rep !== this.lastReported) {
          this.lastReported = rep;
          this.onPlayback?.(pb);
        }
      }
      if (this.selected >= 0) {
        const c = this.creatures;
        if (c.shown[this.selected]) {
          this.marker.visible = true;
          this.marker.position.set(c.px[this.selected], c.py[this.selected] + 0.4, c.pz[this.selected]);
          this.marker.scale.setScalar(Math.max(0.8, this.world.size / 420));
          if (this.following && !this.focusAnim) {
            const t = this.controls.target;
            const dx = c.px[this.selected] - t.x;
            const dy = c.py[this.selected] - t.y;
            const dz = c.pz[this.selected] - t.z;
            const k = Math.min(1, dt * 4);
            t.x += dx * k;
            t.y += dy * k;
            t.z += dz * k;
            this.camera.position.x += dx * k;
            this.camera.position.y += dy * k;
            this.camera.position.z += dz * k;
          }
        } else this.marker.visible = false;
      }
      this.dirty = true;
    }
    if (this.intro) {
      const it = this.intro;
      it.t = Math.min(1, it.t + dt / 3.2);
      const e = 1 - Math.pow(1 - it.t, 3);
      this.camera.position.lerpVectors(it.from, it.to, e);
      if (it.t >= 1) this.intro = undefined;
      this.dirty = true;
    }
    if (this.animating && !document.hidden) {
      this.time += dt;
      this.sea.uniforms.uTime.value = this.time;
      this.sky.uniforms.uTime.value = this.time;
      if (this.ground) this.ground.uTime.value = this.time;
      this.clouds?.update(dt);
      for (const set of this.rainSets) {
        const a = set.points.geometry.getAttribute('position') as THREE.BufferAttribute;
        const arr = a.array as Float32Array;
        for (let k = 1; k < arr.length; k += 3) {
          arr[k] -= dt * 70;
          if (arr[k] < set.bottom) arr[k] += set.top;
        }
        a.needsUpdate = true;
      }
      this.animateSmoke(dt);
      if (this.fires) (this.fires.material as THREE.PointsMaterial).size = 2.6 + Math.sin(performance.now() / 90) * 0.7 + Math.sin(performance.now() / 37) * 0.4;
      this.dirty = true;
    }
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty || document.hidden) return;
    this.dirty = false;
    this.sky.mesh.position.copy(this.camera.position);
    this.sky.mesh.scale.setScalar(this.camera.far * 0.9);
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
