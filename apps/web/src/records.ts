/** What the pages share when reading the island's records: files, event icons and how eras follow one another. */
import { Gene } from '@genesis/engine';

export const DATA = `${import.meta.env.BASE_URL}data/`;

/** Read a published file. Year files are gzipped; a server may or may not have unpacked them on the way. */
export async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${DATA}${path}?t=${Math.floor(Date.now() / 60_000)}`);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = zipped ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text() : new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

/** A small glyph per kind of event, so a list can be scanned at a glance. */
export const EVENT_ICONS: Record<string, string> = {
  speciation: '🧬', evolution: '🧬', hybrid: '⨯', extinction: '✝', adaptation: '🐾', eruption: '🌋', volcano_rumble: '〰', new_era: '✦', genesis: '✦', life_begins: '🌱', wildfire: '🔥', storm: '⛈',
  drought_start: '☀', drought_end: '🌧', population_boom: '▲', population_decline: '▼', new_year: '◎', census: '#', season: '◐', recovery: '🌱', land_growth: '⛰', islet: '🏝', land_bridge: '🌉',
  hurricane: '🌀', blizzard: '❄️', heatwave: '🌡️', deluge: '☔', thunder: '⚡', plague: '☣️', blight: '🥀', bloom: '🌸', meteor: '☄️', earthquake: '💥', tsunami: '🌊', climate_shift: '🌍', strangers: '🛶', novelty: '✨', freak: '🐣', swarm: '🦗', redtide: '🩸', radiance: '🌌', frenzy: '😡', exodus: '🐾', legend: '⭐', unrest: '⚠️', fissure: '🌋', new_land: '🏔️', anomaly: '🔮', omen: '🎲', custom: '🎭',
  discovery: '💡', tradition: '📜', lost_craft: '🕯️', collapse: '📉', explosion: '📈', migration: '🧭', invasion: '🚩', local_extinction: '🍂', food_web: '🕸️', habitat: '🏞️', war: '⚔️',
};
/** Rare enough to be worth a mark on a chart of many years. */
export const LANDMARK_EVENTS = ['adaptation', 'islet', 'land_bridge', 'discovery', 'lost_craft', 'war', 'food_web'];
/** On a narrow screen the page navigation scrolls sideways: bring the current page into view. */
export function showCurrentPage(): void {
  const nav = document.querySelector<HTMLElement>('.page-nav');
  const on = nav?.querySelector<HTMLElement>('a.on');
  if (nav && on) nav.scrollLeft = on.offsetLeft - nav.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
}

// ------------------------------------------------------------------- eras ---
/**
 * An era either starts the island again (days count from 1) or carries the same
 * world on (days run straight through). The records say which: an era whose
 * first day comes after the previous era's last day is a continuation.
 */
export interface Span {
  era: number;
  first: number;
  last: number;
}

/** Eras grouped into islands: each group is one unbroken history, oldest first. */
export function islands(spans: Span[]): number[][] {
  const eras = [...new Set(spans.map((s) => s.era))].sort((a, b) => a - b);
  const first = (e: number) => Math.min(...spans.filter((s) => s.era === e).map((s) => s.first));
  const last = (e: number) => Math.max(...spans.filter((s) => s.era === e).map((s) => s.last));
  const out: number[][] = [];
  for (const e of eras) {
    const open = out[out.length - 1];
    if (open && first(e) > last(open[open.length - 1])) open.push(e);
    else out.push([e]);
  }
  return out;
}

export const eraNames = (eras: number[]) => (eras.length > 1 ? `Eras ${eras[0]}–${eras[eras.length - 1]}` : `Era ${eras[0]}`);
export const islandLabel = (eras: number[], today: boolean) => `${eraNames(eras)} · ${today ? 'the island today' : 'an earlier island'}`;

/** How far a position moves when an older, smaller map is laid inside a later one (each new map is centred on the last). */
export const mapShift = (from: number | undefined, to: number | undefined) => (from && to ? (to - from) / 2 : 0);

// ------------------------------------------------------------- body plans ---
/** Genes that did not exist at first: absent or 0 in older records, and worth showing only once they have moved. */
export const PLAN_GENES: { gene: number; plan: string; noun: string; /** Mean (of 255) from which the engine calls a body by this name. */ at: number; also?: string }[] = [
  { gene: Gene.Swim, plan: 'swimmer', noun: 'swimming', at: 107 },
  { gene: Gene.Wing, plan: 'flyer', noun: 'wing', at: 111, also: ' on a light body without heavy armour' },
  { gene: Gene.Neck, plan: 'long-necked', noun: 'neck', at: 107 },
  { gene: Gene.Horn, plan: 'horned', noun: 'horns', at: 90 },
  { gene: Gene.Venom, plan: 'venomous', noun: 'venom', at: 90 },
  { gene: Gene.Glow, plan: 'glowing', noun: 'living light', at: 90 },
  { gene: Gene.Sail, plan: 'sail-backed', noun: 'sails', at: 90 },
];
/** Below this (of 255) a body-plan gene has no visible effect worth a line. */
export const PLAN_VISIBLE = 13;
export const planGenes = (genes: ArrayLike<number>) => PLAN_GENES.map((p) => p.gene).filter((g) => (genes[g] ?? 0) >= PLAN_VISIBLE);
