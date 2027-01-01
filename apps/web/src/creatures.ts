/**
 * Draws the creatures and plays back the recording of the latest run.
 *
 * Positions and actions come from the replay (what really happened, frame by
 * frame); looks come from each creature's own genes as recorded when it
 * entered the recording. Nothing here decides what a creature does.
 *
 * Only animals that stand large enough on screen have a body: they are given one of a fixed number of
 * seats, posed on the page and drawn in full. All the others are points moved by the graphics card (see
 * crowd.ts), so the work follows what is in view and not how many are alive.
 */
import * as THREE from 'three';
import { ACT_NAMES, Act, REPLAY_ACT, REPLAY_EMPTY, REPLAY_ILL, REPLAY_NEW, Water, type RecordedFrame, type World } from '@genesis/engine';
import { LOOKS, Look, MOST_SCALE, bodyScale, coat, ownSeed, ramp, tintsOf, type Playing, type Tints } from './coats.ts';
import { GENE_TRAITS, Joint, Trait, creatureModel, type Model } from './creature-models.ts';
import { LOOK_ROW, LOOK_TEXELS, POSE_FLOATS, creatureMaterial, dustMaterial, shadowMaterial, wakeMaterial, type CreatureUniforms } from './creature-shader.ts';
import { Crowd } from './crowd.ts';
import { glowHue, hornForms, novelty, warningColour } from './portrait.ts';
import type { Air } from './scenery.ts';
import type { Quality } from './scene-data.ts';

const FRAMES_PER_SECOND = 2.2;
const HOLD_SECONDS = 2.5;

/**
 * When a creature is drawn with the full body, the middling one and the plainest: its size on screen in
 * pixels, and how many of each may be drawn before the bar is raised. Everything smaller is a point.
 */
const LEVELS: Record<Quality, { near: number; mid: number; body: number; nearMax: number; midMax: number; seats: number }> = {
  low: { near: 110, mid: 30, body: 9, nearMax: 20, midMax: 120, seats: 400 },
  medium: { near: 80, mid: 24, body: 7, nearMax: 60, midMax: 400, seats: 1400 },
  high: { near: 60, mid: 18, body: 6, nearMax: 140, midMax: 1000, seats: 3200 },
};
/** Bodies made ready in one picture, so that flying into a crowd never holds the page up. */
const NEWCOMERS = 160;
/** Cells to a side of the squares animals are looked up by. */
const TILE = 16;
/** Cells an animal may have moved since the frame it was filed under. */
const STRAY = 7;
/** Slots filed in one picture at least. */
const FILED = 32_768;

/** Actions named as flying or swimming, whatever numbers they were given. */
const AIRBORNE = ACT_NAMES.map((n: string) => /\b(fly|flying|soar|glid)/i.test(n));
const AFLOAT = ACT_NAMES.map((n: string) => /\b(swim|div(e|ing))/i.test(n));
/** Genes for wings strong enough to cross water on. */
const FLIGHT = 0.4;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The slowly changing part of each creature's pose, eased from frame to frame. */
const enum Ease {
  Stride = 0,
  Run = 1,
  Head = 2,
  Lying = 3,
  Wet = 4,
  Air = 5,
  Altitude = 6,
  Roll = 7,
  Pitch = 8,
  Glance = 9,
  Beat = 10,
  SlopeX = 11,
  SlopeZ = 12,
  /** Front legs at work: digging above zero, stretched out in a play bow below it. */
  Paws = 13,
  /** How far it is drawn from its recorded spot, to stand properly beside the animal it is dealing with. */
  AsideX = 14,
  AsideZ = 15,
}
const EASED = 16;
/** Acts that are done to or with another animal, whose place decides which way to face. */
const TOWARD = new Set<number>([Act.Fight, Act.Bond, Act.Mob, Act.Stalk]);
/** How far, in cells, that other animal may be. */
const NEAR_CELLS = 5;
const TAU = Math.PI * 2;
/** Numbers per ground patch: place, size and slope, strength and colour. */
const PATCH = 12;

export interface Playback {
  tick: number;
  startTick: number;
  endTick: number;
  atEnd: boolean;
}

/** One level of detail: a body and room for the poses of everyone drawn with it. */
interface Level {
  mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  poses: THREE.InstancedInterleavedBuffer;
  room: number;
}

/** Who stands in which square at one recorded frame: chains of slots, filled in over several pictures. */
class Files {
  readonly head: Int32Array;
  readonly next: Int32Array;
  /** The tallest in each square. */
  readonly tall: Float32Array;
  frame = -1;
  done = 0;
  constructor(readonly side: number, private slots: number) {
    this.head = new Int32Array(side * side);
    this.next = new Int32Array(slots);
    this.tall = new Float32Array(side * side);
  }
  begin(frame: number): void {
    this.frame = frame;
    this.done = 0;
    this.head.fill(-1);
    this.tall.fill(0);
  }
  add(f: RecordedFrame, per: number, count: number, height: Float32Array): void {
    const end = Math.min(this.slots, this.done + count);
    const { act, x, y } = f;
    const { head, next, side, tall } = this;
    for (let s = this.done; s < end; s++) {
      if (act[s] === REPLAY_EMPTY) continue;
      const t = Math.min(side - 1, (y[s] / per) | 0) * side + Math.min(side - 1, (x[s] / per) | 0);
      next[s] = head[t];
      head[t] = s;
      if (height[s] > tall[t]) tall[t] = height[s];
    }
    this.done = end;
  }
  /** Newcomers may be taller than whoever had their slot when it was filed. */
  grow(f: RecordedFrame, per: number, height: Float32Array): void {
    const { slot, n } = f.looks;
    for (let i = 0; i < n; i++) {
      const s = slot[i];
      const t = Math.min(this.side - 1, (f.y[s] / per) | 0) * this.side + Math.min(this.side - 1, (f.x[s] / per) | 0);
      if (height[s] > this.tall[t]) this.tall[t] = height[s];
    }
  }
  get ready(): boolean {
    return this.done >= this.slots;
  }
}

export class CreatureLayer {
  private group = new THREE.Group();
  private levels: Level[] = [];
  private model: Model;
  private uniforms: CreatureUniforms;
  private looks: THREE.DataTexture;
  private lookData: Float32Array<ArrayBuffer>;
  private crowd: Crowd;
  private tints: Tints[] = [];
  /** Soft dark patches on the ground under each creature, and ripples round the swimmers. */
  private shadows: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  private wakes: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  /** Puffs of dust where animals fight, charge and dig. */
  private dust: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;

  // ---- by slot: everyone in the recording ----
  private slots: number;
  /** Where the look of the animal now in a slot is written: frame and row; 255 = nobody yet. */
  private lookFrame: Uint8Array;
  private lookRow: Uint32Array;
  /** How tall the animal in a slot stands in the scene. */
  private height: Float32Array;
  /** The last frame in which a slot changed hands. */
  private since: Uint8Array;
  private seatOf: Int32Array;
  private files: [Files, Files];

  // ---- by seat: those with a body ----
  private seats: number;
  private slotAt: Int32Array;
  /** The picture in which a seat was last wanted. */
  private used: Uint32Array;
  /** Seats posed in this picture. */
  private list: Int32Array;
  private active = 0;
  private gait: Float32Array;
  private flap: Float32Array;
  private px: Float32Array;
  private pz: Float32Array;
  private py: Float32Array;
  private shown: Uint8Array;
  private pose: Float32Array;
  private ease: Float32Array;
  private level: Uint8Array;
  private ground: Float32Array;
  /** 1 while a creature is too far away for its footing to be worked out. */
  private flat: Uint8Array;
  private heading: Float32Array;
  private scale: Float32Array;
  /** Body width and length for the shadow, height of the back and leg length, all in body units. */
  private build: Float32Array;
  private swim: Float32Array;
  private wing: Float32Array;
  /** The colour each creature lights the ground with after dark. */
  private light: Float32Array;
  /** Kind of the creature drawn in each seat. */
  private kind: Uint32Array;
  /** The slot of the animal each fighter, friend, mobber or stalker is dealing with, or -1, and the frame that was found in. */
  private partner: Int32Array;
  private pairedAt: Int16Array;
  /** Seats whose look has yet to reach the graphics card. */
  private fresh: number[] = [];
  private sent = false;

  private lamps: THREE.DirectionalLight[] | null = null;
  private t = 0;
  private hold = 0;
  private applied = -1;
  private clock = 0;
  private picture = 1;
  /** The choice of bodies was carried over from the picture before. */
  private rested = false;
  private strict = 1;
  /** Pixels from which an animal has a body: raised in a crowd. */
  private body: number;
  private unit: number;
  private settings: (typeof LEVELS)[Quality];
  private hadHook: THREE.Scene['onBeforeRender'];
  private hook: THREE.Scene['onBeforeRender'];
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private ball = new THREE.Sphere();
  private a = new THREE.Color();
  private b = new THREE.Color();
  /** How many of each level were drawn last, for tests and tuning. */
  readonly drawn = [0, 0, 0];
  /** An animal that always has a body while it is there. */
  pinned = -1;
  /** Share of the usual number of bodies, lowered when the device falls behind. */
  effort = 1;
  paused = false;
  /** How fast the recording runs; legs and wings keep in step with it. */
  speed = 1;

  constructor(
    private scene: THREE.Scene,
    private world: World,
    private rec: Playing,
    /** Drawn height of every cell, here and as a texture. */
    private heights: Float32Array,
    heightMap: THREE.DataTexture,
    air: Air,
    quality: Quality,
  ) {
    const slots = (this.slots = Math.max(1, rec.slots));
    this.settings = LEVELS[quality];
    this.body = this.settings.body;
    // Animals keep the size they had on the founding island when the map grows around it.
    this.unit = Math.max(1, (world.geo?.base.size ?? world.size) / 640);
    this.lookFrame = new Uint8Array(slots).fill(255);
    this.lookRow = new Uint32Array(slots);
    this.height = new Float32Array(slots);
    this.since = new Uint8Array(slots);
    this.seatOf = new Int32Array(slots).fill(-1);
    const side = Math.ceil(world.size / TILE);
    this.files = [new Files(side, slots), new Files(side, slots)];

    const n = (this.seats = Math.min(slots, this.settings.seats));
    this.slotAt = new Int32Array(n).fill(-1);
    this.used = new Uint32Array(n);
    this.list = new Int32Array(n);
    this.gait = new Float32Array(n);
    this.flap = new Float32Array(n);
    this.px = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.py = new Float32Array(n);
    this.shown = new Uint8Array(n);
    this.pose = new Float32Array(n * POSE_FLOATS);
    this.ease = new Float32Array(n * EASED);
    this.level = new Uint8Array(n).fill(2);
    this.ground = new Float32Array(n);
    this.flat = new Uint8Array(n).fill(1);
    this.heading = new Float32Array(n);
    this.scale = new Float32Array(n).fill(1);
    this.build = new Float32Array(n * 4).fill(0.5);
    this.swim = new Float32Array(n);
    this.wing = new Float32Array(n);
    this.light = new Float32Array(n * 3);
    this.kind = new Uint32Array(n);
    this.partner = new Int32Array(n).fill(-1);
    this.pairedAt = new Int16Array(n).fill(-1);

    const rows = Math.ceil(n / LOOK_ROW);
    this.lookData = new Float32Array(LOOK_ROW * LOOK_TEXELS * rows * 4);
    this.looks = new THREE.DataTexture(this.lookData, LOOK_ROW * LOOK_TEXELS, rows, THREE.RGBAFormat, THREE.FloatType);
    this.looks.needsUpdate = true;
    this.uniforms = { uLook: { value: this.looks }, uTime: { value: 0 } };
    this.model = creatureModel(quality === 'low');
    this.model.lods.forEach((lod, k) => {
      const room = k === 0 ? Math.min(n, this.settings.nearMax * 2) : k === 1 ? Math.min(n, this.settings.midMax * 2) : n;
      const geo = new THREE.InstancedBufferGeometry();
      geo.setIndex(lod.geometry.index);
      for (const name of ['position', 'normal', 'aRig', 'aSkin']) geo.setAttribute(name, lod.geometry.getAttribute(name));
      const poses = new THREE.InstancedInterleavedBuffer(new Float32Array(room * POSE_FLOATS), POSE_FLOATS);
      poses.setUsage(THREE.DynamicDrawUsage);
      ['iPos', 'iBody', 'iGait', 'iState', 'iMisc'].forEach((name, i) => geo.setAttribute(name, new THREE.InterleavedBufferAttribute(poses, 4, i * 4)));
      geo.instanceCount = 0;
      const mesh = new THREE.Mesh(geo, creatureMaterial(lod.morphs, lod.vertices, this.uniforms, k === 2, quality === 'low' || k === 2));
      mesh.frustumCulled = false;
      mesh.receiveShadow = quality !== 'low' && k < 2;
      this.levels.push({ mesh, poses, room });
      this.group.add(mesh);
    });
    this.shadows = this.patches(n, shadowMaterial(), 1, true);
    this.wakes = this.patches(Math.min(n, 1500), wakeMaterial(this.uniforms), 3, false);
    this.dust = this.patches(Math.min(n, 260), dustMaterial(this.uniforms), 4, true);
    this.crowd = new Crowd(rec, world.size, world.life.alive, this.unit, MOST_SCALE, heightMap, air, quality);
    this.group.add(this.shadows, this.wakes, this.dust, this.crowd.points);

    scene.add(this.group);
    // Which body each creature gets depends on the camera, which is known just before drawing.
    this.hadHook = scene.onBeforeRender;
    this.hook = (renderer, sc, camera, ...rest) => {
      this.hadHook.call(scene, renderer, sc, camera, ...rest);
      this.fill(renderer, camera as THREE.PerspectiveCamera);
    };
    scene.onBeforeRender = this.hook;
    this.arrived();
  }

  /** More of the recording has come in. */
  arrived(): void {
    while (this.tints.length < this.rec.frames.length) {
      const k = this.tints.length;
      const { looks } = this.rec.frames[k];
      this.tints.push(this.rec.tints?.[k] ?? tintsOf(looks));
      if (k > 0) for (let i = 0; i < looks.n; i++) this.since[looks.slot[i]] = k;
    }
  }

  /** Newcomers of a recorded frame take their places. */
  private admit(k: number): void {
    const f = this.rec.frames[k];
    const { slot, n, genes } = f.looks;
    for (let i = 0; i < n; i++) {
      const s = slot[i];
      if (this.lookFrame[s] === k && this.lookRow[s] === i) continue; // as it was, when the recording starts over
      this.lookFrame[s] = k;
      this.lookRow[s] = i;
      this.height[s] = bodyScale(genes[i * LOOKS + Look.Size], genes[i * LOOKS + Look.Grown]) * this.unit;
      if (this.seatOf[s] >= 0) this.leave(this.seatOf[s]);
    }
    for (const file of this.files) if (file.frame === k) file.grow(f, TILE * this.rec.scale, this.height);
    this.crowd.dress(f, this.tints[k]);
  }

  private leave(seat: number): void {
    const s = this.slotAt[seat];
    if (s >= 0) this.seatOf[s] = -1;
    this.slotAt[seat] = -1;
    this.used[seat] = 0;
  }

  /** Give an animal a body of its own. It takes its pose at once rather than easing out of its predecessor's. */
  private settle(seat: number, slot: number): void {
    this.leave(seat);
    this.slotAt[seat] = slot;
    this.seatOf[slot] = seat;
    this.shown[seat] = 0;
    this.level[seat] = 2;
    this.flat[seat] = 1;
    this.partner[seat] = -1;
    this.pairedAt[seat] = -1;
    this.gait[seat] = ((slot * 0.618) % 1) * TAU;
    this.flap[seat] = ((slot * 0.414) % 1) * TAU;
    this.heading[seat] = ((slot * 0.6180339887) % 1) * TAU;
    this.dress(seat, slot);
  }

  /** Put the looks of new bodies on the graphics card, each in its own corner of the texture. */
  private sendLooks(renderer: THREE.WebGLRenderer): void {
    if (!this.sent) {
      renderer.initTexture(this.looks);
      this.sent = true;
      this.fresh.length = 0;
      return;
    }
    if (!this.fresh.length) return;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const tex = (renderer.properties.get(this.looks) as { __webglTexture: WebGLTexture }).__webglTexture;
    const { state } = renderer;
    state.activeTexture(gl.TEXTURE0);
    state.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    const per = LOOK_TEXELS * 4;
    for (const seat of this.fresh) gl.texSubImage2D(gl.TEXTURE_2D, 0, (seat % LOOK_ROW) * LOOK_TEXELS, (seat / LOOK_ROW) | 0, LOOK_TEXELS, 1, gl.RGBA, gl.FLOAT, this.lookData, seat * per);
    this.fresh.length = 0;
  }

  /** Flat instanced squares lying on the ground or water. */
  private patches(room: number, material: THREE.Material, order: number, fade: boolean): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material> {
    const geo = new THREE.InstancedBufferGeometry();
    const [x0, x1, z0, z1] = fade ? [-1, 1, -1, 1] : [-1.1, 1.1, -2, 1.1];
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, 0, z0, x0, 0, z1, x1, 0, z0, x1, 0, z1]), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 2, 1, 3]);
    const data = new THREE.InstancedInterleavedBuffer(new Float32Array(room * PATCH), PATCH);
    data.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPos', new THREE.InterleavedBufferAttribute(data, 4, 0));
    geo.setAttribute('iBody', new THREE.InterleavedBufferAttribute(data, 4, 4));
    if (fade) geo.setAttribute('iFade', new THREE.InterleavedBufferAttribute(data, 4, 8));
    geo.instanceCount = 0;
    geo.userData = { data, room };
    const mesh = new THREE.Mesh(geo, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    return mesh;
  }

  /** Turn a creature's genes into its body, colours and reach. */
  private dress(seat: number, slot: number): void {
    const from = this.rec.frames[this.lookFrame[slot]].looks;
    const row = this.lookRow[slot];
    const species = from.species[row];
    const genes = from.genes.subarray(row * LOOKS, (row + 1) * LOOKS);
    const l = { size: genes[Look.Size], hue: genes[Look.Hue], pattern: genes[Look.Pattern], build: genes[Look.Build], diet: genes[Look.Diet], grown: genes[Look.Grown], armor: genes[Look.Armor], tail: genes[Look.Tail], crest: genes[Look.Crest], swim: genes[Look.Swim], wing: genes[Look.Wing], neck: genes[Look.Neck], horn: genes[Look.Horn], venom: genes[Look.Venom], glow: genes[Look.Glow], sail: genes[Look.Sail] };
    const g = (v: number) => clamp01(v / 255);
    const adult = l.grown / 255;
    const seed = ownSeed(slot, species);
    const swim = g(l.swim);
    const wing = g(l.wing);
    const hunter = ramp(0.3, 0.75, g(l.diet));
    const biped = ramp(0.35, 0.8, wing) * (1 - 0.8 * swim);
    const crest = g(l.crest);
    // The young have not yet grown their armour, horns or crest, nor their full wings.
    const grownUp = adult * adult;
    const w = new Float32Array(GENE_TRAITS);
    w[Trait.Slender] = clamp01(1 - 2 * g(l.build)) * (1 - 0.7 * swim);
    w[Trait.Stocky] = clamp01(2 * g(l.build) - 1) * (1 - 0.6 * swim) * (1 - 0.6 * biped) * (1 - 0.35 * hunter);
    w[Trait.Hunter] = hunter * (1 - 0.7 * swim) * (1 - 0.8 * biped);
    w[Trait.Swimmer] = swim;
    w[Trait.Wing] = wing * (0.45 + 0.55 * adult);
    w[Trait.Biped] = biped;
    w[Trait.LongNeck] = g(l.neck) * (1 - 0.45 * swim) * (1 - 0.5 * biped) * (0.55 + 0.45 * adult);
    w[Trait.Young] = 1 - adult;
    w[Trait.Tail] = 1.4 * Math.pow(g(l.tail), 1.2) * (1 - 0.8 * swim) * (1 - 0.8 * biped);
    w[Trait.Armor] = 1.3 * ramp(0.08, 0.85, g(l.armor)) * grownUp * (1 - 0.6 * biped);
    w[Trait.Antlers] = 1.15 * ramp(0.2, 0.8, crest) * (1 - hunter) * (1 - biped) * (1 - 0.85 * swim) * grownUp;
    w[Trait.Ridge] = 1.5 * ramp(0.15, 0.85, crest) * Math.max(hunter, biped * 0.8, swim * 0.6) * grownUp;
    // Novelties: horns in one of four forms, a sail along the back, a sting in the tail.
    const horn = novelty(l.horn) * 1.15 * grownUp;
    if (horn > 0) {
      const form = hornForms(g(l.pattern), g(l.build), g(l.diet), wing);
      w[Trait.Ram] = horn * form.ram;
      w[Trait.Spike] = horn * form.spike;
      w[Trait.Rack] = horn * form.rack;
      w[Trait.Tusk] = horn * form.tusk;
      w[Trait.Antlers] *= 1 - Math.min(1, horn * 1.5); // they grow in place of a grazer's crest
    }
    w[Trait.Sail] = novelty(l.sail) * 1.1 * (0.35 + 0.65 * adult);
    const venom = novelty(l.venom);
    const glow = novelty(l.glow);
    w[Trait.Sting] = venom * (1 - 0.8 * swim) * (1 - 0.7 * biped) * (0.4 + 0.6 * adult);

    const m = this.model;
    const j = Float32Array.from(m.base.joints);
    let back = m.base.back;
    let belly = m.base.belly;
    for (let t = 0; t < GENE_TRAITS; t++) {
      if (w[t] === 0) continue;
      const d = m.delta[t];
      for (let k = 0; k < j.length; k++) j[k] += d.joints[k] * w[t];
      back += d.back * w[t];
      belly += d.belly * w[t];
    }
    const [bend, tilt] = grazingReach(j);

    const p = g(l.pattern);
    coat(l.hue, l.pattern, seed, this.a, this.b);

    const o = seat * LOOK_TEXELS * 4;
    const D = this.lookData;
    D.set(w.subarray(0, 12), o);
    D.set(w.subarray(12, GENE_TRAITS), o + 48);
    D[o + 54] = venom;
    D[o + 55] = glow;
    D.set(j.subarray(0, 23), o + 12);
    D[o + 35] = belly;
    D.set([this.a.r, this.a.g, this.a.b, p, this.b.r, this.b.g, this.b.b, hunter, bend, tilt, seed, ramp(0.3, 0.5, crest + 0.25 * (1 - g(l.armor)) - 0.1)], o + 36);
    if (venom > 0) {
      const [h, s, v] = warningColour(l.hue / 255);
      this.a.setHSL(h, s, v);
      D.set([this.a.r, this.a.g, this.a.b], o + 56);
    }
    const light3 = seat * 3;
    if (glow > 0) {
      this.a.setHSL(glowHue(l.hue / 255), 1, 0.55);
      D.set([this.a.r, this.a.g, this.a.b], o + 60);
      this.light.set([this.a.r * glow, this.a.g * glow, this.a.b * glow], light3);
    } else this.light.fill(0, light3, light3 + 3);
    this.fresh.push(seat);

    this.scale[seat] = bodyScale(l.size, l.grown) * this.unit;
    this.kind[seat] = species;
    this.swim[seat] = swim;
    this.wing[seat] = wing;
    const q = seat * 4;
    this.build[q] = 0.27 + 0.09 * w[Trait.Stocky];
    this.build[q + 1] = 0.62 + 0.15 * swim - 0.15 * biped;
    this.build[q + 2] = back;
    this.build[q + 3] = Math.max(0.12, j[Joint.HindHip]);
  }

  /** Height of a slot's animal in the scene, more or less. */
  sizeOf(slot: number): number {
    return this.height[slot] || this.unit;
  }

  /** Genes that show, as the recording has them for the animal now in a slot; null if there is none. */
  genesOf(slot: number): Uint8Array | null {
    const k = this.lookFrame[slot];
    if (k === undefined || k === 255) return null;
    return this.rec.frames[k].looks.genes.subarray(this.lookRow[slot] * LOOKS, (this.lookRow[slot] + 1) * LOOKS);
  }

  /** True if the creature now drawn in this slot is the one alive at the end of the recording. */
  isLiveOccupant(slot: number): boolean {
    const { frames, ticks } = this.rec;
    if (slot < 0 || slot >= this.slots || frames.length < ticks.length) return false;
    return frames[frames.length - 1].act[slot] !== REPLAY_EMPTY && Math.floor(this.t) >= this.since[slot];
  }

  /** Is anyone in this slot at this moment of the recording? */
  has(slot: number): boolean {
    return this.actOf(slot) >= 0;
  }

  /** Where the animal in a slot stands now. False if there is none. */
  place(slot: number, out: THREE.Vector3): boolean {
    if (!this.has(slot)) return false;
    const seat = this.seatOf[slot];
    if (seat >= 0 && this.shown[seat] && this.used[seat] >= this.picture - 1) {
      out.set(this.px[seat], this.py[seat], this.pz[seat]);
      return true;
    }
    const [x, y] = this.at(slot);
    const half = this.world.size / 2;
    out.set(x - half, Math.max(0, this.heightAt(x, y)), y - half);
    return true;
  }

  /** Cell position of a slot's animal between two recorded frames. */
  private at(slot: number): [number, number] {
    const k = Math.floor(this.t);
    const f = this.rec.frames[k];
    const g = this.rec.frames[Math.min(this.rec.frames.length - 1, k + 1)];
    const stay = g.act[slot] === REPLAY_EMPTY || (g !== f && (g.act[slot] & REPLAY_NEW) !== 0);
    const a = stay ? 0 : this.t - k;
    return [(f.x[slot] + (g.x[slot] - f.x[slot]) * a) / this.rec.scale, (f.y[slot] + (g.y[slot] - f.y[slot]) * a) / this.rec.scale];
  }

  /** Nearest creature to a point on the ground, or -1. */
  nearest(x: number, z: number, radius: number): number {
    const half = this.world.size / 2;
    let best = -1;
    let bestD = radius * radius;
    const spot = new THREE.Vector3();
    this.around(x + half, z + half, radius, (s) => {
      if (!this.place(s, spot)) return;
      const d = (spot.x - x) ** 2 + (spot.z - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    });
    return best;
  }

  /** Everyone filed near a place, in cells. */
  private around(x: number, y: number, radius: number, visit: (slot: number) => void): void {
    const { head, next, side } = this.files[0];
    const r = radius + STRAY;
    const x1 = Math.min(side - 1, Math.floor((x + r) / TILE));
    const y1 = Math.min(side - 1, Math.floor((y + r) / TILE));
    for (let v = Math.max(0, Math.floor((y - r) / TILE)); v <= y1; v++) for (let u = Math.max(0, Math.floor((x - r) / TILE)); u <= x1; u++) for (let s = head[v * side + u]; s >= 0; s = next[s]) visit(s);
  }

  get playback(): Playback | null {
    const { ticks, interval } = this.rec;
    if (ticks.length < 2) return null;
    const last = ticks.length - 1;
    return { tick: ticks[0] + Math.min(last, this.t) * interval, startTick: ticks[0], endTick: ticks[last], atEnd: this.t >= last };
  }

  restart(): void {
    this.t = 0;
    this.hold = 0;
    this.applied = -1;
  }

  /** Ground height between cell centres, so animals do not step up and down as they cross cells. */
  private heightAt(x: number, y: number): number {
    const size = this.world.size;
    const cx = Math.min(size - 1.001, Math.max(0, x));
    const cy = Math.min(size - 1.001, Math.max(0, y));
    const ix = cx | 0;
    const iy = cy | 0;
    const fx = cx - ix;
    const fy = cy - iy;
    const i = iy * size + ix;
    const h = this.heights;
    return (h[i] * (1 - fx) + h[i + 1] * fx) * (1 - fy) + (h[i + size] * (1 - fx) + h[i + size + 1] * fx) * fy;
  }

  /** What the animal in a slot is doing at this moment of the recording (an Act), or -1 if it is not there. */
  actOf(slot: number): number {
    if (slot < 0 || slot >= this.slots) return -1;
    const k = Math.floor(this.t);
    const a = this.rec.frames[k].act[slot];
    if (a === REPLAY_EMPTY) return -1;
    const g = this.rec.frames[Math.min(this.rec.frames.length - 1, k + 1)].act[slot];
    // About to die, or already replaced, before the next frame.
    if (this.t - k >= 0.6 && (g === REPLAY_EMPTY || g & REPLAY_NEW)) return -1;
    return a & REPLAY_ACT;
  }

  /** Find whom a fighter, friend, mobber or stalker is dealing with: the nearest animal that fits. Done once per recorded frame. */
  private pairUp(seat: number, frame: number): void {
    if (this.pairedAt[seat] === frame) return;
    this.pairedAt[seat] = frame;
    this.partner[seat] = -1;
    const f = this.rec.frames[frame];
    const who = this.slotAt[seat];
    if (who < 0) return;
    const mine = f.act[who] & REPLAY_ACT;
    if (!TOWARD.has(mine)) return;
    const per = this.rec.scale;
    const x = f.x[who];
    const y = f.y[who];
    let best = (NEAR_CELLS * per) ** 2;
    const kindAt = (s: number) => (this.lookFrame[s] === 255 ? 0 : this.rec.frames[this.lookFrame[s]].looks.species[this.lookRow[s]]);
    const own = this.kind[seat];
    this.around(x / per, y / per, NEAR_CELLS - STRAY, (o) => {
      if (o === who || f.act[o] === REPLAY_EMPTY) return;
      const d = (f.x[o] - x) ** 2 + (f.y[o] - y) ** 2;
      if (d >= best) return;
      const other = f.act[o] & REPLAY_ACT;
      if (mine === Act.Fight ? other === Act.Fight && kindAt(o) === own : mine === Act.Bond ? other === Act.Bond : mine === Act.Mob ? other === Act.Hunt || other === Act.Stalk : kindAt(o) !== own) {
        best = d;
        this.partner[seat] = o;
      }
    });
  }

  /** Move the recording on. */
  private advance(dt: number, step: number): void {
    const { frames, ticks } = this.rec;
    const have = frames.length - 1;
    if (!this.paused) {
      if (this.t >= ticks.length - 1) {
        this.hold += dt;
        if (this.hold > HOLD_SECONDS && have > 0) this.restart();
      } else this.t = Math.min(have, this.t + step * FRAMES_PER_SECOND); // never past what has arrived
    }
    const f0 = Math.floor(this.t);
    while (this.applied < f0) this.admit(++this.applied);

    // File everyone under the square they stand in, the next frame ahead of time.
    const per = TILE * this.rec.scale;
    if (this.files[0].frame !== f0) {
      if (this.files[1].frame === f0) this.files.reverse();
      else this.files[0].begin(f0);
    }
    if (!this.files[0].ready) this.files[0].add(frames[f0], per, this.slots, this.height);
    const then = f0 >= ticks.length - 1 ? 0 : Math.min(have, f0 + 1);
    const ahead = this.files[1];
    if (then !== f0) {
      if (ahead.frame !== then) ahead.begin(then);
      else if (!ahead.ready) ahead.add(frames[then], per, Math.max(FILED, this.slots / 20), this.height);
    }
    const f1 = Math.min(have, f0 + 1);
    this.crowd.show(f0, f1, this.t - f0, f1 === f0 ? [0, 1] : f1 >= ticks.length - 1 ? [0] : [f1 + 1]);
  }

  /** Decide who has a body in this picture. */
  private seat(camera: THREE.PerspectiveCamera, pixels: number): void {
    // In a great crowd, every second picture will do: who counts as near has slack enough for one.
    const missing = this.pinned >= 0 && this.seatOf[this.pinned] < 0 && this.has(this.pinned);
    this.rested = !this.rested && !missing && this.active > 300 && this.slots > 100_000;
    if (this.rested) return;
    this.picture++;
    const now = this.picture;
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const { planes } = this.frustum;
    const zoom = (camera.projectionMatrix.elements[5] * pixels) / 2;
    const cam = camera.position;
    const half = this.world.size / 2;
    const f0 = Math.floor(this.t);
    const f = this.rec.frames[f0];
    const g = this.rec.frames[Math.min(this.rec.frames.length - 1, f0 + 1)];
    const a = this.t - f0;
    const per = this.rec.scale;
    const room = Math.max(1, Math.min(this.seats, Math.round(this.seats * this.effort)));
    const limit = Math.ceil(room * 0.94);
    let n = 0;
    let want = 0;
    const late: number[] = [];
    const take = (s: number): void => {
      const seat = this.seatOf[s];
      if (seat >= 0) {
        if (this.used[seat] !== now) {
          this.used[seat] = now;
          this.list[n++] = seat;
        }
      } else late.push(s);
    };
    if (this.pinned >= 0 && this.has(this.pinned) && this.lookFrame[this.pinned] !== 255) take(this.pinned);
    const reach = (MOST_SCALE * this.unit * zoom) / this.body;
    // From high above nobody is near enough, and nothing needs looking up.
    if (cam.y < reach) {
      const { head, next, side, tall } = this.files[0];
      const bar = this.body * 0.95;
      const x0 = Math.max(0, Math.floor((cam.x + half - reach) / TILE));
      const x1 = Math.min(side - 1, Math.floor((cam.x + half + reach) / TILE));
      const y0 = Math.max(0, Math.floor((cam.z + half - reach) / TILE));
      const y1 = Math.min(side - 1, Math.floor((cam.z + half + reach) / TILE));
      const wide = TILE * 0.71 + STRAY;
      const tiles: [number, number][] = [];
      for (let v = y0; v <= y1; v++) {
        for (let u = x0; u <= x1; u++) {
          const t = v * side + u;
          if (head[t] < 0) continue;
          const mx = (u + 0.5) * TILE - half;
          const mz = (v + 0.5) * TILE - half;
          const my = Math.max(0, this.heights[Math.min(this.world.size - 1, v * TILE + 8) * this.world.size + Math.min(this.world.size - 1, u * TILE + 8)]);
          const d = Math.hypot(mx - cam.x, my - cam.y, mz - cam.z);
          if (tall[t] * zoom < bar * (d - wide * 1.6)) continue;
          let out = false;
          for (let q = 0; q < 4 && !out; q++) out = planes[q].normal.x * mx + planes[q].normal.y * my + planes[q].normal.z * mz + planes[q].constant < -wide * 1.8;
          if (!out) tiles.push([d, t]);
        }
      }
      // The nearest first, so that if there is not room for all it is the far ones who go without.
      tiles.sort((p, q) => p[0] - q[0]);
      for (const [d, t] of tiles) {
        const lean = zoom / Math.max(1, d - wide * 1.6);
        for (let s = head[t]; s >= 0; s = next[s]) {
          const scale = this.height[s];
          // Too small for its square's distance, without working out where exactly it stands.
          if (scale * lean < bar) continue;
          const stay = g.act[s] >= REPLAY_NEW;
          const wx = (stay ? f.x[s] : f.x[s] + (g.x[s] - f.x[s]) * a) / per;
          const wy = (stay ? f.y[s] : f.y[s] + (g.y[s] - f.y[s]) * a) / per;
          const x = wx - half;
          const z = wy - half;
          const y = Math.max(0, this.heights[Math.min(this.world.size - 1, wy | 0) * this.world.size + Math.min(this.world.size - 1, wx | 0)]) + scale * 0.5;
          const px = (scale * zoom) / Math.max(1, Math.sqrt((x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2));
          if (px < bar) continue;
          let out = false;
          for (let q = 0; q < 4 && !out; q++) out = planes[q].normal.x * x + planes[q].normal.y * y + planes[q].normal.z * z + planes[q].constant < -scale * 2.5;
          if (out) continue;
          want++;
          if (n + late.length < limit) take(s);
        }
        if (want > limit * 1.6) break;
      }
    }
    // Raise the bar quickly when a crowd comes into view, lower it gently when it has gone.
    if (want > limit) this.body *= Math.min(1.25, Math.sqrt(want / limit) * 1.02);
    else if (want < limit * 0.8 && this.body > this.settings.body) this.body = Math.max(this.settings.body, this.body / 1.02);

    // Bodies for newcomers, out of seats nobody in view needs.
    let free = 0;
    for (let i = 0; i < late.length && i < NEWCOMERS && n < room; i++) {
      while (free < this.seats && this.used[free] === now) free++;
      if (free >= this.seats) break;
      this.settle(free, late[i]);
      this.used[free] = now;
      this.list[n++] = free;
    }
    this.active = n;
  }

  /** Advance the recording and pose everyone who has a body. `pixels` is the height of the picture. */
  update(dt: number, camera: THREE.PerspectiveCamera, pixels: number): void {
    const size = this.world.size;
    const half = size / 2;
    const step = this.paused ? 0 : dt * this.speed; // a paused recording stands still, legs and wings included
    this.clock += step;
    this.uniforms.uTime.value = this.clock % 3600;
    this.advance(dt, step);
    this.seat(camera, pixels);
    if (!this.active) return;
    const { frames } = this.rec;
    const f0 = Math.floor(this.t);
    const f1 = Math.min(frames.length - 1, f0 + 1);
    const a = this.t - f0;
    const moving = f1 !== f0;
    const f = frames[f0];
    const g = frames[f1];
    const before = frames[Math.max(0, f0 - 1)];
    const after = frames[Math.min(frames.length - 1, f1 + 1)];
    const steps = this.rec.scale;
    const water = this.world.stat.water;
    for (let n = 0; n < this.active; n++) this.pairUp(this.list[n], f0);
    const E = this.ease;
    const P = this.pose;
    // Smooth curve through the recorded positions, flat where a creature stops so it never overshoots.
    const a2 = a * a;
    const h1 = a2 * (3 - 2 * a);
    const h2 = a * (1 - a) * (1 - a);
    const h3 = a2 * (a - 1);
    const d1 = 6 * a * (1 - a);
    const d2 = 1 - 4 * a + 3 * a2;
    const d3 = 3 * a2 - 2 * a;
    // How far each kind of change gets toward its goal this frame.
    const part = (rate: number) => 1 - Math.exp(-step * rate);
    const k12 = part(12);
    const k7 = part(7);
    const k6 = part(6);
    const k5 = part(5);
    const k4 = part(4);
    const k3 = part(3);
    const k2 = part(2.5);
    const k1 = part(1.3);
    const slope = (before: number, after: number) => (before * after <= 0 ? 0 : (2 * before * after) / (before + after));
    for (let n = 0; n < this.active; n++) {
      // `s` is its seat here, `who` its slot in the recording.
      const s = this.list[n];
      const who = this.slotAt[s];
      if (who < 0) {
        this.shown[s] = 0; // its animal has just gone
        continue;
      }
      let x = 0;
      let y = 0;
      let vx = 0;
      let vy = 0;
      let act: number = REPLAY_EMPTY;
      let dying = 0;
      const a0 = f.act[who];
      const a1 = g.act[who];
      const ill = (a0 & REPLAY_ILL) !== 0;
      if (a0 !== REPLAY_EMPTY && (!moving || (a1 !== REPLAY_EMPTY && !(a1 & REPLAY_NEW)))) {
        const x0 = f.x[who];
        const y0 = f.y[who];
        const dx = g.x[who] - x0;
        const dy = g.y[who] - y0;
        const same = moving && !(a0 & REPLAY_NEW) && before !== f;
        const next = moving && after !== g && after.act[who] !== REPLAY_EMPTY && !(after.act[who] & REPLAY_NEW);
        const mx0 = same ? slope(x0 - before.x[who], dx) : dx;
        const my0 = same ? slope(y0 - before.y[who], dy) : dy;
        const mx1 = next ? slope(dx, after.x[who] - g.x[who]) : dx;
        const my1 = next ? slope(dy, after.y[who] - g.y[who]) : dy;
        x = (x0 + dx * h1 + mx0 * h2 + mx1 * h3) / steps;
        y = (y0 + dy * h1 + my0 * h2 + my1 * h3) / steps;
        vx = ((dx * d1 + mx0 * d2 + mx1 * d3) / steps) * FRAMES_PER_SECOND;
        vy = ((dy * d1 + my0 * d2 + my1 * d3) / steps) * FRAMES_PER_SECOND;
        act = a0 & REPLAY_ACT;
      } else if (a0 !== REPLAY_EMPTY && a < 0.6) {
        x = f.x[who] / steps; // about to vanish: it dies before the next frame
        y = f.y[who] / steps;
        act = a0 & REPLAY_ACT;
        dying = a / 0.6;
      }
      if (act === REPLAY_EMPTY) {
        this.shown[s] = 0;
        continue;
      }
      const fresh = !this.shown[s];
      const wx = x - half;
      const wz = y - half;
      const cell = Math.min(size - 1, Math.max(0, y | 0)) * size + Math.min(size - 1, Math.max(0, x | 0));
      const scale = this.scale[s];
      const close = this.level[s] < 2;
      const e = s * EASED;
      const q = s * 4;

      // The sea floor is below zero: wade where it is shallow, float where it is not.
      const wetCell = water[cell] === Water.Ocean || water[cell] === Water.Lake;
      const swim = this.swim[s];
      const wing = this.wing[s];
      const flying = AIRBORNE[act] || (wing > FLIGHT && wing > swim && water[cell] === Water.Ocean && !AFLOAT[act]);
      let floor = close || wetCell ? this.heightAt(x, y) : this.heights[cell];
      let wet = 0;
      const back = this.build[q + 2];
      if (!flying && (floor < 0 || (wetCell && (AFLOAT[act] || water[cell] === Water.Ocean)))) {
        const level = water[cell] === Water.Lake ? floor : 0;
        const afloat = level - (back - (0.1 + 0.05 * swim)) * scale; // only the back shows above the surface
        if (floor < afloat || water[cell] === Water.Lake) {
          floor = afloat;
          wet = 1;
        } else wet = clamp01(-floor / Math.max(0.01, -afloat)) * 0.5 * swim;
      }
      if (floor < 0 && flying) floor = 0;

      const speed = Math.sqrt(vx * vx + vy * vy);
      const pace = speed / scale; // body lengths a second
      let turn = 0;
      // Each animal keeps its own time in everything it repeats: no two nod, dig or display together.
      const own = (who * 0.7548776662) % 1;
      const beat = this.clock * (0.82 + 0.36 * own) + own * 97;
      const friend = this.partner[s];
      const mate = friend >= 0 ? this.seatOf[friend] : -1;
      let faceX = 0;
      let faceZ = 0;
      let apart = 0;
      if (mate >= 0 && this.shown[mate]) {
        const m = mate * EASED;
        faceX = this.px[mate] - E[m + Ease.AsideX] - wx;
        faceZ = this.pz[mate] - E[m + Ease.AsideZ] - wz;
        apart = Math.sqrt(faceX * faceX + faceZ * faceZ);
        if (apart < 0.05) {
          // On the very same spot: part along a line both agree on.
          const line = Math.min(who, friend) * 2.4;
          const side = who < friend ? 1 : -1;
          faceX = Math.sin(line) * side;
          faceZ = Math.cos(line) * side;
        } else {
          faceX /= apart;
          faceZ /= apart;
        }
      }
      const facing = (faceX !== 0 || faceZ !== 0) && pace < 0.7;
      if (facing && !flying) {
        // Friends lying or standing together settle side by side; everyone else looks the other in the eye.
        const beside = act === Act.Bond ? [0.5, 0.1, 0][bondMood(who, friend, this.clock)] * (who < friend ? 1 : -1) : 0;
        let d = Math.atan2(faceX, faceZ) + beside * Math.PI - this.heading[s];
        d -= Math.round(d / TAU) * TAU;
        turn = fresh ? d : d * k4;
        this.heading[s] += turn;
      } else if (speed > 0.06) {
        let d = Math.atan2(vx, vy) - this.heading[s];
        d -= Math.round(d / (Math.PI * 2)) * Math.PI * 2;
        turn = fresh ? d : d * Math.min(1, step * (3 + pace * 5));
        this.heading[s] += turn;
      }

      // What it is doing, as a pose to ease toward.
      let stride = clamp01(pace * 2.2);
      let run = ramp(0.85, 1.7, pace);
      let head = 0;
      let lying = 0;
      let paws = 0;
      let rear = 0; // body tipped back onto the hind legs above zero, chest down below it
      let ahead = 0; // body lengths thrown forward of where it stands
      let gap = 0; // body lengths to keep between it and the animal it is dealing with; 0 leaves both where they were
      if (act === Act.Flee || act === Act.Hunt) {
        run = Math.max(run, clamp01(pace * 2.5));
        stride = Math.max(stride, run);
        head = act === Act.Hunt ? 0.16 : -0.12;
      } else if (act === Act.Graze || act === Act.Scavenge) {
        // Heads come up now and then to look about, each in its own time, and lift to walk on.
        const look = !close ? 0 : Math.sin(this.clock * 0.37 + who * 1.7) + Math.sin(this.clock * 0.23 + who * 0.9);
        head = (close ? 0.96 + 0.05 * Math.sin(this.clock * 3.1 + who) : 0.96) * (1 - ramp(1.25, 1.6, look)) * (1 - 0.5 * ramp(0.2, 0.6, pace));
      } else if (act === Act.Drink) head = 1.03;
      else if (act === Act.Rest) {
        lying = 1 - ramp(0.05, 0.25, pace);
        head = 0.12;
      } else if (act === Act.SeekMate) head = -0.35 + 0.12 * Math.sin(beat * 5); // a proud, bobbing display
      else if (act === Act.Idle) head = -0.08;
      else if (act === Act.Trek) {
        // Head level and still, legs swinging long and even: it is going somewhere.
        stride = Math.max(stride, 0.62);
        run *= 0.4;
        head = 0.13;
      } else if (act === Act.Fight) {
        // Square up, then lunge head down; now and then rise on the hind legs.
        const swing = Math.sin(beat * 2.7);
        const lunge = swing > 0 ? swing * swing * swing : 0;
        const rise = ramp(0.55, 0.95, Math.sin(beat * 0.9 + 2)) * (1 - lunge);
        head = 0.42 * lunge - 0.3 * rise + 0.12;
        rear = 0.5 * rise - 0.1 * lunge;
        paws = rise * 0.8;
        ahead = 0.34 * lunge - 0.1 * (1 - lunge);
        stride = Math.max(stride, 0.35 + 0.4 * lunge);
        gap = 1.24;
      } else if (act === Act.Bond) {
        const mood = bondMood(who, friend, this.clock);
        if (mood === 0) {
          // Lying flank to flank, a head across the other's back.
          lying = 1 - ramp(0.1, 0.35, pace);
          head = 0.1 + 0.1 * Math.sin(beat * 0.4);
          gap = 0.5;
        } else if (mood === 1) {
          // Standing shoulder to shoulder, nibbling at the other's neck by turns.
          const mine = ramp(-0.1, 0.4, Math.sin(this.clock * 0.35 + (friend + who) + (who < friend ? 0 : Math.PI)));
          head = -0.1 + 0.3 * mine + 0.06 * mine * Math.sin(beat * 9);
          gap = 1.02;
        } else {
          // Play: a bow with the chest on the ground, a bounce, and round again.
          const turnIn = Math.sin(beat * 1.3);
          const bow = ramp(0, 0.45, turnIn);
          const hop = ramp(0.2, 0.7, -turnIn);
          paws = -bow;
          rear = -0.34 * bow + 0.3 * hop * Math.max(0, Math.sin(beat * 7));
          head = -0.45 * bow;
          stride = Math.max(stride, 0.5 * hop);
          gap = 1.5;
        }
      } else if (act === Act.Craft) {
        // Bouts of scraping with the forefeet, then the muzzle goes in and the whole body hauls back.
        const bout = Math.sin(beat * 0.8);
        const pull = ramp(0, 0.35, bout);
        head = 0.62 + 0.36 * pull;
        paws = 1 - pull;
        rear = pull * (0.1 + 0.09 * Math.sin(beat * 6));
        ahead = -0.1 * pull * (1 + Math.sin(beat * 6));
      } else if (act === Act.Stalk) {
        // Belly low, neck stretched out flat, one slow foot at a time.
        lying = 0.44;
        head = 0.4 + 0.03 * Math.sin(beat * 0.7);
        run = 0;
        stride *= 0.8;
      } else if (act === Act.Mob) {
        // Raised to look big, stamping, with sudden short charges.
        const swing = Math.sin(beat * 1.7);
        const charge = swing > 0.3 ? (swing - 0.3) / 0.7 : 0;
        head = -0.42 + 0.5 * charge;
        rear = 0.2 * (1 - charge);
        paws = 0.45 * (1 - charge);
        ahead = 0.6 * charge;
        run = Math.max(run, charge);
        stride = Math.max(stride, 0.3 + 0.7 * charge);
      }
      if (ill && act !== Act.Flee) {
        // Sick: head hanging, dragging its feet.
        head = Math.max(head, 0.42 + 0.04 * Math.sin(beat));
        run *= 0.5;
        stride *= 0.8;
      }
      if (wet > 0.5) head = Math.min(head, -0.3 * (1 - swim));
      if (flying) {
        head = 0.1;
        lying = paws = rear = ahead = gap = 0;
      } else if (wet > 0.5) paws = rear = 0;
      const to = (i: number, v: number, f: number) => (E[e + i] += (v - E[e + i]) * (fresh ? 1 : f));
      to(Ease.Stride, flying ? 0 : stride, k7);
      to(Ease.Run, run, k5);
      to(Ease.Head, head, k3);
      to(Ease.Lying, lying, k2);
      to(Ease.Wet, wet, k4);
      const air = flying || E[e + Ease.Air] > 0.001 ? to(Ease.Air, flying ? 1 : 0, k2) : (E[e + Ease.Air] = 0);
      let altitude = 0;
      const rate = step > 0 && !fresh ? turn / step : 0;
      if (air > 0) {
        const high = (1.3 + 0.9 * (((who * 0.618) % 1) + 0.25 * Math.sin(this.clock * 0.6 + who))) * scale + 1.2;
        const before = E[e + Ease.Altitude];
        altitude = to(Ease.Altitude, flying ? high : 0, k1);
        const climb = step > 0 && !fresh ? (altitude - before) / step : 0;
        to(Ease.Pitch, Math.max(-0.5, Math.min(0.5, (-climb / Math.max(1, speed + scale)) * 0.8)) * air, k4);
        // Beat hard to climb, then hold the wings still and glide.
        const glide = ramp(-0.1, 0.5, Math.sin(this.clock * 0.55 + who * 2.1));
        to(Ease.Beat, clamp01(1 - 0.85 * glide + climb * 0.4), k2);
        this.flap[s] = (this.flap[s] + step * (5 + 9 / Math.sqrt(1 + scale)) * (0.35 + 0.65 * E[e + Ease.Beat])) % (Math.PI * 2);
      } else {
        E[e + Ease.Altitude] = 0;
        to(Ease.Pitch, -0.22 * wet * (1 - swim) - rear, k6);
      }
      if (close || air > 0) {
        // Birds bank into turns; everyone else leans a touch at speed.
        to(Ease.Roll, Math.max(-0.9, Math.min(0.9, -rate * (0.35 * air + 0.035 * E[e + Ease.Run]))), k4);
      } else E[e + Ease.Roll] = 0;
      if (close) {
        const lookAbout = Math.max(0, Math.sin(this.clock * 0.31 + who * 2.3) - 0.55) * Math.sin(this.clock * 0.77 + who * 4.1) * 1.6;
        to(Ease.Glance, pace < 0.25 && head < 0.3 && !flying ? lookAbout : 0, k2);
        const reach = 0.35 * scale;
        const level = (1 - clamp01(E[e + Ease.Wet] * 2)) * (1 - air);
        const steep = (v: number) => Math.max(-1.1, Math.min(1.1, v)) * level;
        const f = this.flat[s] ? 1 : k6; // coming into view: stand properly at once
        const east = this.heightAt(x + reach, y);
        const west = this.heightAt(x - reach, y);
        const south = this.heightAt(x, y + reach);
        const north = this.heightAt(x, y - reach);
        to(Ease.SlopeX, steep((east - west) / (2 * reach)), f);
        to(Ease.SlopeZ, steep((south - north) / (2 * reach)), f);
        // In a dip the ground rises toward the feet: stand on it rather than in it.
        if (wet === 0) floor = Math.max(floor, (east + west) / 2, (south + north) / 2);
      } else {
        // Too far away to see any of this.
        E[e + Ease.Glance] = 0;
        E[e + Ease.SlopeX] = 0;
        E[e + Ease.SlopeZ] = 0;
      }

      // Steps keep pace with the ground covered, so feet do not slide; swimmers and flyers keep their own beat.
      const legs = this.build[q + 3] * 1.7;
      const length = Math.max(0.3, legs * (1 + 1.3 * E[e + Ease.Run]));
      const cadence = Math.min(3.4, pace / length) * (1 - E[e + Ease.Wet]) + E[e + Ease.Wet] * (0.7 + Math.min(1.2, pace * 0.6));
      this.gait[s] = (this.gait[s] + step * cadence * Math.PI * 2) % (Math.PI * 4);

      to(Ease.Paws, paws, k6);
      let besideX = 0;
      let besideZ = 0;
      if (facing && gap > 0 && this.shown[mate]) {
        // Each covers half the way to the distance they would really keep, but never far from its recorded spot.
        const move = Math.max(-0.9, Math.min(2.2, (apart - gap * 0.5 * (scale + this.scale[mate])) / 2));
        besideX = faceX * move;
        besideZ = faceZ * move;
      }
      if (ahead !== 0) {
        besideX += Math.sin(this.heading[s]) * ahead * scale;
        besideZ += Math.cos(this.heading[s]) * ahead * scale;
      }
      const shifted = besideX !== 0 || besideZ !== 0 || E[e + Ease.AsideX] !== 0 || E[e + Ease.AsideZ] !== 0;
      if (shifted) {
        const near = Math.abs(to(Ease.AsideX, besideX, k6)) + Math.abs(to(Ease.AsideZ, besideZ, k6));
        if (near < 0.002 && besideX === 0 && besideZ === 0) E[e + Ease.AsideX] = E[e + Ease.AsideZ] = 0;
      }
      const drawX = wx + E[e + Ease.AsideX];
      const drawZ = wz + E[e + Ease.AsideZ];
      this.px[s] = drawX;
      this.pz[s] = drawZ;
      this.ground[s] = fresh || this.flat[s] ? floor : (this.ground[s] += (floor - this.ground[s]) * k12);
      this.flat[s] = close ? 0 : 1;
      const lift = this.ground[s] + altitude;
      this.py[s] = Math.max(0, lift);
      this.shown[s] = 1;
      const o = s * POSE_FLOATS;
      P[o] = drawX;
      // Tipping turns the body about its middle; this keeps the feet it stands on at ground level: the hind feet, with the chest down between flat forelegs in a play bow.
      const tip = air > 0 || wet > 0.5 ? 0 : Math.abs(E[e + Ease.Pitch]) * 0.33 * (1 + 2 * Math.min(0, E[e + Ease.Paws]));
      P[o + 1] = lift + (tip - ramp(0.15, 1, dying) * 0.1) * scale;
      P[o + 2] = drawZ;
      P[o + 3] = this.heading[s];
      P[o + 4] = s;
      P[o + 5] = scale;
      P[o + 6] = E[e + Ease.SlopeX];
      P[o + 7] = E[e + Ease.SlopeZ];
      P[o + 8] = this.gait[s];
      P[o + 9] = E[e + Ease.Stride] * (1 - dying);
      P[o + 10] = E[e + Ease.Run];
      P[o + 11] = E[e + Ease.Head];
      P[o + 12] = Math.max(E[e + Ease.Lying], ramp(0, 0.7, dying) * 0.8);
      P[o + 13] = E[e + Ease.Wet];
      P[o + 14] = air;
      // On the ground, where wings are folded, the same two numbers work the forefeet.
      P[o + 15] = air > 0 ? E[e + Ease.Beat] : E[e + Ease.Paws];
      P[o + 16] = air > 0 ? this.flap[s] : (beat * 11) % TAU;
      P[o + 17] = E[e + Ease.Roll] + ramp(0.2, 1, dying) * (who & 1 ? 1.25 : -1.25) * (1 - E[e + Ease.Wet]);
      P[o + 18] = E[e + Ease.Pitch];
      P[o + 19] = E[e + Ease.Glance];
    }
  }

  /** Choose a body for everyone in view and hand their poses to the graphics card. */
  private fill(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera): void {
    this.sendLooks(renderer);
    // Everyone has a body from `body` pixels up; the points take the rest, by the same measure.
    const body = this.body * 1.04;
    const picture = renderer.getRenderTarget() ?? renderer.domElement;
    const pixels = picture.height;
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const c = camera.matrixWorld.elements;
    // Pixels covered by something one unit tall, one unit away.
    const zoom = (camera.projectionMatrix.elements[5] * pixels) / 2;
    this.crowd.aim(zoom, body, Math.max(1, pixels / 1100), picture.width * pixels);
    const near = this.settings.near * this.strict;
    const mid = this.settings.mid * this.strict;
    const n = [0, 0, 0];
    const P = this.pose;
    const shade = this.shadows.geometry.userData as { data: THREE.InstancedInterleavedBuffer; room: number };
    const wake = this.wakes.geometry.userData as { data: THREE.InstancedInterleavedBuffer; room: number };
    const sd = shade.data.array as Float32Array;
    const wd = wake.data.array as Float32Array;
    const arrays = this.levels.map((l) => l.poses.array as Float32Array);
    const rooms = this.levels.map((l) => l.room);
    if (!this.lamps) {
      const found: THREE.DirectionalLight[] = [];
      this.scene.traverse((o) => (o as THREE.DirectionalLight).isDirectionalLight && found.push(o as THREE.DirectionalLight));
      this.lamps = found;
    }
    let sun = 0;
    for (const l of this.lamps) if (l.visible) sun += l.color.r * l.intensity;
    const dark = 1 - ramp(0.5, 1.9, sun);
    const glows = this.light;
    let ns = 0;
    let nw = 0;
    let nd = 0;
    const puff = this.dust.geometry.userData as { data: THREE.InstancedInterleavedBuffer; room: number };
    const dd = puff.data.array as Float32Array;
    let wantNear = 0;
    for (let i = 0; i < this.active; i++) {
      const s = this.list[i];
      if (!this.shown[s]) continue;
      const o = s * POSE_FLOATS;
      const scale = P[o + 5];
      this.ball.center.set(P[o], P[o + 1] + scale * 0.5, P[o + 2]);
      this.ball.radius = scale * 1.5;
      if (!this.frustum.intersectsSphere(this.ball)) {
        this.level[s] = 2;
        continue;
      }
      const dx = P[o] - c[12];
      const dy = this.ball.center.y - c[13];
      const dz = P[o + 2] - c[14];
      const px = (scale * zoom) / Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
      if (px < body) continue;
      // A little slack either side of the line stops bodies flickering between levels.
      const was = this.level[s];
      let k = px > near * (was === 0 ? 0.92 : 1.05) ? 0 : px > mid * (was <= 1 ? 0.92 : 1.05) ? 1 : 2;
      if (k === 0) wantNear++;
      while (k < 2 && n[k] >= rooms[k]) k++;
      this.level[s] = k;
      const to = arrays[k];
      const at = n[k]++ * POSE_FLOATS;
      for (let i = 0; i < POSE_FLOATS; i++) to[at + i] = P[o + i];

      const wet = P[o + 13];
      const q = s * 4;
      if (wet < 0.5 && px > 1.5) {
        const up = this.py[s] - Math.max(0, this.ground[s]);
        const spread = 1 + 0.9 * P[o + 14];
        const at = ns++ * PATCH;
        sd[at] = P[o];
        sd[at + 1] = Math.max(0, this.ground[s]) + 0.05 + 0.015 * scale;
        sd[at + 2] = P[o + 2];
        sd[at + 3] = P[o + 3];
        sd[at + 4] = this.build[q] * scale * spread * 1.35;
        sd[at + 5] = this.build[q + 1] * scale * 1.2;
        sd[at + 6] = P[o + 6];
        sd[at + 7] = P[o + 7];
        sd[at + 8] = 0.6 / (1 + up * 0.12);
        const l = s * 3;
        const lit = dark * Math.max(glows[l], glows[l + 1], glows[l + 2]);
        sd[at + 9] = glows[l] * dark;
        sd[at + 10] = glows[l + 1] * dark;
        sd[at + 11] = glows[l + 2] * dark;
        if (lit > 0) {
          sd[at + 4] *= 1 + 1.6 * lit;
          sd[at + 5] *= 1 + 0.9 * lit;
        }
      }
      if (wet > 0.3 && k < 2 && nw < wake.room) {
        const at = nw++ * PATCH;
        wd[at] = P[o];
        wd[at + 1] = this.py[s] + 0.06;
        wd[at + 2] = P[o + 2];
        wd[at + 3] = P[o + 3];
        wd[at + 4] = scale;
        wd[at + 5] = clamp01(0.15 + P[o + 9]);
      }
    }
    // Dust hangs where feet are scuffing hard: fighting, charging, digging.
    const acts = this.rec.frames[Math.floor(this.t)].act;
    for (let i = 0; i < this.active && nd < puff.room; i++) {
      const s = this.list[i];
      const act = acts[this.slotAt[s]] & REPLAY_ACT;
      if ((act !== Act.Fight && act !== Act.Mob && act !== Act.Craft) || !this.shown[s] || this.level[s] > 1) continue;
      const o = s * POSE_FLOATS;
      if (P[o + 13] > 0.2 || P[o + 14] > 0) continue;
      const at = nd++ * PATCH;
      const front = act === Act.Craft ? 0.15 : act === Act.Fight ? 0.35 : -0.1;
      dd[at] = P[o] + Math.sin(P[o + 3]) * front * P[o + 5];
      dd[at + 1] = this.ground[s];
      dd[at + 2] = P[o + 2] + Math.cos(P[o + 3]) * front * P[o + 5];
      dd[at + 3] = (s * 0.6180339887) % 1;
      dd[at + 4] = P[o + 5];
      dd[at + 5] = act === Act.Craft ? 0.45 * Math.max(0, P[o + 15]) : 0.4 + 0.5 * P[o + 9];
      dd[at + 6] = 1 - dark;
    }
    // In a crowd, ask for a bigger size on screen before spending a detailed body on it.
    const over = Math.max(wantNear / this.settings.nearMax, n[1] / this.settings.midMax);
    if (over > 1) this.strict = Math.min(8, this.strict * 1.06);
    else if (over < 0.75 && this.strict > 1) this.strict = Math.max(1, this.strict / 1.03);
    const send = (mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>, data: THREE.InstancedInterleavedBuffer, count: number) => {
      mesh.geometry.instanceCount = count;
      mesh.visible = count > 0;
      data.clearUpdateRanges();
      if (count === 0) return;
      data.addUpdateRange(0, count * data.stride);
      data.needsUpdate = true;
    };
    this.levels.forEach((l, k) => {
      send(l.mesh, l.poses, n[k]);
      this.drawn[k] = n[k];
    });
    send(this.shadows, shade.data, ns);
    send(this.wakes, wake.data, nw);
    send(this.dust, puff.data, nd);
  }

  dispose(): void {
    this.scene.remove(this.group);
    if (this.scene.onBeforeRender === this.hook) this.scene.onBeforeRender = this.hadHook;
    for (const m of [...this.levels.map((l) => l.mesh), this.shadows, this.wakes, this.dust]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    this.crowd.dispose();
    this.looks.dispose();
  }
}

/** How two friends are spending this while together: 0 lying close, 1 grooming, 2 playing. Both sides reach the same answer, and it changes now and then. */
function bondMood(s: number, mate: number, clock: number): number {
  const pair = mate < 0 ? s : Math.min(s, mate) * 31 + Math.max(s, mate);
  const own = (pair * 0.6180339887) % 1;
  return Math.floor(((own * 7 + Math.floor(clock / (14 + 9 * own) + own * 5) * 0.37) % 1) * 3);
}

/** How far to bend the neck, and tilt the head, for the muzzle to reach the ground. */
function grazingReach(j: Float32Array): [number, number] {
  const turn = (y: number, z: number, o: number, a: number): [number, number] => {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const dy = y - j[o];
    const dz = z - j[o + 1];
    return [j[o] + dy * c - dz * s, j[o + 1] + dy * s + dz * c];
  };
  const face = Math.atan2(j[Joint.Head] - j[Joint.Nose], j[Joint.Nose + 1] - j[Joint.Head + 1]); // how far down it already points
  let best: [number, number] = [0.6, 0.3];
  let lowest = 9;
  for (let bend = 0; bend <= 2.6; bend += 0.04) {
    const tilt = Math.max(-1.4, Math.min(0.9, 1.0 - face - bend));
    let [y, z] = turn(j[Joint.Nose], j[Joint.Nose + 1], Joint.Head, tilt);
    [y, z] = turn(y, z, Joint.NeckMid, bend * 0.45);
    [y, z] = turn(y, z, Joint.NeckBase, bend * 0.55);
    if (y < lowest) {
      lowest = y;
      best = [bend, tilt];
    }
    if (y < 0.05) break;
  }
  return best;
}
