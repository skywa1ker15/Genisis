/** What a creature's genes say about its colour and size, in numbers alone: shared by the full bodies and by the crowd of specks far off. */
import { Color } from 'three';
import type { RecordedLooks, Recording } from '@genesis/engine';
import { glowHue, novelty, warningColour } from './portrait.ts';

/** Order of the genes in a recorded look (LOOK_GENES in the engine). */
export const enum Look {
  Size,
  Hue,
  Pattern,
  Build,
  Diet,
  Grown,
  Armor,
  Tail,
  Crest,
  Swim,
  Wing,
  Neck,
  Horn,
  Venom,
  Glow,
  Sail,
}
export const LOOKS = 16;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const ramp = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Height of a body in the scene, before the map's own unit. */
export function bodyScale(size: number, grown: number): number {
  const u = size / 255;
  return (0.45 + 1.2 * Math.sqrt(0.25 + 2.75 * u * u)) * (0.45 + 0.55 * (grown / 255));
}
/** The largest `bodyScale` there can be. */
export const MOST_SCALE = bodyScale(255, 255);

/** Each animal's own small difference from its kind, 0..1. */
export const ownSeed = (slot: number, species: number) => ((slot * 2654435761 + species * 40503) >>> 0) / 4294967296;

/** Coat and markings from the hue and pattern genes, with a little of its own; markings darker on pale coats, paler on dark ones. */
export function coat(hueGene: number, patternGene: number, seed: number, a: Color, b: Color): void {
  const p = patternGene / 255;
  const own = seed * 2 - 1;
  const hue = hueGene / 255 + own * 0.012;
  const light = 0.26 + 0.38 * p;
  // Greens and blues are held back a little: no fur is that vivid.
  const cool = ramp(0.17, 0.3, hue) * (1 - ramp(0.8, 0.92, hue));
  a.setHSL((hue + 1) % 1, clamp01(0.3 + 0.35 * (1 - p) + own * 0.05) * (0.95 - 0.2 * cool), light * 0.82 + own * 0.025);
  if (light > 0.36) b.copy(a).multiplyScalar(0.2).offsetHSL(0.02, 0.06, 0);
  else b.setHSL((hue + 1.04) % 1, 0.3, 0.66);
}

/** Five bytes a speck: colour (square roots, so that dark coats keep their shade), size as a share of the largest, and its own light. */
export interface Tints {
  colour: Uint8Array<ArrayBuffer>;
  glow: Uint8Array<ArrayBuffer>;
}
/** A recording with the colours of its newcomers, frame by frame, if they have been worked out. */
export type Playing = Recording & { tints?: Tints[] };
export function tintsOf(looks: RecordedLooks): Tints {
  const colour = new Uint8Array(looks.n * 4);
  const glow = new Uint8Array(looks.n);
  const a = new Color();
  const b = new Color();
  const c = new Color();
  for (let i = 0; i < looks.n; i++) {
    const g = i * LOOKS;
    const gene = looks.genes[g + Look.Pattern] / 255;
    coat(looks.genes[g + Look.Hue], looks.genes[g + Look.Pattern], ownSeed(looks.slot[i], looks.species[i]), a, b);
    // The colour the markings average to, and the shade of legs and belly.
    const marked = ramp(0.24, 0.32, gene) * (1 - ramp(0.42, 0.5, gene)) * 0.55 + ramp(0.42, 0.5, gene) * (1 - ramp(0.66, 0.72, gene)) * 0.24 + ramp(0.66, 0.74, gene) * 0.34;
    a.lerp(b, marked);
    const venom = novelty(looks.genes[g + Look.Venom]);
    if (venom > 0) a.lerp(c.setHSL(...warningColour(looks.genes[g + Look.Hue] / 255)).multiplyScalar(0.55), ramp(0, 0.6, venom));
    const light = novelty(looks.genes[g + Look.Glow]);
    if (light > 0) a.lerp(c.setHSL(glowHue(looks.genes[g + Look.Hue] / 255), 1, 0.55), 0.45 * light);
    colour[i * 4] = Math.sqrt(clamp01(a.r)) * 255 + 0.5;
    colour[i * 4 + 1] = Math.sqrt(clamp01(a.g)) * 255 + 0.5;
    colour[i * 4 + 2] = Math.sqrt(clamp01(a.b)) * 255 + 0.5;
    colour[i * 4 + 3] = Math.ceil((bodyScale(looks.genes[g + Look.Size], looks.genes[g + Look.Grown]) / MOST_SCALE) * 255);
    glow[i] = light * 255;
  }
  return { colour, glow };
}
