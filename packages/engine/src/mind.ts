/**
 * Minds. No animal is told what to do: each weighs its needs against its own temper, what it remembers,
 * whom it knows and what it has learned, and the strongest pull wins for now. Two animals with the same
 * genes part ways as soon as their lives do, because every escape, fight, journey and friendship leaves a mark.
 *
 * Nothing is known at birth. A technique exists on the island only in the heads that hold it: somebody works
 * it out, others copy it (never quite exactly, so ways of doing it drift and improve), and when the last who
 * knew it dies, it is gone.
 */
import type { World } from './world.ts';
import { Act, BONDS, CUSTOMS, GENES, Gene, INSTINCTS, Instinct, PLACES, TECHS, geneticDistance, lean, type Life } from './organisms.ts';
import { imitate } from './customs.ts';
import { LifeNote, note } from './annals.ts';
import type { Craft } from './observatory.ts';

export const enum Tech {
  Roots = 0,
  Shore = 1,
  Bark = 2,
  Cache = 3,
  Ambush = 4,
  Pack = 5,
  Mob = 6,
  Refuge = 7,
}
const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

// ------------------------------------------------------------ personality ---

/** Give a new animal its character: a leaning from its genes, and a great deal of chance. */
export function newMind(world: World, s: number): void {
  const L = world.life;
  const { rng } = world;
  const g = L.genome;
  const o = s * GENES;
  const luck = () => (rng.next() + rng.next() - 1) * 90;
  L.bold[s] = clampByte(90 + 0.5 * (128 - g[o + Gene.Caution]) + 0.3 * g[o + Gene.Aggression] + luck());
  L.curious[s] = clampByte(60 + 0.45 * g[o + Gene.Learning] + luck());
  L.temper[s] = clampByte(25 + 0.65 * g[o + Gene.Aggression] + luck());
  L.warmth[s] = clampByte(20 + 0.6 * g[o + Gene.Social] + 0.15 * g[o + Gene.Care] + luck());
  L.rank[s] = 128;
  L.homeX[s] = L.homeY[s] = 0;
  const p = s * PLACES;
  for (const a of [L.dangerX, L.dangerY, L.dangerV, L.goodX, L.goodY, L.goodV]) a.fill(0, p, p + PLACES);
  L.bondId.fill(0, s * BONDS, s * BONDS + BONDS);
  L.bondV.fill(128, s * BONDS, s * BONDS + BONDS);
  L.leaderId[s] = 0;
  L.leaderSlot[s] = -1;
  L.know.fill(0, s * TECHS, s * TECHS + TECHS);
  L.way.fill(0, s * TECHS, s * TECHS + TECHS);
  L.doing[s] = L.hoard[s] = L.hoardX[s] = L.hoardY[s] = L.ill[s] = L.strain[s] = L.young[s] = L.region[s] = 0;
  L.custom.fill(0, s * CUSTOMS, s * CUSTOMS + CUSTOMS);
}

// -------------------------------------------------------------- instincts ---
const within = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
/** Leanings for a kind that has none on record: a little off neutral, or far off it, whichever way chance has it. */
export const drawInstincts = (world: World, spread: number): number[] => Array.from({ length: INSTINCTS }, () => within(128 + (world.rng.next() + world.rng.next() - 1) * spread));
/** Give an animal those of its kind, not quite exactly. */
export function giveInstincts(world: World, s: number, kind: number[]): void {
  const { life: L, rng } = world;
  for (let k = 0; k < INSTINCTS; k++) L.instinct[s * INSTINCTS + k] = within(kind[k] + (rng.next() + rng.next() - 1) * 18);
}
/**
 * What the young are born wanting: each leaning from one parent or the other, now and then copied wrong. Nobody
 * decides what a good leaning is. An animal that cares too little for water dies of it and leaves none behind.
 */
export function inheritInstincts(world: World, s: number, mother: number, odds: number): void {
  const { life: L, rng } = world;
  const o = s * INSTINCTS;
  const m = mother * INSTINCTS;
  const rate = 0.02 + 0.12 * (L.genome[s * GENES + Gene.Mutability] / 255);
  for (let k = 0; k < INSTINCTS; k++) {
    let v = rng.next() < 0.5 ? L.instinct[m + k] : L.sireInstinct[m + k];
    if (rng.next() < rate) v = within(v + (rng.next() < 0.06 ? (rng.next() - 0.5) * 240 : (rng.next() + rng.next() + rng.next() - 1.5) * 26));
    L.instinct[o + k] = v;
  }
  // Now and then one is born with a mind quite unlike its parents'.
  if (rng.next() < odds / 400) for (let n = 1 + rng.int(4); n > 0; n--) L.instinct[o + rng.int(INSTINCTS)] = rng.int(256);
}
/** How fed she must be, as a share of full, before she breeds. */
export const breedsAt = (L: Life, s: number): number => 0.72 + 0.24 * lean(L.instinct[s * INSTINCTS + Instinct.Wait]);
/** Experience shifts character. */
export function shift(trait: Uint8Array, s: number, by: number): void {
  trait[s] = clampByte(trait[s] + by);
}

// ----------------------------------------------------------------- places ---

/** Strengthen the memory of a place, or lay down a new one over the faintest. */
export function remember(X: Uint16Array, Y: Uint16Array, V: Uint8Array, s: number, x: number, y: number, v: number): void {
  const p = s * PLACES;
  let weakest = p;
  for (let k = p; k < p + PLACES; k++) {
    if (V[k] && (X[k] - x) ** 2 + (Y[k] - y) ** 2 < 400) {
      V[k] = clampByte(V[k] + v * (1 - V[k] / 300));
      X[k] = Math.round((X[k] * 3 + x) / 4);
      Y[k] = Math.round((Y[k] * 3 + y) / 4);
      return;
    }
    if (V[k] < V[weakest]) weakest = k;
  }
  if (V[weakest] > v * 1.5) return;
  X[weakest] = Math.round(x);
  Y[weakest] = Math.round(y);
  V[weakest] = clampByte(v);
}
export const fear = (L: Life, s: number, x: number, y: number, v: number) => remember(L.dangerX, L.dangerY, L.dangerV, s, x, y, v);
export const favour = (L: Life, s: number, x: number, y: number, v: number) => remember(L.goodX, L.goodY, L.goodV, s, x, y, v);

/** How much it dreads a spot (0..255), from what happened to it near there; the bold dread less. */
export function dread(L: Life, s: number, x: number, y: number): number {
  let d = 0;
  for (let k = s * PLACES; k < (s + 1) * PLACES; k++) if (L.dangerV[k] && (L.dangerX[k] - x) ** 2 + (L.dangerY[k] - y) ** 2 < 500) d += L.dangerV[k];
  return d * (1.25 - L.bold[s] / 255);
}

// ------------------------------------------------------------ individuals ---

export function bondOf(L: Life, s: number, id: number): number {
  for (let k = s * BONDS; k < (s + 1) * BONDS; k++) if (L.bondId[k] === id) return L.bondV[k];
  return 128;
}
/** Change what `t` is to `s`. A stranger is only taken note of if something is worth forgetting for it. */
export function bond(world: World, s: number, t: number, by: number): void {
  const L = world.life;
  const id = L.id[t];
  let at = -1;
  let faint = s * BONDS;
  for (let k = s * BONDS; k < (s + 1) * BONDS; k++) {
    if (L.bondId[k] === id) at = k;
    if (Math.abs(L.bondV[k] - 128) < Math.abs(L.bondV[faint] - 128)) faint = k;
  }
  if (at < 0) {
    if (L.bondId[faint] !== 0 && Math.abs(L.bondV[faint] - 128) > Math.abs(by) + 6) return;
    at = faint;
    L.bondId[at] = id;
    L.bondV[at] = 128;
  }
  const was = L.bondV[at];
  const now = clampByte(was + by);
  L.bondV[at] = now;
  if (was < 180 && now >= 180) note(world, s, LifeNote.Befriended, id);
  if (was > 70 && now <= 70) note(world, s, LifeNote.Rival, id);
}

/** The head of the group an animal belongs to (itself, if it follows nobody). */
export function headOf(L: Life, s: number): number {
  let h = s;
  for (let k = 0; k < 6; k++) {
    const t = L.leaderSlot[h];
    if (L.leaderId[h] === 0 || t < 0 || L.id[t] !== L.leaderId[h]) return h;
    h = t;
  }
  return h;
}
function leave(L: Life, s: number): void {
  L.leaderId[s] = 0;
  L.leaderSlot[s] = -1;
}

/** Time spent near one of its own kind: familiarity grows, a leader is accepted or given up. */
export function keepCompany(world: World, s: number, pal: number, d2: number, ef: number): void {
  const L = world.life;
  const { rng } = world;
  const warm = L.warmth[s] / 255;
  if (d2 < 30 && rng.next() < 0.04) imitate(world, s, pal);
  if (d2 < 12 && rng.next() < 0.12) {
    const b = bondOf(L, s, L.id[pal]);
    if (b >= 100) bond(world, s, pal, 1 + Math.round(3 * warm * rng.next() * 2));
  }
  const l = L.leaderSlot[s];
  if (L.leaderId[s] !== 0) {
    const gone = l < 0 || L.id[l] !== L.leaderId[s];
    const far = !gone && (L.x[l] - L.x[s]) ** 2 + (L.y[l] - L.y[s]) ** 2 > 70 * 70;
    // Hungry followers lose faith; so do those who have come to dislike, or outrank, the one in front.
    if (gone || far || rng.next() < 0.002 + (ef < 0.35 ? 0.012 : 0) + (L.rank[s] > L.rank[l] + 40 ? 0.01 : 0) + (bondOf(L, s, L.id[l]) < 100 ? 0.05 : 0)) leave(L, s);
    return;
  }
  if (rng.next() > 0.05 * warm * warm || L.age[s] < L.maturity[s] * 0.4) return;
  const head = headOf(L, pal);
  if (head === s || L.id[head] === 0) return;
  const standing = (t: number) => L.rank[t] + Math.min(60, (L.age[t] / L.lifespan[t]) * 80) + 0.15 * L.bold[t];
  if (standing(head) < standing(s) + 12 || bondOf(L, s, L.id[pal]) < 120) return;
  L.leaderId[s] = L.id[head];
  L.leaderSlot[s] = head;
}

// ------------------------------------------------------------- techniques ---

/** Whether its body and surroundings would ever let it use a technique. */
export function apt(L: Life, s: number, k: Tech): boolean {
  if (k === Tech.Roots || k === Tech.Bark) return L.plantEff[s] > 0.15;
  if (k === Tech.Ambush || k === Tech.Pack) return L.hunts[s] === 1;
  return true;
}
const craftOf = (world: World, k: number): Craft | undefined => world.watch.crafts.find((c) => c.tech === k);

/** It has just worked something out for itself. */
export function discover(world: World, s: number, k: Tech): void {
  const L = world.life;
  const at = s * TECHS + k;
  if (L.know[at] || !apt(L, s, k)) return;
  L.know[at] = 70;
  L.way[at] = 40 + world.rng.int(150);
  note(world, s, LifeNote.Discovered, k);
  shift(L.curious, s, 10);
  const kind = world.species.find((sp) => sp.id === L.species[s])?.name ?? 'animals';
  let c = craftOf(world, k);
  const again = c?.lostTick !== null && c !== undefined;
  if (!c) world.watch.crafts.push((c = { tech: k, firstTick: world.tick, firstId: L.id[s], firstSpecies: L.species[s], found: 0, taught: 0, holders: 1, peak: 1, by: [], way: 0, lostTick: null }));
  else if (!again) {
    c.found++;
    return;
  }
  c.found++;
  c.lostTick = null;
  world.events.push({
    tick: world.tick, type: 'discovery', significance: again ? 4 : 5,
    title: again ? `A forgotten skill is found again: one of the ${kind} works out ${TECHNIQUES[k].name}` : `One of the ${kind} works out something no animal has done before: ${TECHNIQUES[k].name}`,
    detail: { tech: TECHNIQUES[k].key, organism: L.id[s], species: L.species[s], causes: [`It was ${L.energy[s] < L.emax[s] * 0.5 ? 'hungry' : 'in reach of something new'}, and ${L.curious[s] > 170 ? 'far more curious than most' : L.curious[s] > 110 ? 'more curious than most' : 'lucky'}`] },
    refKind: 'species', refId: L.species[s], x: Math.round(L.x[s]), y: Math.round(L.y[s]),
  });
}

/** Watching another that has just done something with success: it may copy it, in its own way. */
export function watchOther(world: World, s: number, t: number): void {
  const L = world.life;
  const k = (L.doing[t] - 1) as Tech;
  if (k < 0 || k >= TECHS) return;
  const { rng } = world;
  const at = s * TECHS + k;
  const theirs = L.way[t * TECHS + k];
  const learn = L.genome[s * GENES + Gene.Learning] / 255;
  const close = L.species[t] === L.species[s] ? (bondOf(L, s, L.id[t]) >= 160 || L.motherId[s] === L.id[t] ? 2 : 1) : 0.15;
  const p = 0.05 * (0.25 + learn) * (0.4 + L.curious[s] / 255) * close;
  if (rng.next() > p) return;
  if (L.know[at] === 0) {
    if (!apt(L, s, k)) return;
    L.know[at] = 50;
    L.way[at] = clampByte(Math.max(10, theirs + (rng.next() + rng.next() - 1) * 45)); // nobody copies perfectly
    note(world, s, LifeNote.Learned, k * 0x1000000 + (L.id[t] & 0xffffff));
    const c = craftOf(world, k);
    if (c) c.taught++;
  } else if (theirs > L.way[at] + 8) L.way[at] = clampByte(L.way[at] + (theirs - L.way[at]) * 0.4);
}

/** Whether it reaches for a technique now: the surer it is, the likelier. */
export const tries = (world: World, s: number, k: Tech): boolean => {
  const v = world.life.know[s * TECHS + k];
  return v > 0 && world.rng.next() < 0.15 + (0.8 * v) / 255;
};
/** How well its own way of doing it works: 1 is ordinary. */
export const skill = (L: Life, s: number, k: Tech): number => 0.45 + (L.way[s * TECHS + k] / 128) * 0.55;
/** It worked, or it did not: confidence follows, and what never works is dropped. */
export function reinforce(world: World, s: number, k: Tech, worked: boolean): void {
  const L = world.life;
  const at = s * TECHS + k;
  if (!L.know[at]) return;
  L.know[at] = clampByte(L.know[at] + (worked ? 14 : -7));
  if (worked) {
    L.doing[s] = k + 1;
    if (world.rng.next() < 0.05) L.way[at] = clampByte(L.way[at] + 1 + world.rng.int(5)); // practice
  } else if (!L.know[at]) L.way[at] = 0;
}

// --------------------------------------------------------------- decisions ---

export const enum Goal {
  Drink,
  Eat,
  Mate,
  Company,
  Lead,
  Ground,
  Explore,
  Comfort,
  Rest,
}
export interface Pulls {
  /** Energy and water, 0..1. */
  ef: number;
  water: number;
  grazer: boolean;
  /** Degrees outside comfort. */
  strain: number;
  mate: boolean;
  pal: boolean;
  /** A stranger or rival of its own kind on its ground. */
  rival: boolean;
  young: boolean;
  dark: boolean;
}

/**
 * Weigh every need by how much this animal, being who it is, cares about it, and take the strongest. The figures here
 * are only where instinct starts from: what each animal has inherited bends every one of them, and that evolves.
 */
export function choose(world: World, s: number, p: Pulls): Goal {
  const L = world.life;
  const { rng } = world;
  const act = L.act[s];
  const bold = L.bold[s] / 255;
  const curious = L.curious[s] / 255;
  const temper = L.temper[s] / 255;
  const warm = L.warmth[s] / 255;
  const thirst = 1 - p.water;
  const hunger = 1 - p.ef;
  let best = Goal.Rest;
  let most = (0.2 + (p.dark ? 0.12 : 0) + (L.health[s] < 60 ? 0.2 : 0) + (L.ill[s] ? 0.25 : 0)) * (0.8 + 0.4 * rng.next());
  const I = L.instinct;
  const io = s * INSTINCTS;
  const dark = p.dark ? 1 : 0;
  const pull = (g: Goal, v: number) => {
    const k = io + g * 3;
    v *= (0.85 + 0.3 * rng.next()) * Math.exp((I[k] - 128 + (I[k + 1] - 128) * hunger + (I[k + 2] - 128) * dark) / 85);
    if (v > most) {
      most = v;
      best = g;
    }
  };
  // Near the end the body cries out, louder by the hour, and only the most twisted of instincts can drown it out.
  pull(Goal.Drink, p.water < 0.22 ? 3 + (0.22 - p.water) * 25 : thirst * thirst * 2.4 + (act === Act.SeekWater ? 0.25 : 0));
  pull(Goal.Eat, p.ef < 0.25 ? 2.4 + (0.25 - p.ef) * 10 : (p.grazer ? 0.22 + hunger * 1.9 : hunger * 1.35) * (p.ef > 0.94 ? 0 : 1) + (act === Act.Graze ? 0.12 : 0));
  if (p.mate) pull(Goal.Mate, 0.75 + 0.2 * temper);
  if (p.strain > 8) pull(Goal.Comfort, (p.strain - 8) * 0.09);
  if (p.rival) pull(Goal.Ground, 0.95 * temper * (0.5 + 0.7 * bold));
  if (L.leaderId[s] !== 0 || p.young) pull(Goal.Lead, 0.3 + 0.35 * warm);
  if (p.pal) pull(Goal.Company, 0.1 + 0.42 * warm);
  if (!p.young) pull(Goal.Explore, 0.34 * curious * (0.45 + 0.75 * bold) * (p.ef > 0.55 ? 1 : 0.4));
  return best;
}

/** Once a day, for everyone: memories fade, sickness of heart and body passes, friends are missed. */
export function mindsDaily(world: World): void {
  const L = world.life;
  const slots = new Map<number, number>();
  for (let s = 0; s < L.count; s++) if (L.id[s]) slots.set(L.id[s], s);
  const odd = Math.round(world.tick / 144) & 1;
  for (let s = 0; s < L.count; s++) {
    if (!L.id[s]) continue;
    for (let k = s * PLACES; k < (s + 1) * PLACES; k++) {
      if (L.dangerV[k]) L.dangerV[k]--;
      if (L.goodV[k] && odd) L.goodV[k]--;
    }
    for (let k = s * BONDS; k < (s + 1) * BONDS; k++) {
      const id = L.bondId[k];
      if (!id) continue;
      if (!slots.has(id)) {
        if (L.bondV[k] >= 180) {
          note(world, s, LifeNote.FriendLost, id);
          shift(L.warmth, s, world.rng.next() < 0.5 ? -8 : 4); // some close up, some reach out
        }
        L.bondId[k] = 0;
        L.bondV[k] = 128;
      } else if (odd) L.bondV[k] += L.bondV[k] > 128 ? -1 : L.bondV[k] < 128 ? 1 : 0;
    }
    // A technique unused is slowly forgotten.
    for (let k = s * TECHS; k < (s + 1) * TECHS; k++) if (L.know[k] > 20 && odd && world.rng.next() < 0.3) L.know[k]--;
    if (L.rank[s] !== 128 && odd) L.rank[s] += L.rank[s] > 128 ? -1 : 1;
    L.doing[s] = 0;
  }
}

// ------------------------------------------------------------- appearance ---

/** How plainly it stands out where it is, 0 (hidden) .. 1 (glaring): its colour against the ground's. */
export function contrast(world: World, s: number, i: number, cold: boolean): number {
  const L = world.life;
  const hue = L.genome[s * GENES + Gene.Hue] / 255;
  const light = 0.35 + 0.5 * (L.genome[s * GENES + Gene.Pattern] / 255);
  const v = world.vegetation[i];
  const [h, l] = cold ? [0.58, 0.85] : v > 100 ? [0.3, 0.42] : v > 35 ? [0.2, 0.55] : [0.1, 0.7];
  const d = Math.abs(hue - h);
  return Math.min(1, 1.5 * Math.min(d, 1 - d) * (cold ? 0.5 : 1) + 1.1 * Math.abs(light - l));
}
/** Whether sickness can pass between two animals: it follows close kinship. */
export const catches = (world: World, s: number, host: number[], reach: number) => geneticDistance(world.life.genome, s * GENES, host, 0) < reach;

/** Ways of making a living that no animal is born with: each is worked out by trying, or learned by watching. */
export const TECHNIQUES = [
  { key: 'roots', name: 'digging for roots', short: 'Root digging' },
  { key: 'shore', name: 'gathering along the shore', short: 'Beachcombing' },
  { key: 'bark', name: 'stripping bark and pulling down branches', short: 'Bark stripping' },
  { key: 'cache', name: 'burying food for later', short: 'Food caching' },
  { key: 'ambush', name: 'lying in wait for prey', short: 'Ambush' },
  { key: 'pack', name: 'hunting together', short: 'Pack hunting' },
  { key: 'mob', name: 'turning on hunters as a group', short: 'Mobbing' },
  { key: 'refuge', name: 'fleeing to known refuges', short: 'Refuges' },
] as const;

const NEEDS = ['drinking', 'eating', 'mating', 'company', 'following a leader', 'holding ground', 'exploring', 'comfort'];
/** What each inherited leaning makes stronger, in order. */
export const INSTINCT_NAMES: readonly string[] = [...NEEDS.flatMap((n) => [`drive for ${n}`, `drive for ${n} when hungry`, `drive for ${n} at night`]), 'readiness to kill', 'fearfulness', 'patience before breeding', 'gifts to each young'];

export interface MindInfo {
  /** 0..100. */
  bold: number;
  curious: number;
  temper: number;
  warmth: number;
  rank: number;
  home: { x: number; y: number } | null;
  dangers: { x: number; y: number; strength: number }[];
  goodPlaces: { x: number; y: number; strength: number }[];
  /** value -100 (sworn rival) .. 100 (closest friend); slot is -1 if it is dead or gone. */
  bonds: { id: number; slot: number; value: number }[];
  leader: { id: number; slot: number } | null;
  followers: number;
  techniques: { tech: number; sureness: number; quality: number }[];
  /** Its inherited leanings, 0..255, in the order of INSTINCT_NAMES. */
  instincts: number[];
  /** The customs it keeps, by number in world.customs.live. */
  customs: number[];
  hoard: number;
  sick: boolean;
  young: number;
}

/** Everything on one animal's mind, for the inspector. */
export function describeMind(world: World, s: number): MindInfo | null {
  const L = world.life;
  if (s < 0 || s >= L.count || L.id[s] === 0) return null;
  const pc = (v: number) => Math.round((v / 255) * 100);
  const places = (X: Uint16Array, Y: Uint16Array, V: Uint8Array) => {
    const out: { x: number; y: number; strength: number }[] = [];
    for (let k = s * PLACES; k < (s + 1) * PLACES; k++) if (V[k]) out.push({ x: X[k], y: Y[k], strength: pc(V[k]) });
    return out.sort((a, b) => b.strength - a.strength);
  };
  const slotOf = (id: number) => { for (let t = 0; t < L.count; t++) if (L.id[t] === id) return t; return -1; };
  const bonds: MindInfo['bonds'] = [];
  for (let k = s * BONDS; k < (s + 1) * BONDS; k++) if (L.bondId[k]) bonds.push({ id: L.bondId[k], slot: slotOf(L.bondId[k]), value: Math.round(((L.bondV[k] - 128) / 127) * 100) });
  const techniques: MindInfo['techniques'] = [];
  for (let k = 0; k < TECHS; k++) if (L.know[s * TECHS + k]) techniques.push({ tech: k, sureness: pc(L.know[s * TECHS + k]), quality: pc(L.way[s * TECHS + k]) });
  let followers = 0;
  for (let t = 0; t < L.count; t++) if (L.id[t] && L.leaderId[t] === L.id[s]) followers++;
  return {
    bold: pc(L.bold[s]), curious: pc(L.curious[s]), temper: pc(L.temper[s]), warmth: pc(L.warmth[s]), rank: pc(L.rank[s]),
    home: L.homeX[s] ? { x: L.homeX[s], y: L.homeY[s] } : null,
    dangers: places(L.dangerX, L.dangerY, L.dangerV), goodPlaces: places(L.goodX, L.goodY, L.goodV), bonds: bonds.sort((a, b) => b.value - a.value),
    leader: L.leaderId[s] ? { id: L.leaderId[s], slot: L.leaderSlot[s] } : null,
    instincts: Array.from(L.instinct.subarray(s * INSTINCTS, (s + 1) * INSTINCTS)),
    customs: Array.from(L.custom.subarray(s * CUSTOMS, (s + 1) * CUSTOMS)).filter((k) => k > 0),
    followers, techniques, hoard: pc(L.hoard[s]), sick: L.ill[s] > 0, young: L.young[s],
  };
}
