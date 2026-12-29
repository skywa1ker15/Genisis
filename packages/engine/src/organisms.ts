/**
 * Organism storage and trait model.
 *
 * Every creature is an individual with its own identity, body state and a
 * 28-gene genome inherited from its parents. Traits are never looked up from
 * a species template: everything a creature can do is derived from its own
 * genes, so two members of a "species" are never quite the same.
 *
 * Storage is structure-of-arrays for speed, and maps directly onto snapshot
 * sections so a checkpoint is the exact in-memory population.
 */

import { SHALLOW_DEPTH } from './worldgen.ts';

export const GENES = 28;
/** Genes a genome had up to snapshot schema 5. */
const GENES_V5 = 24;

/** Gene indices. Values are bytes (0..255); `u` below means value / 255. */
export const enum Gene {
  /** Body mass, 0.25 – 3.0. Bigger: stronger, longer-lived, hungrier. */
  Size = 0,
  /** Top speed. Costs resting metabolism. */
  Speed = 1,
  /** Sensing radius, 3 – 12 cells. Costs resting metabolism. */
  Sense = 2,
  /** 0 = pure plant-eater, 1 = pure meat-eater. Generalists digest both poorly. */
  Diet = 3,
  /** Litter size 1 – 6. More young means each starts with smaller reserves. */
  Fertility = 4,
  /** Parental care: how long and how generously young are nursed and led. */
  Care = 5,
  /** Preferred temperature, -5 – 35 °C. */
  Thermal = 6,
  /** Willingness to attack relatively large prey. */
  Aggression = 7,
  /** Tendency to stay with its own kind. */
  Social = 8,
  /** Lifespan. */
  Lifespan = 9,
  /** Water economy. Costs resting metabolism. */
  Thrift = 10,
  /** How early it flees from danger (and so how much feeding time it loses). */
  Caution = 11,
  /** Appearance only: body hue. */
  Hue = 12,
  /** Appearance only: lightness and marking. */
  Pattern = 13,
  /** Appearance only: slender ↔ stocky. */
  Build = 14,
  /** How error-prone copying its genes is: the raw material of evolution, at the cost of more harmful changes. */
  Mutability = 15,
  /** How fast it learns from experience and from its mother. A bigger brain costs energy. */
  Learning = 16,
  /** How genetically alike a partner must be. Low choosiness allows cross-breeding with related kinds. */
  Choosiness = 17,
  /** Horns, plates and spines: harder to kill, but heavy and costly to grow. */
  Armor = 18,
  /** Appearance only: tail length. */
  Tail = 19,
  /** Appearance only: crest, frill or ear size. */
  Crest = 20,
  /** Webbed feet, fins and a streamlined body: crosses and feeds in shallow sea. Clumsier on land. */
  Swim = 21,
  /** Limbs drawn out into wings: gliding, then true flight, over water and danger. Costly, and only light bodies manage it. */
  Wing = 22,
  /** Neck and leg length: reaches the canopy that others cannot. Costs energy and makes hiding harder. */
  Neck = 23,
  // Novelties: absent in the founders, they appear in freak births and stay only if they pay their way.
  /** Horns, antlers or tusks: hunters that fail are gored, and hunters that have them strike harder. */
  Horn = 24,
  /** Venom, advertised in vivid colours: whoever bites suffers for it, and a venomous bite brings down bigger prey. */
  Venom = 25,
  /** Living light: sees and is seen in the dark, and is admired by mates. */
  Glow = 26,
  /** A sail along the back that sheds or gathers heat: rides out cold and hot spells, at the price of a clumsy silhouette. */
  Sail = 27,
}

export const GENE_NAMES = [
  'Size', 'Speed', 'Senses', 'Diet', 'Fertility', 'Parental care', 'Preferred temperature', 'Aggression', 'Sociality', 'Lifespan', 'Water economy', 'Caution', 'Hue', 'Pattern', 'Build',
  'Mutability', 'Learning', 'Choosiness', 'Armor', 'Tail', 'Crest', 'Swimming', 'Wings', 'Neck', 'Horns', 'Venom', 'Glow', 'Sail',
] as const;

/** Genes that shape how a creature lives (appearance excluded): used to measure how far lineages have drifted apart. */
export const FUNCTIONAL_GENES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27] as const;
/** The novelty genes, the word for a body that has one, and the mean (0..255) from which a kind is said to have it. */
export const NOVELTIES = [
  { gene: Gene.Horn, word: 'horned', noun: 'horns' },
  { gene: Gene.Venom, word: 'venomous', noun: 'venom' },
  { gene: Gene.Glow, word: 'glowing', noun: 'living light' },
  { gene: Gene.Sail, word: 'sail-backed', noun: 'sails' },
] as const;
export const NOVELTY_AT = 90;
/** Limb genes: they remake the whole body, so a difference here sets two animals further apart than one in temperament. */
export const LIMB_GENES = [Gene.Swim, Gene.Wing, Gene.Neck] as const;
const LIMB_WEIGHT = 3;
const NOVELTY_WEIGHT = 1.2;
/** What sums over the functional genes are divided by: their number before the novelties, so the scale kinds are told apart on has not moved. */
export const COMPARED = 19;

/** Mean absolute difference per functional gene between two genomes (0..255), limb genes counting threefold. */
export function geneticDistance(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number): number {
  let d = 0;
  for (let k = 0; k < FUNCTIONAL_GENES.length; k++) {
    const g = FUNCTIONAL_GENES[k];
    // Genomes on record from before the limb genes existed simply lack them.
    const x = (a[ao + g] ?? 0) - (b[bo + g] ?? 0);
    d += (x < 0 ? -x : x) * (g >= Gene.Horn ? NOVELTY_WEIGHT : g >= Gene.Swim ? LIMB_WEIGHT : 1);
  }
  return d / COMPARED;
}

export const enum Act {
  Idle = 0,
  Wander = 1,
  Graze = 2,
  SeekFood = 3,
  Hunt = 4,
  Scavenge = 5,
  SeekWater = 6,
  Drink = 7,
  Flee = 8,
  SeekMate = 9,
  Follow = 10,
  Rest = 11,
  /** Shown, never chosen: any activity that has it moving through water or air (see visibleAct). */
  Swim = 12,
  Fly = 13,
  /** On a long journey, to a place remembered or into the unknown. */
  Trek = 14,
  /** Contesting food, rank or ground with one of its own kind. */
  Fight = 15,
  /** Keeping company with a familiar one: grooming, playing, lying close. */
  Bond = 16,
  /** Getting food by a learned technique (see TECHNIQUES). */
  Craft = 17,
  /** Lying in wait for prey. */
  Stalk = 18,
  /** Turning together on a hunter. */
  Mob = 19,
}
export const ACT_NAMES = ['Idle', 'Wandering', 'Grazing', 'Searching for food', 'Hunting', 'Scavenging', 'Heading to water', 'Drinking', 'Fleeing', 'Courting', 'Following its mother', 'Resting', 'Swimming', 'Flying', 'Trekking', 'Fighting', 'Keeping company', 'Working for food', 'Lying in wait', 'Mobbing a hunter'] as const;

/** Places of each sort, familiar individuals, techniques and life events one animal can hold in mind or on record. */
export const PLACES = 3;
export const BONDS = 4;
export const TECHS = 8;
/** Inherited leanings of one animal (see Instinct), and customs it can keep at a time (see customs.ts). */
export const INSTINCTS = 28;
export const CUSTOMS = 2;
export const LOG = 10;

export const enum Death {
  Starvation = 0,
  Thirst = 1,
  Predation = 2,
  Age = 3,
  Exposure = 4,
  Fire = 5,
  Disease = 6,
}
export const DEATH_NAMES = ['starvation', 'thirst', 'predation', 'old age', 'exposure', 'fire', 'disease'] as const;

export const TICKS_PER_DAY_LIFE = 144;

/** Persisted per-organism fields: name → [array type, elements per organism]. */
const FIELDS = {
  id: [Uint32Array, 1],
  species: [Uint32Array, 1],
  x: [Float32Array, 1],
  y: [Float32Array, 1],
  tx: [Float32Array, 1],
  ty: [Float32Array, 1],
  energy: [Float32Array, 1],
  water: [Float32Array, 1],
  health: [Float32Array, 1],
  age: [Uint32Array, 1],
  sex: [Uint8Array, 1],
  act: [Uint8Array, 1],
  target: [Int32Array, 1],
  targetId: [Uint32Array, 1],
  motherSlot: [Int32Array, 1],
  motherId: [Uint32Array, 1],
  fatherId: [Uint32Array, 1],
  sireId: [Uint32Array, 1],
  gen: [Uint16Array, 1],
  gest: [Uint16Array, 1],
  cool: [Uint16Array, 1],
  rest: [Uint16Array, 1],
  prefer: [Uint16Array, 1],
  timer: [Uint16Array, 1],
  parasites: [Uint8Array, 1],
  seeds: [Uint8Array, 1],
  // Learned in life (schema 3): skill at finding and cropping plants, skill at hunting,
  // wariness from close escapes, and a remembered drinking place (0 = none).
  forage: [Uint8Array, 1],
  hunt: [Uint8Array, 1],
  wary: [Uint8Array, 1],
  memX: [Uint16Array, 1],
  memY: [Uint16Array, 1],
  /** Species of the father of the litter she carries (cross-breeding). */
  sireSp: [Uint32Array, 1],
  // ---- The mind (schema 7): see mind.ts ----
  /** Personality, set by genes, chance and childhood, and shifted by what happens to it. */
  bold: [Uint8Array, 1],
  curious: [Uint8Array, 1],
  temper: [Uint8Array, 1],
  warmth: [Uint8Array, 1],
  /** Standing among those it has met: 128 is untested. */
  rank: [Uint8Array, 1],
  /** The ground it treats as its own (0 = none). */
  homeX: [Uint16Array, 1],
  homeY: [Uint16Array, 1],
  /** Places it learned to fear, and how much; places where it did well, and how well. */
  dangerX: [Uint16Array, PLACES],
  dangerY: [Uint16Array, PLACES],
  dangerV: [Uint8Array, PLACES],
  goodX: [Uint16Array, PLACES],
  goodY: [Uint16Array, PLACES],
  goodV: [Uint8Array, PLACES],
  /** Individuals it knows, by identity, and what they are to it: above 128 a friend, below it a rival. */
  bondId: [Uint32Array, BONDS],
  bondV: [Uint8Array, BONDS],
  /** Whom it is following of its own accord (0 = nobody). */
  leaderId: [Uint32Array, 1],
  leaderSlot: [Int32Array, 1],
  /** Techniques: how sure it is of each (0 = unknown), and how good its own way of doing it is. */
  know: [Uint8Array, TECHS],
  way: [Uint8Array, TECHS],
  /** Technique just used with success, plus one, for others to see (0 = none). */
  doing: [Uint8Array, 1],
  hoard: [Uint8Array, 1],
  hoardX: [Uint16Array, 1],
  hoardY: [Uint16Array, 1],
  /** Hours of sickness left, and the strain it is sick with or has survived. */
  ill: [Uint8Array, 1],
  strain: [Uint8Array, 1],
  young: [Uint16Array, 1],
  /** The region it was last counted in, plus one (see observatory.ts). */
  region: [Uint16Array, 1],
  // ---- Schema 8 ----
  /** Inherited leanings that decide how it weighs one need against another (see mind.ts); 128 is neutral. And those of the father of the young she carries. */
  instinct: [Uint8Array, INSTINCTS],
  sireInstinct: [Uint8Array, INSTINCTS],
  /** The customs it keeps (see customs.ts), by number; 0 is none. */
  custom: [Uint16Array, CUSTOMS],
  genome: [Uint8Array, GENES],
  mate: [Uint8Array, GENES],
} as const;
/** Each animal's own record of its life (see annals.ts): the latest LOG events. Kept apart so viewers can load it only when asked for. */
const LOG_FIELDS = {
  logT: [Uint32Array, LOG],
  logK: [Uint8Array, LOG],
  logA: [Uint32Array, LOG],
} as const;
type FieldName = keyof typeof FIELDS;
export const LIFE_LOG_FIELDS = Object.keys(LOG_FIELDS) as (keyof typeof LOG_FIELDS)[];
/** Fields a checkpoint from before minds existed does not have. */
const MIND_FROM = 'bold';
/** …and those one from before instincts could evolve does not have. */
const WILD: readonly string[] = ['instinct', 'sireInstinct', 'custom'];
export const LIFE_FIELDS = Object.keys(FIELDS) as FieldName[];

/**
 * Inherited leanings. The first 24 bend how strongly each of eight needs (in the order of `Goal`) pulls: three for
 * each, namely always, the more so when hungry, and the more so in the dark. The last four bend rules of life.
 */
export const enum Instinct {
  /** How much of a meat-eater's body it takes before it turns to killing. */
  Kill = 24,
  /** How far off it takes fright. */
  Flee = 25,
  /** How well fed she must be to breed: high waits for plenty. */
  Wait = 26,
  /** How much she puts into each young. */
  Give = 27,
}
/** -1 .. 1. */
export const lean = (v: number): number => (v - 128) / 128;
/** Share of meat's worth a body must be able to use before an animal of neutral instincts hunts. Below it, it takes carrion when it finds some, but kills nothing. */
const HUNTS = 0.42;

type AnyArray = Uint8Array | Uint16Array | Uint32Array | Int32Array | Float32Array;

export class Life {
  cap: number;
  /** One past the highest slot ever used; slots below it may be empty (id 0). */
  count = 0;
  alive = 0;
  free: number[] = [];
  /** Loaded from a checkpoint made before animals had minds: they are given their personalities at the next tick. */
  mindless = false;
  /** Loaded from a checkpoint made before instincts were inherited: likewise. */
  tame = false;

  id!: Uint32Array;
  species!: Uint32Array;
  x!: Float32Array;
  y!: Float32Array;
  tx!: Float32Array;
  ty!: Float32Array;
  energy!: Float32Array;
  water!: Float32Array;
  health!: Float32Array;
  age!: Uint32Array;
  sex!: Uint8Array;
  act!: Uint8Array;
  target!: Int32Array;
  targetId!: Uint32Array;
  motherSlot!: Int32Array;
  motherId!: Uint32Array;
  fatherId!: Uint32Array;
  /** Father of the litter a female is carrying. */
  sireId!: Uint32Array;
  gen!: Uint16Array;
  gest!: Uint16Array;
  /** Ticks until it can breed again. */
  cool!: Uint16Array;
  /** Ticks until it will hunt again (recovering from a chase, or digesting a kill). */
  rest!: Uint16Array;
  /** Search image: the kind of prey it last caught, which it now looks for first (0 = none yet). */
  prefer!: Uint16Array;
  timer!: Uint16Array;
  parasites!: Uint8Array;
  seeds!: Uint8Array;
  forage!: Uint8Array;
  hunt!: Uint8Array;
  wary!: Uint8Array;
  memX!: Uint16Array;
  memY!: Uint16Array;
  sireSp!: Uint32Array;
  bold!: Uint8Array;
  curious!: Uint8Array;
  temper!: Uint8Array;
  warmth!: Uint8Array;
  rank!: Uint8Array;
  homeX!: Uint16Array;
  homeY!: Uint16Array;
  dangerX!: Uint16Array;
  dangerY!: Uint16Array;
  dangerV!: Uint8Array;
  goodX!: Uint16Array;
  goodY!: Uint16Array;
  goodV!: Uint8Array;
  bondId!: Uint32Array;
  bondV!: Uint8Array;
  leaderId!: Uint32Array;
  leaderSlot!: Int32Array;
  know!: Uint8Array;
  way!: Uint8Array;
  doing!: Uint8Array;
  hoard!: Uint8Array;
  hoardX!: Uint16Array;
  hoardY!: Uint16Array;
  ill!: Uint8Array;
  strain!: Uint8Array;
  young!: Uint16Array;
  region!: Uint16Array;
  instinct!: Uint8Array;
  sireInstinct!: Uint8Array;
  custom!: Uint16Array;
  logT!: Uint32Array;
  logK!: Uint8Array;
  logA!: Uint32Array;
  genome!: Uint8Array;
  mate!: Uint8Array;

  // Derived from the genome; never stored.
  mass!: Float32Array;
  speed!: Float32Array;
  sense!: Float32Array;
  plantEff!: Float32Array;
  meatEff!: Float32Array;
  emax!: Float32Array;
  basal!: Float32Array;
  /** Swim gene as 0..1, and the deepest water it can enter (height units; -1 = none). */
  swim!: Float32Array;
  depth!: Float32Array;
  /** How far the wings help a body this heavy: 0..1 for leaping and gliding, and lift, which is true flight from CAN_FLY up. */
  glide!: Float32Array;
  lift!: Float32Array;
  /** Share of the canopy it can get at, 0..1. */
  reach!: Float32Array;
  lifespan!: Uint32Array;
  maturity!: Uint32Array;
  /** Whether it kills to eat: its body must be able to live on flesh, and how able is enough depends on its instincts. */
  hunts!: Uint8Array;
  next!: Int32Array; // spatial-hash chain

  constructor(cap = 4096) {
    this.cap = cap;
    this.allocate(cap);
  }

  private allocate(cap: number): void {
    const self = this as unknown as Record<string, AnyArray>;
    const all = { ...FIELDS, ...LOG_FIELDS } as unknown as Record<string, readonly [typeof Uint8Array, number]>;
    for (const name of [...LIFE_FIELDS, ...LIFE_LOG_FIELDS]) {
      const [Ctor, per] = all[name];
      const arr = new Ctor(cap * per);
      if (self[name]) arr.set(self[name].subarray(0, Math.min(self[name].length, arr.length)) as never);
      self[name] = arr;
    }
    for (const name of ['mass', 'speed', 'sense', 'plantEff', 'meatEff', 'emax', 'basal', 'swim', 'depth', 'glide', 'lift', 'reach'] as const) {
      const arr = new Float32Array(cap);
      if (self[name]) arr.set(self[name] as Float32Array);
      self[name] = arr;
    }
    for (const name of ['lifespan', 'maturity'] as const) {
      const arr = new Uint32Array(cap);
      if (self[name]) arr.set(self[name] as Uint32Array);
      self[name] = arr;
    }
    const hunts = new Uint8Array(cap);
    if (this.hunts) hunts.set(this.hunts);
    this.hunts = hunts;
    // The hash chain must survive growth: the population can outgrow its arrays in the middle of a tick.
    const next = new Int32Array(cap);
    if (this.next) next.set(this.next);
    this.next = next;
    this.cap = cap;
  }

  /** Reserve a slot for a new organism. There is no most: food, water and room set the numbers. */
  alloc(): number {
    let s: number;
    if (this.free.length) s = this.free.pop()!;
    else {
      if (this.count >= this.cap) this.allocate(this.cap * 2);
      s = this.count++;
    }
    this.alive++;
    return s;
  }

  release(s: number): void {
    this.id[s] = 0;
    this.alive--;
    this.free.push(s);
  }

  /** Recompute everything a genome implies for one organism. */
  derive(s: number): void {
    const g = this.genome;
    const o = s * GENES;
    const u = (k: number) => g[o + k] / 255;
    const size = u(Gene.Size);
    const m = 0.25 + 2.75 * size * size;
    const diet = u(Gene.Diet);
    const armor = u(Gene.Armor);
    const swim = u(Gene.Swim);
    const wing = u(Gene.Wing);
    const neck = u(Gene.Neck);
    const horn = u(Gene.Horn);
    const venom = u(Gene.Venom);
    const glow = u(Gene.Glow);
    const sail = u(Gene.Sail);
    this.mass[s] = m;
    // Fins, wings and stilts all get in the way of running. The first steps cost next to nothing; a finished limb costs a lot.
    this.speed[s] = (0.3 + 0.8 * u(Gene.Speed)) * (0.8 + 0.25 * Math.sqrt(m)) * (1 - 0.18 * armor) * (1 - 0.4 * swim * swim) * (1 - 0.3 * wing * wing) * (1 - 0.1 * neck) * (1 - 0.07 * sail) * (1 - 0.05 * horn);
    this.swim[s] = swim;
    this.depth[s] = swimDepth(swim);
    this.glide[s] = wing * lightness(m) * (1 - 0.6 * armor);
    this.lift[s] = wingLift(m, armor, swim, wing, neck);
    // Big bodies stand tall, long necks reach further, and climbers and flyers feed among the branches.
    this.reach[s] = Math.min(1, massReach(m) + 1.1 * neck + 0.9 * this.glide[s]);
    this.sense[s] = (3 + 9 * u(Gene.Sense)) * (1 + 0.25 * glow); // its own light to see by
    // Bigger guts get more out of coarse plants.
    this.plantEff[s] = Math.max(0, 1 - 1.15 * Math.pow(diet, 1.15)) * Math.min(1, 0.82 + 0.1 * m) * (1 - 0.3 * wing); // …and a flyer cannot carry one
    this.meatEff[s] = Math.max(0, Math.min(1, 1.25 * Math.pow(diet, 0.8) - 0.1)) * 0.9; // a little flesh is easy to digest; living on it takes a specialist
    this.hunts[s] = this.meatEff[s] > HUNTS - 0.32 * lean(this.instinct[s * INSTINCTS + Instinct.Kill]) ? 1 : 0;
    this.emax[s] = 100 * m;
    // Kleiber-style scaling, plus the running costs of speed, senses, water economy, brains, armour and limbs.
    this.basal[s] = 0.045 * Math.pow(m, 0.75) * (1 + 0.3 * u(Gene.Speed) + 0.2 * u(Gene.Sense) + 0.15 * u(Gene.Thrift) + 0.1 * u(Gene.Learning) + 0.14 * armor + 0.1 * swim + 0.22 * wing + 0.2 * neck + 0.09 * horn + 0.1 * venom + 0.05 * glow + 0.05 * sail);
    const days = (40 + 360 * u(Gene.Lifespan)) * (0.6 + 0.5 * m);
    this.lifespan[s] = Math.round(days * TICKS_PER_DAY_LIFE);
    // However short its life, a body takes time to grow.
    this.maturity[s] = Math.round(Math.max(days * 0.15, 11 * Math.sqrt(Math.sqrt(m))) * TICKS_PER_DAY_LIFE);
  }

  /**
   * Put the living in the given order (slot numbers, each living one once) and drop the empty slots. Everything
   * that points at a slot is pointed at the new one. Returns where each old slot went, -1 for the empty.
   */
  arrange(order: Int32Array): Int32Array {
    const to = new Int32Array(this.count).fill(-1);
    order.forEach((s, k) => (to[s] = k));
    const self = this as unknown as Record<string, AnyArray>;
    const all = { ...FIELDS, ...LOG_FIELDS } as unknown as Record<string, readonly [unknown, number]>;
    for (const name of [...LIFE_FIELDS, ...LIFE_LOG_FIELDS]) {
      const [, per] = all[name];
      const from = self[name];
      const arr = new (from.constructor as typeof Uint8Array)(from.length) as unknown as AnyArray;
      for (let k = 0; k < order.length; k++) for (let q = 0; q < per; q++) arr[k * per + q] = from[order[k] * per + q];
      self[name] = arr;
    }
    for (const refs of [this.target, this.motherSlot, this.leaderSlot]) for (let k = 0; k < order.length; k++) refs[k] = refs[k] >= 0 && refs[k] < to.length ? to[refs[k]] : -1;
    this.count = order.length;
    this.rebuild();
    return to;
  }

  /** Rebuild the free list and derived traits after loading a checkpoint. */
  rebuild(): void {
    this.free = [];
    this.alive = 0;
    for (let s = this.count - 1; s >= 0; s--) {
      if (this.id[s] === 0) this.free.push(s);
      else {
        this.alive++;
        this.derive(s);
      }
    }
  }

  /** Bytes of one persisted field for the used slots. */
  /** One field of every slot, as stored. `tidy` blanks what nobody will read again: empty slots, and the fathers' genes of litters already born. */
  fieldBytes(name: FieldName | (typeof LIFE_LOG_FIELDS)[number], tidy = false): Uint8Array {
    const [, per] = ({ ...FIELDS, ...LOG_FIELDS } as Record<string, readonly [unknown, number]>)[name];
    let arr = (this as unknown as Record<string, AnyArray>)[name].subarray(0, this.count * per);
    if (tidy) {
      arr = arr.slice();
      const sire = name === 'mate' || name === 'sireInstinct';
      for (let s = 0; s < this.count; s++) if (this.id[s] === 0 || (sire && this.gest[s] === 0)) arr.fill(0, s * per, (s + 1) * per);
    }
    return new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  }

  static fromSections(count: number, get: (name: string) => Uint8Array | undefined): Life {
    const life = new Life(Math.max(4096, 1 << Math.ceil(Math.log2(Math.max(1, count + 1)))));
    life.count = count;
    const self = life as unknown as Record<string, AnyArray>;
    const minds = get(`life.${MIND_FROM}`) !== undefined;
    life.mindless = !minds;
    life.tame = get('life.instinct') === undefined;
    if (life.tame) {
      life.instinct.fill(128);
      life.sireInstinct.fill(128);
    }
    const known = Object.keys(FIELDS);
    const mind = new Set(known.slice(known.indexOf(MIND_FROM), known.indexOf('genome')));
    for (const name of LIFE_LOG_FIELDS) {
      const bytes = get(`life.${name}`);
      if (bytes) new Uint8Array(self[name].buffer).set(bytes);
    }
    for (const name of LIFE_FIELDS) {
      if ((!minds && mind.has(name)) || (life.tame && WILD.includes(name))) continue;
      const [Ctor, per] = FIELDS[name];
      const bytes = get(`life.${name}`);
      const want = count * per * Ctor.BYTES_PER_ELEMENT;
      // Genomes were shorter up to schema 5: the newer genes start at zero.
      if ((name === 'genome' || name === 'mate') && bytes?.byteLength === count * GENES_V5) {
        for (let s = 0; s < count; s++) (self[name] as Uint8Array).set(bytes.subarray(s * GENES_V5, (s + 1) * GENES_V5), s * GENES);
        continue;
      }
      // Kinds had two-byte numbers up to schema 4.
      if ((name === 'species' || name === 'sireSp') && bytes?.byteLength === want / 2) {
        self[name].set(new Uint16Array(bytes.slice().buffer));
        continue;
      }
      if (!bytes || bytes.byteLength !== want) throw new Error(`Snapshot section "life.${name}" is missing or the wrong size`);
      const copy = bytes.slice();
      self[name].set(new Ctor(copy.buffer, 0, count * per) as never);
    }
    life.rebuild();
    return life;
  }
}

/** Lift at which an animal truly flies. */
export const CAN_FLY = 0.3;

/** How little its weight holds a body back in the air: 1 up to about half the usual mass, 0 for the heavy. */
function lightness(mass: number): number {
  return mass <= 0.75 ? 1 : mass >= 1.6 ? 0 : (1.6 - mass) / 0.85;
}

function wingLift(mass: number, armor: number, swim: number, wing: number, neck: number): number {
  const spread = wing <= 0.33 ? 0 : wing >= 0.68 ? 1 : (wing - 0.33) / 0.35;
  return spread * lightness(mass) * (1 - 0.8 * armor) * (1 - 0.6 * neck) * (1 - 0.4 * swim);
}

/** Canopy reach that comes with body size alone. */
export function massReach(mass: number): number {
  return mass <= 0.5 ? 0 : mass >= 1.5 ? 1 : mass - 0.5;
}

/** Deepest water a swimmer can enter: first only the shore, then all the shallows, and the open sea for the best. */
function swimDepth(swim: number): number {
  if (swim < 0.04) return -1;
  const shallow = swim >= 0.42 ? SHALLOW_DEPTH : (SHALLOW_DEPTH * (swim - 0.04)) / 0.38;
  return swim <= 0.55 ? shallow : shallow + (swim - 0.55) * 2.5;
}

export type BodyPlan = 'walker' | 'swimmer' | 'flyer' | 'long-necked';
export const BODY_PLANS: readonly BodyPlan[] = ['walker', 'swimmer', 'flyer', 'long-necked'];
/** Gene values from which a body counts as a swimmer or as long-necked. */
const SWIMMER_AT = 0.42;
const NECK_AT = 0.42;

/** What a genome's limbs add up to: the way of life its body is built for. */
export function bodyPlan(genome: ArrayLike<number>): BodyPlan {
  const u = (g: number) => (genome[g] ?? 0) / 255;
  const size = u(Gene.Size);
  if (wingLift(0.25 + 2.75 * size * size, u(Gene.Armor), u(Gene.Swim), u(Gene.Wing), u(Gene.Neck)) >= CAN_FLY) return 'flyer';
  const swim = u(Gene.Swim);
  const neck = u(Gene.Neck);
  if (swim >= SWIMMER_AT && swim >= neck) return 'swimmer';
  return neck >= NECK_AT ? 'long-necked' : 'walker';
}

export interface SpeciesInfo {
  id: number;
  name: string;
  /** Typical genome when the species was first recorded. */
  founder: number[];
  originTick: number;
  parent: number | null;
  extinctTick: number | null;
  peak: number;
  /** Population at the last boom/decline notice, and when it was issued. */
  markPop: number;
  markTick: number;
  /** For a hybrid kind: the two species it was crossed from. */
  hybridOf?: [number, number];
  /** The body plan its kind (or the line it came from) last evolved into; absent while still a plain walker. */
  plan?: BodyPlan;
  /** Novelty genes it is known for (see NOVELTIES), inherited from its parent or first noted in it. */
  marks?: number[];
  /** 'sea' for castaways that came from beyond the map; such a kind has no parent here. */
  origin?: 'sea';
}

/** A short plain-language description of what a genome makes. */
export function describeGenome(genome: ArrayLike<number>): string {
  const size = genome[Gene.Size] / 255;
  const m = 0.25 + 2.75 * size * size;
  const diet = genome[Gene.Diet] / 255;
  const sizeWord = m < 0.45 ? 'tiny' : m < 0.85 ? 'small' : m < 1.5 ? 'medium-sized' : m < 2.3 ? 'large' : 'huge';
  const dietWord = diet < 0.25 ? 'plant-eater' : diet < 0.42 ? 'plant-leaning omnivore' : diet < 0.6 ? 'omnivore' : diet < 0.78 ? 'meat-leaning omnivore' : 'predator';
  const armor = (genome[Gene.Armor] ?? 0) / 255;
  const plan = bodyPlan(genome);
  const planWord = plan === 'swimmer' ? 'swimming ' : plan === 'flyer' ? 'winged ' : plan === 'long-necked' ? 'long-necked ' : '';
  return `${NOVELTIES.filter((n) => (genome[n.gene] ?? 0) >= NOVELTY_AT).map((n) => `${n.word} `).join('')}${armor > 0.45 ? 'armoured ' : ''}${sizeWord} ${planWord}${dietWord}`;
}

const ONSETS = ['v', 't', 'k', 'm', 'n', 'r', 'l', 's', 'd', 'b', 'g', 'h', 'z', 'th', 'sh', 'kr', 'br', 'dr', 'gl', 'st'];
const VOWELS = ['a', 'e', 'i', 'o', 'u', 'ae', 'ia', 'ou', 'ei'];
const CODAS = ['', '', '', 'n', 'r', 'l', 's', 'k', 'th', 'x', 'm'];

/** A pronounceable invented name from a random source. */
export function inventName(next: () => number): string {
  const syl = 2 + (next() < 0.35 ? 1 : 0);
  let out = '';
  for (let i = 0; i < syl; i++) {
    out += ONSETS[Math.floor(next() * ONSETS.length)] + VOWELS[Math.floor(next() * VOWELS.length)];
    if (i === syl - 1) out += CODAS[Math.floor(next() * CODAS.length)];
  }
  return out[0].toUpperCase() + out.slice(1);
}
