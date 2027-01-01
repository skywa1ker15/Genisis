/**
 * The 3D view of the world. It only draws state decoded from a checkpoint —
 * it never simulates. Terrain shape comes from the seed; everything living on
 * it (vegetation, snow line, fires, storms) comes from the persisted fields.
 */
import * as THREE from 'three';
import { MapControls } from 'three/examples/jsm/controls/MapControls.js';
import { TICKS_PER_DAY, stillRecording, worldDate, type Spell, type World } from '@genesis/engine';
import type { Playing } from './coats.ts';
import { CreatureLayer, type Playback } from './creatures.ts';
import { FloraLayer } from './flora.ts';
import { LayerOverlay, MindMarks, type LayerChoice, type LayerLegend, type Place, type Tie } from './layers.ts';
import { GroundMaps, groundMaterial, terrainGeometry } from './ground.ts';
import { Pace } from './pace.ts';
import { makePost, type Post } from './post.ts';
import { makeAir, makeSea, makeSky, type Sea } from './scenery.ts';
import { QUALITY, type Quality, type SceneData } from './scene-data.ts';
import { primeSurface, surfaceTextures } from './textures.ts';
import { Vfx, smokeColumns } from './vfx.ts';
import { Weather, spellPlace } from './weather.ts';

/** Soft shadow edges from four reads of the shadow map, blended, where three.js takes sixteen: every pixel of the ground pays for these. */
{
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment;
  const from = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_PCF_SOFT )');
  const to = chunk.indexOf('#elif defined( SHADOWMAP_TYPE_VSM )', from);
  if (from > 0 && to > from)
    THREE.ShaderChunk.shadowmap_pars_fragment = `${chunk.slice(0, from)}#elif defined( SHADOWMAP_TYPE_PCF_SOFT )
			vec2 at = shadowCoord.xy * shadowMapSize - 0.5;
			vec2 f = fract( at );
			vec2 uv = ( floor( at ) + 0.5 ) / shadowMapSize;
			vec2 d = 1.0 / shadowMapSize;
			shadow = mix(
				mix( texture2DCompare( shadowMap, uv, shadowCoord.z ), texture2DCompare( shadowMap, uv + vec2( d.x, 0.0 ), shadowCoord.z ), f.x ),
				mix( texture2DCompare( shadowMap, uv + vec2( 0.0, d.y ), shadowCoord.z ), texture2DCompare( shadowMap, uv + d, shadowCoord.z ), f.x ),
				f.y );
		${chunk.slice(to)}`;
}

const TMP = new THREE.Color();
const REVEAL = new THREE.Vector3();
const SPOT = new THREE.Vector3();
const HEAT = new THREE.Vector4();
const AT = new THREE.Vector3();

/** The renderer's own filmic curve (ACES, as three.js applies it), for colours it does not reach. */
function toneCurve(col: THREE.Color, exposure: number): void {
  const e = exposure / 0.6;
  const r = (0.59719 * col.r + 0.35458 * col.g + 0.04823 * col.b) * e;
  const g = (0.076 * col.r + 0.90834 * col.g + 0.01566 * col.b) * e;
  const b = (0.0284 * col.r + 0.13383 * col.g + 0.83777 * col.b) * e;
  const f = (v: number) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
  const [x, y, z] = [f(r), f(g), f(b)];
  const k = (v: number) => Math.min(1, Math.max(0, v));
  col.setRGB(k(1.60475 * x - 0.53108 * y - 0.07367 * z), k(-0.10208 * x + 1.10813 * y - 0.00605 * z), k(-0.00327 * x - 0.07276 * y + 1.07602 * z));
}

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
  /** A plain copy of the land, drawn only into the shadow map. */
  private shade?: THREE.Mesh;
  private heightMap?: THREE.DataTexture;
  private land = { x: 0, z: 0, reach: 1, wide: 1, deep: 1 };
  private maps?: GroundMaps;
  private heights = new Float32Array(0);
  private air = makeAir();
  private sea!: Sea;
  private sky!: THREE.Mesh;
  private weather!: Weather;
  private vfx!: Vfx;
  private post: Post | null = null;
  private flashLight?: THREE.PointLight;
  private flora?: FloraLayer;
  private floraQuality?: Quality;
  private time = 0;
  private intro?: { t: number; from: THREE.Vector3; to: THREE.Vector3 };
  private marker: THREE.Mesh;
  /** Share of the full sharpness drawn, and ticks of world time between redrawn shadows: both give way when the device cannot keep up. */
  private sharpness = 1;
  private shadowTicks = 3;
  readonly pace = new Pace((e) => this.ease(e));
  private world?: World;
  /** Nothing is drawn until the shaders are ready, so the page stays alive meanwhile. */
  private ready = false;
  private quality: Quality;
  private daylight = false;
  private dirty = true;
  private animating = false;
  private raf = 0;
  private hscale = 1;
  /** A camera move: where it looks, and how far off it stands, at either end. */
  private flight?: { from: THREE.Vector3; to: THREE.Vector3; offset: THREE.Vector3; toOffset: THREE.Vector3; t: number; pace: number };
  /** Everything that grows, in one place so a map layer can clear it out of the way. */
  private plants = new THREE.Group();
  private overlay = new LayerOverlay((c) => toneCurve(c, this.renderer.toneMappingExposure));
  private layer: LayerChoice | null = null;
  private marks = new MindMarks();
  /** Looking straight down on the whole island, and the view to go back to. */
  private above: { target: THREE.Vector3; offset: THREE.Vector3; far: number } | null = null;
  private speed = 1;
  /** Watching one animal with nothing drawn over the world. */
  private quiet = false;
  /** Pixels at the bottom and right (or, below zero, the left) covered by a panel: the view is centred in what is left. */
  private inset = { bottom: 0, right: 0 };
  private clock = new THREE.Clock();
  private creatures?: CreatureLayer;
  private replay: Playing | null = null;
  private selected = -1;
  private following = false;
  private lastShadow = -1;
  private lastReported = -1;
  /** World time on screen: the recording's clock, or the checkpoint's own. */
  private shownTick = 0;
  onPick?: (p: PickResult) => void;
  /** A creature was tapped. `live` is false if it died before the end of the recording. */
  onPickOrganism?: (slot: number, live: boolean) => void;
  /** Called a few times a second while the recording plays. */
  onPlayback?: (p: Playback) => void;
  /** The first picture is on screen. */
  onReady?: () => void;

  constructor(private canvas: HTMLCanvasElement, quality: Quality) {
    this.quality = quality;
    // Medium and high quality smooth their edges in an off-screen buffer (see post.ts).
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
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
    this.scene.add(this.sun, this.moon, this.hemi, this.sun.target, this.moon.target);
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // The shadow map is redrawn only when the sun moves, not every frame.
    this.renderer.shadowMap.autoUpdate = false;
    this.scene.fog = new THREE.FogExp2(0x9cc3ea, 0.0009);
    this.equip();

    this.marker = new THREE.Mesh(
      new THREE.RingGeometry(1.6, 2.3, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.95, depthTest: false }),
    );
    this.marker.renderOrder = 10;
    this.marker.visible = false;
    this.scene.add(this.marker, this.plants, this.overlay.arrows, this.marks.group);

    this.installPicking();
    window.addEventListener('resize', this.resize);
    this.resize();
    this.loop();
  }

  /** Make the sky, sea, weather and effects for the current quality, replacing any made before. */
  private equip(): void {
    if (this.sky) {
      for (const m of [this.sky, this.sea.mesh, this.sea.deep]) {
        this.scene.remove(m);
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
      this.weather.dispose();
      this.vfx.dispose();
      this.post?.dispose();
    }
    const q = this.quality;
    const tex = surfaceTextures(QUALITY[q].texture);
    this.sky = makeSky(this.air, q, tex);
    this.sea = makeSea(this.air, q, tex);
    this.weather = new Weather(this.air, q, tex);
    this.vfx = new Vfx(this.air, q, tex);
    this.post = q === 'low' ? null : makePost(this.renderer, q);
    this.scene.add(this.sky, this.sea.mesh, this.sea.deep, this.weather.group, this.vfx.group);
  }

  private resize = (): void => {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const ratio = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].pixelRatio) * this.sharpness;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.post?.setSize(w, h, ratio);
    this.camera.aspect = w / h;
    this.aim(w, h);
    this.dirty = true;
  };

  /** Shift the picture so that its middle is the middle of what the panels leave free. */
  private aim(w: number, h: number): void {
    const { bottom, right } = this.inset;
    if (bottom || right) this.camera.setViewOffset(w, h, right / 2, bottom / 2, w, h);
    else this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  setInset(bottom: number, right: number): void {
    if (bottom === this.inset.bottom && right === this.inset.right) return;
    this.inset = { bottom, right };
    this.aim(this.canvas.clientWidth || window.innerWidth, this.canvas.clientHeight || window.innerHeight);
    if (this.above) this.overview(true); // fit the island into the room that is left
    this.dirty = true;
  }

  get tier(): Quality {
    return this.quality;
  }

  /** Change the quality, given the scene prepared for it. */
  setQuality(q: Quality, scene: SceneData): void {
    if (q === this.quality || !this.world) return;
    const { world, replay } = this;
    this.quality = q;
    this.pace.reset();
    primeSurface(scene.surface);
    this.equip();
    this.resize();
    this.setWorld(world, scene, replay);
  }

  /** Give way, or take back, so that the picture keeps moving smoothly. */
  private ease(e: { sharpness: number; shadowTicks: number; effort: number }): void {
    this.shadowTicks = e.shadowTicks;
    if (this.creatures) this.creatures.effort = e.effort;
    this.flora?.ease(e.effort);
    if (e.sharpness !== this.sharpness) {
      this.sharpness = e.sharpness;
      this.resize();
    }
  }

  setDaylight(on: boolean): void {
    this.daylight = on;
    this.lastShadow = -1;
    if (this.world) this.applyTimeOfDay(this.world);
    this.dirty = true;
  }

  /** Height in scene units of a cell's ground (or water surface for lakes). */
  private groundY(_world: World, i: number): number {
    return this.heights[i];
  }

  /** Show a (new) checkpoint, with everything that was worked out for it beforehand (see scene-data.ts). */
  setWorld(world: World, scene: SceneData, replay: Playing | null = null): void {
    const first = !this.world;
    this.world = world;
    const size = world.size;
    this.hscale = scene.hscale;
    this.land = this.landBounds(world);
    this.buildTerrain(world, scene);
    this.maps!.uniforms.uSpell.value = this.vfx.places;
    this.buildFlora(world, scene);
    this.buildWeather(world);
    this.applyTimeOfDay(world);
    this.shownTick = world.tick;
    this.replay = replay;
    this.selected = -1;
    this.following = false;
    this.marks.set([], [], size, () => 0);
    this.buildCreatures();
    if (first) {
      const { x, z, reach } = this.land;
      this.controls.target.set(x, 0, z);
      // Low enough to see the horizon on a wide screen; higher, and further back, on a tall narrow one.
      const narrow = Math.max(0, 1 - this.camera.aspect);
      const far = reach * (1.4 + 2.0 * narrow);
      const tilt = 0.44 + 0.38 * narrow;
      this.camera.position.set(x, Math.sin(tilt) * far, z + Math.cos(tilt) * far);
      this.controls.minDistance = this.hscale * 0.08;
      // Far enough out to take in the whole width of the island on a tall screen.
      this.controls.maxDistance = Math.max(size * 1.9, far * 1.4, (reach * 1.3) / (Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1, this.camera.aspect)));
      this.controls.update();
      // Arrive from high above and settle over the island.
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const to = this.camera.position.clone();
        this.intro = { t: 0, from: new THREE.Vector3(x + reach * 1.3, far * 0.95, z + far * 1.5), to };
        this.camera.position.copy(this.intro.from);
      }
    }
    void this.prepare();
    this.animating = true; // the sea, clouds and smoke are always moving
    this.dirty = true;
  }

  /** Middle and reach of the land in scene units, so the opening view fits an island of any size. */
  private landBounds(world: World): { x: number; z: number; reach: number; wide: number; deep: number } {
    const { size } = world;
    const { land } = world.stat;
    if (!land.length) return { x: 0, z: 0, reach: size * 0.42, wide: size * 0.42, deep: size * 0.42 };
    const col = new Uint32Array(size);
    const row = new Uint32Array(size);
    for (const i of land) {
      col[i % size]++;
      row[(i / size) | 0]++;
    }
    // Leave out the last half percent on each side, or one far islet would pull the view off centre.
    const span = (a: Uint32Array): [number, number] => {
      const cut = land.length * 0.005;
      let lo = 0;
      let hi = size - 1;
      for (let s = a[lo]; s < cut; s += a[++lo]);
      for (let s = a[hi]; s < cut; s += a[--hi]);
      return [lo, hi];
    };
    const [x0, x1] = span(col);
    const [y0, y1] = span(row);
    return { x: (x0 + x1 - size) / 2, z: (y0 + y1 - size) / 2, reach: Math.max(x1 - x0, y1 - y0) / 2, wide: (x1 - x0) / 2, deep: (y1 - y0) / 2 };
  }

  /** Build every shader and hand over the big textures a few at a time before the first picture, without holding the page up. */
  private async prepare(): Promise<void> {
    this.ready = false;
    const { world } = this;
    const rest = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
    for (const t of [...(this.maps?.textures() ?? []), ...(this.heightMap ? [this.heightMap] : [])]) {
      this.renderer.initTexture(t);
      await rest();
      if (this.world !== world) return;
    }
    const to = this.renderer.getRenderTarget();
    if (this.post) this.renderer.setRenderTarget(this.post.target);
    const built = this.renderer.compileAsync(this.scene, this.camera).catch(() => {});
    this.renderer.setRenderTarget(to);
    // Some devices cannot say when they are done: draw anyway after a while.
    await Promise.race([built, new Promise((r) => setTimeout(r, 6000))]);
    if (this.world !== world) return;
    this.ready = true;
    this.dirty = true;
    this.clock.getDelta();
  }

  /** Attach the recording of the latest run; creatures then replay what they actually did. More of it may still be on its way. */
  setReplay(replay: Playing | null): void {
    this.replay = replay;
    this.buildCreatures();
  }

  /** Another frame of the recording has come in. */
  moreReplay(): void {
    this.creatures?.arrived();
  }

  private buildCreatures(): void {
    this.creatures?.dispose();
    this.creatures = undefined;
    const world = this.world;
    // Without a recording, everyone stands where the checkpoint has them, if it came with its animals.
    const rec = this.replay ?? (world && world.life.count > 0 && !world.pieces ? stillRecording(world) : null);
    if (!world || !rec || !this.heightMap) return;
    this.creatures = new CreatureLayer(this.scene, world, rec, this.heights, this.heightMap, this.air, this.quality);
    this.creatures.effort = this.pace.effort;
    this.creatures.speed = this.speed;
    this.lastShadow = -1;
    this.dirty = true;
  }

  get playing(): boolean {
    return !!this.creatures && !this.creatures.paused;
  }

  setPaused(paused: boolean): void {
    if (this.creatures) this.creatures.paused = paused;
  }

  /** How fast the recording runs: 1 is its ordinary pace. */
  setSpeed(times: number): void {
    this.speed = times;
    if (this.creatures) this.creatures.speed = times;
  }

  /** What an animal is doing on screen at this moment of the recording (an Act), or -1 if it is not in view of it. */
  actOf(slot: number): number {
    return this.creatures?.actOf(slot) ?? -1;
  }

  /** Genes of the animal in a slot that can be seen, as the recording has them (see coats.ts); null if it is not in it. */
  genesOf(slot: number): Uint8Array | null {
    return this.creatures?.genesOf(slot) ?? null;
  }

  /** Is the animal in this slot on screen the one alive in the checkpoint? */
  isLive(slot: number): boolean {
    return this.creatures?.isLiveOccupant(slot) ?? false;
  }

  /** Paint a map layer over the ground, or clear it. Plants and clouds stand aside while it is on. */
  setLayer(choice: LayerChoice | null): LayerLegend | null {
    this.layer = choice;
    if (!this.world) return null;
    const legend = this.overlay.show(this.world, choice, (cell) => this.heights[cell]);
    this.lastShadow = -1;
    this.dirty = true;
    return legend;
  }

  /** The places an animal has in mind and its ties to others, shown while it is selected. */
  showMind(places: Place[], ties: Tie[]): void {
    if (this.world) this.marks.set(places, ties, this.world.size, (cell) => this.heights[cell]);
    this.dirty = true;
  }

  /** Observation: only the world, with no rings, pins or threads on it. */
  setQuiet(on: boolean): void {
    this.quiet = on;
    if (on && this.selected >= 0) this.selectOrganism(this.selected, true);
    this.dirty = true;
  }

  /** Fly to a view straight down on the whole island, or back from it. Returns whether it is now looking down. */
  overview(on = !this.above): boolean {
    if (!this.world) return false;
    const c = this.controls;
    const offset = this.camera.position.clone().sub(c.target);
    this.intro = undefined;
    this.following = false;
    if (!on) {
      const back = this.above;
      this.above = null;
      if (back) this.fly(back.target, back.offset, 0.9);
      return false;
    }
    const { x, z, wide, deep } = this.land;
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    const free = { w: Math.max(80, w - Math.abs(this.inset.right)), h: Math.max(80, h - this.inset.bottom) };
    const far = Math.min(c.maxDistance, Math.max((deep / tan) * (h / free.h), (wide / tan) * (h / free.w)) * 1.08 + this.hscale * 0.5);
    this.above ??= { target: c.target.clone(), offset, far };
    this.above.far = far;
    this.controls.minDistance = this.hscale * 0.08;
    this.marker.visible = false;
    // A hair off the vertical, so that north stays up.
    this.fly(new THREE.Vector3(x, 0, z), new THREE.Vector3(0, far, far * 0.002), 0.9);
    return true;
  }

  private fly(to: THREE.Vector3, toOffset: THREE.Vector3, pace: number): void {
    this.flight = { from: this.controls.target.clone(), to, offset: this.camera.position.clone().sub(this.controls.target), toOffset, t: 0, pace };
    this.dirty = true;
  }

  /** Highlight a creature; optionally keep the camera on it. */
  selectOrganism(slot: number, follow: boolean): void {
    if (slot !== this.selected) this.marks.set([], [], this.world?.size ?? 1, () => 0);
    this.selected = slot;
    if (this.creatures) this.creatures.pinned = slot;
    this.following = follow;
    if (slot >= 0 && follow && this.world) {
      this.intro = undefined;
      const offset = this.camera.position.clone().sub(this.controls.target);
      // Close enough to see what it is doing, and from the side rather than from straight above.
      const want = Math.max(9, (this.creatures?.sizeOf(slot) ?? 2) * (this.quiet ? 8.5 : 12)) * (1 + 0.55 * Math.max(0, 1 - this.camera.aspect));
      this.controls.minDistance = want * 0.45;
      if (offset.length() > want) offset.setLength(want);
      if (offset.y > want * 0.62) {
        const flat = Math.hypot(offset.x, offset.z) || 1;
        offset.set((offset.x / flat) * want * 0.85, want * 0.5, (flat > 1e-3 && offset.z ? offset.z / flat : 1) * want * 0.85);
      }
      const to = this.controls.target.clone();
      this.creatures?.place(slot, to);
      this.above = null;
      this.fly(to, offset, 1.3);
    }
    if (slot < 0) this.marker.visible = false;
    this.dirty = true;
  }

  /** Go and look at a place an animal remembers, without letting go of the animal. */
  visit(x: number, y: number): void {
    const { selected } = this;
    this.following = false;
    this.focus(x, y, true, 26);
    this.selected = selected;
  }

  /** A living member of a species (for "show me one"), or -1. */
  findMember(speciesId: number, nth: number): number {
    const L = this.world?.life;
    if (!L) return -1;
    const members: number[] = [];
    for (let s = 0; s < L.count; s++) if (L.id[s] !== 0 && L.species[s] === speciesId) members.push(s);
    return members.length ? members[nth % members.length] : -1;
  }

  private buildTerrain(world: World, scene: SceneData): void {
    const size = world.size;
    const q = QUALITY[this.quality];
    for (const m of [this.terrain, this.shade]) {
      if (!m) continue;
      this.scene.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.maps?.dispose();
    this.heightMap?.dispose();
    this.heights = scene.heights;
    this.heightMap = new THREE.DataTexture(scene.heightMap, size, size, THREE.RedFormat, THREE.HalfFloatType);
    this.heightMap.needsUpdate = true;
    this.maps = new GroundMaps(world, scene.ground, this.quality);
    this.terrain = new THREE.Mesh(terrainGeometry(scene.terrain), this.overlay.patch(groundMaterial(this.air, this.maps, this.quality, surfaceTextures(q.texture))));
    this.terrain.receiveShadow = true;
    this.scene.add(this.terrain);
    this.shade = undefined;
    if (scene.shade) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(scene.shade.position, 3));
      const all = scene.shade.index.length;
      geo.setIndex(new THREE.BufferAttribute(scene.shade.index, 1));
      geo.setDrawRange(0, 0);
      const m = (this.shade = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false })));
      // Sunk a little, so that its broader facets never lay a shadow on the finer ground they stand for.
      m.position.y = -1.4;
      m.castShadow = true;
      m.onBeforeShadow = () => geo.setDrawRange(0, all);
      m.onAfterShadow = () => geo.setDrawRange(0, 0);
      this.scene.add(m);
    }

    // Sun shadows, covering the whole island.
    this.renderer.shadowMap.enabled = q.shadow > 0;
    this.sun.castShadow = q.shadow > 0;
    if (q.shadow > 0) {
      const { x, z, reach } = this.land;
      const half = reach * 1.32;
      this.sun.target.position.set(x, 0, z);
      this.sun.target.updateMatrixWorld();
      const cam = this.sun.shadow.camera;
      cam.left = -half;
      cam.right = half;
      cam.top = half;
      cam.bottom = -half;
      cam.near = size * 0.1;
      cam.far = size * 3.2;
      cam.updateProjectionMatrix();
      if (this.sun.shadow.mapSize.x !== q.shadow) {
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
        this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      }
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = (half * 2.2) / q.shadow + 0.6;
    }

    this.sea.uniforms.uSeaMap.value = this.maps.sea;
    this.sea.uniforms.uSize.value = size;
    // Far enough that its edge is lost in the haze.
    this.sea.mesh.scale.set(size * 14, 1, size * 14);
    this.sea.deep.scale.set(size, 1, size);
    this.camera.far = Math.max(9000, size * 11);
    this.camera.updateProjectionMatrix();
  }

  /** Plants and rocks. The layer is kept between checkpoints and rebuilt when the quality changes. */
  private buildFlora(world: World, scene: SceneData): void {
    if (this.floraQuality !== this.quality) {
      this.flora?.dispose();
      this.flora = new FloraLayer(this.plants as unknown as THREE.Scene, this.quality);
      this.floraQuality = this.quality;
    }
    // Trees are down where the ground has just split or been struck.
    this.flora!.build({ ...world, vegetation: scene.plants }, scene.heights, scene.far);
    this.flora!.ease(this.pace.effort);
  }

  /** Clouds, storms, fires and the volcano, all as the checkpoint has them. */
  private buildWeather(world: World): void {
    const height = (cell: number) => this.heights[cell];
    let top = 0;
    for (const h of this.heights) if (h > top) top = h;
    this.weather.build(world, top, QUALITY[this.quality].clouds, smokeColumns(world, height));
    this.vfx.build(world, height);
    // Lightning also lights the trees and animals, but only a stormy world pays for the extra lamp.
    if (this.flashLight) {
      this.scene.remove(this.flashLight);
      this.flashLight.dispose();
      this.flashLight = undefined;
    }
    if (world.storms.some((s) => s.power >= 0.5) || world.spells.some((s) => s.kind === 'thunder' || ((s.kind === 'hurricane' || s.kind === 'deluge') && s.power >= 0.5))) {
      this.flashLight = new THREE.PointLight(0xb9c8ff, 0, 0, 1.3);
      this.scene.add(this.flashLight);
    }
  }


  /** What a spell does to the light: an impact winter dims the whole world, the others only when the camera is in among them. */
  private underSpells(world: World, tick: number, day: number): void {
    const a = this.air;
    const fog = this.scene.fog as THREE.FogExp2;
    const at = this.controls.target;
    const light = 0.12 + 0.88 * day;
    let dim = 1;
    let sky = false;
    const tint = (horizon: number, top: number, k: number, thicker: number) => {
      a.uHorizon.value.lerp(TMP.setHex(horizon).multiplyScalar(light), k);
      a.uTop.value.lerp(TMP.setHex(top).multiplyScalar(light), k);
      a.uGlow.value.multiplyScalar(1 - k * 0.8);
      a.uFogDensity.value *= 1 + thicker * k;
      sky = true;
    };
    for (const s of world.spells) {
      const p = spellPlace(s, tick, world.tick, world.size);
      if (p.k <= 0) continue;
      if (s.kind === 'winter') {
        // Dust shuts out most of the sun, and what gets through is brown.
        tint(0x857b70, 0x524c46, 0.95 * p.k, 1.5);
        this.sun.color.lerp(TMP.setHex(0xc98f6a), 0.6 * p.k);
        this.hemi.color.lerp(TMP.setHex(0x8a8480), 0.8 * p.k);
        this.hemi.intensity *= 1 - 0.35 * p.k;
        a.uAurora.value *= 1 - p.k;
        dim *= 1 - 0.68 * p.k;
        continue;
      }
      if (s.kind === 'radiance') {
        // Curtains of light by night, and a violet cast even at noon.
        tint(0xb9a2e6, 0x4a2f8f, 0.55 * p.k, 0);
        a.uAurora.value = Math.max(a.uAurora.value, (0.35 + 1.25 * (1 - day)) * p.k);
        this.hemi.color.lerp(TMP.setHex(0xa98cff), 0.45 * p.k);
        continue;
      }
      if (s.kind === 'exodus') continue;
      const near = THREE.MathUtils.smoothstep(1.15 - Math.hypot(at.x - p.x, at.z - p.z) / s.r, 0, 0.5) * (1 - THREE.MathUtils.smoothstep(this.camera.position.distanceTo(at), s.r * 1.2, s.r * 4.5)) * p.k;
      if (near <= 0) continue;
      if (s.kind === 'blizzard') {
        tint(0xc9d3de, 0x9dabbb, 0.85 * near, 2.6);
        dim *= 1 - 0.55 * near;
      } else if (s.kind === 'hurricane' || s.kind === 'deluge' || s.kind === 'thunder') {
        const purple = s.kind === 'thunder';
        tint(purple ? 0x54506a : 0x66727c, purple ? 0x2a2840 : 0x39444f, 0.75 * near, purple ? 0.4 : 1.2);
        dim *= 1 - 0.5 * near;
      } else if (s.kind === 'heatwave') {
        tint(0xf0d9a4, 0x9db4bd, 0.8 * near, 0.7);
        this.sun.color.lerp(TMP.setHex(0xffe2a6), 0.7 * near);
        dim *= 1 + 0.35 * near;
      } else if (s.kind === 'plague') tint(0x98a56c, 0x55664a, 0.6 * near, 0.9);
      else if (s.kind === 'swarm') tint(0x9a8c5c, 0x5d5a48, 0.6 * near, 0.8);
      else if (s.kind === 'frenzy') tint(0xc08a72, 0x6d5560, 0.5 * near, 0.4);
      else if (s.kind === 'blight') tint(0xb7a184, 0x7f8078, 0.45 * near, 0.4);
    }
    this.sun.intensity *= dim;
    a.uSunCol.value.copy(this.sun.color).multiplyScalar(Math.min(1.2, 0.15 + 0.85 * dim));
    if (!sky) return;
    fog.color.copy(a.uHorizon.value);
    if (!this.post) toneCurve(fog.color, this.renderer.toneMappingExposure);
    fog.density = a.uFogDensity.value;
  }

  /** Where a spell stands on screen now, in cells. */
  spellAt(s: Spell): { x: number; y: number } {
    if (!this.world) return { x: s.x, y: s.y };
    const p = spellPlace(s, this.shownTick, this.world.tick, this.world.size);
    return { x: p.x + this.world.size / 2, y: p.z + this.world.size / 2 };
  }

  /** Light the scene for the checkpoint's time of day (or neutral daylight if requested). */
  private applyTimeOfDay(world: World, tick = world.tick): void {
    const phase = this.daylight ? 0.39 : (tick % TICKS_PER_DAY) / TICKS_PER_DAY;
    const ang = (phase - 0.25) * Math.PI * 2;
    const elev = Math.sin(ang);
    const size = world.size;
    const at = this.sun.target.position;
    this.sun.position.set(at.x + Math.cos(ang) * size, Math.max(0.05, elev) * size * 0.9, at.z + size * 0.35);
    this.moon.position.set(-Math.cos(ang) * size, Math.max(0.2, -elev) * size * 0.9, -size * 0.3);
    const day = THREE.MathUtils.smoothstep(elev, -0.17, 0.2);
    const dusk = Math.max(0, 1 - Math.abs(elev - 0.03) / 0.32);
    const dry = world.drought.active ? day : 0;
    const a = this.air;
    this.sun.intensity = 2.8 * day;
    this.sun.color.setHex(0xfff3df).lerp(TMP.setHex(0xff8a45), dusk * 0.8);
    this.moon.intensity = 1.7 * (1 - day);
    this.hemi.intensity = 1.15 - 0.08 * day + 0.25 * dusk;
    this.hemi.color.setHex(0x6d86c4).lerp(TMP.setHex(0xb8d4ff), day).lerp(TMP.setHex(0xc9a6b4), dusk * 0.4 * day);
    this.hemi.groundColor.setHex(0x1d2028).lerp(TMP.setHex(0x5a4c38), day);
    // Sky: deep blue overhead, pale at the horizon, warm on the sun's side at dawn and dusk, near black at night.
    a.uHorizon.value.setHex(0x16244a).lerp(TMP.setHex(0x9cc4e8), day).lerp(TMP.setHex(0xd89a88), dusk * 0.42);
    a.uTop.value.setHex(0x060c1e).lerp(TMP.setHex(0x2c66b0), day).lerp(TMP.setHex(0x41437e), dusk * 0.4);
    if (dry) a.uHorizon.value.lerp(TMP.setHex(0xd8bd8a), 0.42 * dry);
    a.uGlow.value.setHex(0xff7a30).multiplyScalar(1.15 * dusk);
    a.uDay.value = day;
    a.uSunCol.value.copy(this.sun.color);
    a.uSunDir.value.set(Math.cos(ang), elev * 0.9, 0.35).normalize();
    a.uMoonDir.value.set(-Math.cos(ang), Math.max(0.2, -elev) * 0.9, -0.3).normalize();
    const d = worldDate(tick);
    a.uMoonPhase.value = (Math.floor(tick / TICKS_PER_DAY) % 25) / 25;
    // Northern lights belong to the long nights of winter, with a trace at either end of it.
    a.uAurora.value = (1 - day) * Math.max(0, 1 - Math.abs(d.yearPhase - 0.875) / 0.2);
    // Tall screens stand further back, so their air has to be clearer to show the same island.
    const density = ((0.3 / size) * (1 + 0.9 * dry)) / (1 + 0.9 * Math.max(0, 1 - this.camera.aspect));
    a.uFogDensity.value = density;
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(a.uHorizon.value);
    // Straight to the screen, three.js adds fog after the tone curve; bend its colour the same way.
    if (!this.post) toneCurve(fog.color, this.renderer.toneMappingExposure);
    fog.density = density;
    if (world.spells.length) this.underSpells(world, tick, day);
    this.weather.aim(a.uSunDir.value, day);
    if (this.post) this.post.night = this.layer ? 0 : 1 - day; // a legend's colours should not turn blue at dusk
    // The shadow map is only redrawn once the sun has moved enough to notice.
    const step = Math.floor(tick / this.shadowTicks);
    if (step !== this.lastShadow) {
      this.lastShadow = step;
      this.renderer.shadowMap.needsUpdate = true;
    }
  }

  /** Move the camera to look at a cell and drop a marker on it. With `reach`, stand back far enough to see something that wide instead. */
  focus(x: number, y: number, zoom = true, reach = 0): void {
    if (!this.world) return;
    const size = this.world.size;
    x = Math.round(x);
    y = Math.round(y);
    this.intro = undefined;
    const i = Math.min(size - 1, Math.max(0, y)) * size + Math.min(size - 1, Math.max(0, x));
    const gy = Math.max(0, this.groundY(this.world, i));
    const to = new THREE.Vector3(x - size / 2, gy, y - size / 2);
    this.marker.position.set(to.x, gy + 0.6, to.z);
    this.marker.scale.setScalar(Math.max(1, size / 200));
    this.marker.visible = reach === 0;
    if (zoom) {
      const offset = this.camera.position.clone().sub(this.controls.target);
      const want = size * 0.28;
      if (reach > 0) offset.setLength(Math.min(this.controls.maxDistance, Math.max(size * 0.16, reach * (2.5 + 1.6 * Math.max(0, 1 - this.camera.aspect)))));
      else if (offset.length() > want) offset.setLength(want);
      if (offset.y > offset.length() * 0.97) offset.set(0, offset.length() * 0.7, offset.length() * 0.7); // coming down from the overhead view
      this.above = null;
      this.fly(to, offset, 1.6);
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
    this.marks.set([], [], this.world?.size ?? 1, () => 0);
    this.dirty = true;
  }

  private installPicking(): void {
    let down: { x: number; y: number; t: number } | null = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX, y: e.clientY, t: performance.now() };
      this.intro = this.flight = undefined; // the visitor has taken the camera
    });
    this.canvas.addEventListener('wheel', () => (this.intro = this.flight = undefined), { passive: true });
    this.canvas.addEventListener('pointerup', (e) => {
      if (!down || !this.world || !this.terrain) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const held = performance.now() - down.t;
      down = null;
      if (moved > 7 || held > 450 || this.quiet) return;
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.camera);
      const point = this.groundHit(ray.ray);
      if (!point) return;
      const size = this.world.size;
      if (this.creatures) {
        const reach = Math.max(1.6, this.camera.position.distanceTo(point) * 0.02);
        const slot = this.creatures.nearest(point.x, point.z, reach);
        if (slot >= 0) {
          this.selectOrganism(slot, false);
          this.onPickOrganism?.(slot, this.creatures.isLiveOccupant(slot));
          return;
        }
      }
      this.selected = -1;
      const x = Math.min(size - 1, Math.max(0, Math.round(point.x + size / 2)));
      const y = Math.min(size - 1, Math.max(0, Math.round(point.z + size / 2)));
      this.focus(x, y, false);
      this.onPick?.({ x, y });
    });
  }

  /** Where a ray first meets the ground or the sea: walked along the height map, far quicker than testing every triangle. */
  private groundHit(ray: THREE.Ray): THREE.Vector3 | null {
    const size = this.world!.size;
    const h = (x: number, z: number) => {
      const xx = Math.round(x + size / 2);
      const yy = Math.round(z + size / 2);
      return xx < 0 || yy < 0 || xx >= size || yy >= size ? -Infinity : Math.max(0, this.heights[yy * size + xx]);
    };
    const { origin: o, direction: d } = ray;
    if (d.y >= -1e-4 && o.y > this.hscale) return null;
    let t = Math.max(0, (o.y - this.hscale) / -d.y);
    const end = d.y < 0 ? o.y / -d.y + 2 : size * 3;
    for (; t < end; t += 0.6) {
      const y = o.y + d.y * t;
      const g = h(o.x + d.x * t, o.z + d.z * t);
      if (g >= y) return new THREE.Vector3(o.x + d.x * t, g, o.z + d.z * t);
    }
    return null;
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    const real = this.clock.getDelta();
    const dt = Math.min(0.1, real);
    if (!this.ready) return;
    if (this.flight) {
      const f = this.flight;
      f.t = Math.min(1, f.t + dt * f.pace);
      const c = this.creatures;
      // Fly to where the animal is by the time the camera gets there.
      if (this.following && c && this.selected >= 0) c.place(this.selected, f.to);
      const e = f.t * f.t * (3 - 2 * f.t);
      this.controls.target.lerpVectors(f.from, f.to, e);
      this.camera.position.copy(this.controls.target).add(SPOT.lerpVectors(f.offset, f.toOffset, e));
      if (f.t >= 1) this.flight = undefined;
      this.dirty = true;
    } else if (this.above && this.camera.position.distanceTo(this.controls.target) < this.above.far * 0.6) this.above = null; // zoomed in: an ordinary view again
    const clear = !this.layer;
    this.plants.visible = clear;
    this.weather.group.visible = clear && !this.above;
    this.vfx.group.visible = clear;
    if (this.creatures && this.world && !document.hidden) {
      this.creatures.update(dt, this.camera, this.pixels);
      const pb = this.creatures.playback;
      if (pb) {
        // The sun follows the recording's own clock.
        if (!this.daylight) this.applyTimeOfDay(this.world, pb.tick);
        this.shownTick = pb.tick;
        const rep = Math.floor(pb.tick);
        if (rep !== this.lastReported) {
          this.lastReported = rep;
          this.onPlayback?.(pb);
        }
      }
      if (this.selected >= 0) {
        const c = this.creatures;
        if (c.place(this.selected, AT)) {
          this.marker.visible = !this.quiet;
          this.marker.position.set(AT.x, AT.y + 0.4, AT.z);
          // The ring keeps about the same size on screen, so it circles an animal up close and still shows from afar.
          this.marker.scale.setScalar(Math.max(0.4, this.camera.position.distanceTo(this.marker.position) * 0.022));
          if (this.following && !this.flight) {
            const t = this.controls.target;
            const dx = AT.x - t.x;
            const dy = AT.y - t.y;
            const dz = AT.z - t.z;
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
      this.marks.group.visible = !this.quiet;
      this.marks.follow(this.selected, this.creatures);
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
      this.air.uTime.value = this.time;
      if (this.world) {
        this.weather.update(dt, this.shownTick, this.world.tick, this.camera);
        this.vfx.update(this.time, this.shownTick);
        // A spell's light depends on where the camera is, even when nothing else is changing.
        if (this.world.spells.length && (this.daylight || !this.creatures?.playback)) this.applyTimeOfDay(this.world, this.shownTick);
      }
      const watched = this.selected;
      const c = this.creatures;
      if (this.flora) {
        // Clear a gap in the leaves, as wide as a small part of the view, so a chosen creature is never lost behind them.
        const seen = watched >= 0 && c?.place(watched, AT) ? { x: AT.x, y: AT.y, z: AT.z } : null;
        this.flora.reveal(seen && { ...seen, r: this.camera.position.distanceTo(REVEAL.set(seen.x, seen.y, seen.z)) * 0.2 });
        this.flora.update(dt, this.camera);
      }
      if (this.flashLight) {
        const f = this.air.uFlash.value;
        this.flashLight.position.set(f.x, f.y, f.z);
        this.flashLight.intensity = f.w * 2600;
      }
      this.dirty = true;
    }
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty || document.hidden) return;
    this.dirty = false;
    this.keepAbove();
    this.pace.frame(real);
    this.sky.position.copy(this.camera.position);
    this.sky.scale.setScalar(this.camera.far * 0.9);
    // Depth is most precise when the near plane is no closer than it has to be.
    const near = Math.max(0.5, this.camera.position.distanceTo(this.controls.target) * 0.03);
    if (Math.abs(near - this.camera.near) > this.camera.near * 0.1) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
    if (this.post) {
      this.aimHeat(this.post);
      this.post.render(this.scene, this.camera, this.time);
    } else this.renderer.render(this.scene, this.camera);
    if (this.onReady) {
      this.onReady();
      this.onReady = undefined;
    }
  };

  /** Height of the picture as drawn. */
  private get pixels(): number {
    return this.renderer.domElement.height;
  }

  /** Tell the last pass where on screen the air over fresh lava shimmers. */
  private aimHeat(post: Post): void {
    let h = this.vfx.heat;
    post.heat.w = 0;
    if (!this.world) return;
    let reach = this.world.stat.volcano.r * 0.9;
    if (h.w <= 0) {
      // Failing lava, the hot air of a heatwave.
      const s = this.world.spells.find((q) => q.kind === 'heatwave');
      if (!s) return;
      const p = spellPlace(s, this.shownTick, this.world.tick, this.world.size);
      h = HEAT.set(p.x, 10, p.z, p.k * 1.3);
      reach = s.r;
      if (h.w <= 0) return;
    }
    const p = SPOT.set(h.x, h.y, h.z);
    const away = p.distanceTo(this.camera.position);
    p.project(this.camera);
    if (p.z > 1) return;
    post.heat.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5, Math.min(0.6, reach / away), h.w);
  }

  /** Hills can stand between the camera and what it circles; lift it over them rather than look at their insides. */
  private keepAbove(): void {
    if (!this.world) return;
    const size = this.world.size;
    const p = this.camera.position;
    const cx = Math.round(p.x + size / 2);
    const cy = Math.round(p.z + size / 2);
    let ground = 0;
    for (let y = Math.max(0, cy - 3); y <= Math.min(size - 1, cy + 3); y += 3) {
      for (let x = Math.max(0, cx - 3); x <= Math.min(size - 1, cx + 3); x += 3) ground = Math.max(ground, this.heights[y * size + x]);
    }
    if (p.y >= ground + 3) return;
    p.y = ground + 3;
    this.camera.lookAt(this.controls.target);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    this.creatures?.dispose();
    this.weather.dispose();
    this.vfx.dispose();
    this.post?.dispose();
    this.maps?.dispose();
    this.terrain?.geometry.dispose();
    this.shade?.geometry.dispose();
    this.heightMap?.dispose();
    this.controls.dispose();
    this.flora?.dispose();
    this.overlay.dispose();
    this.marks.dispose();
    this.renderer.dispose();
  }
}
