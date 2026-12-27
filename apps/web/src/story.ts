/**
 * The Chronicle: the island's history told from its own records.
 *
 * Every sentence and figure here is computed from the statistics, census and
 * events the simulation saved after each run. Nothing is invented, and no AI
 * writes the text: the wording comes from fixed templates filled with numbers.
 * All charts share one moment in time: hover or scrub one and the rest follow.
 */
import './style.css';
import './pages.css';
import './story.css';
import { restoreScroll, watchWorld } from './live.ts';
import { GENE_NAMES, Gene, formatWorldDate } from '@genesis/engine';
import { HUES, OTHER, el, timeChart, type ChartSpec, type Kid, type Pin, type Series } from './charts.ts';
import { DATA, EVENT_ICONS as ICONS, LANDMARK_EVENTS, eraNames, islandLabel, planGenes, showCurrentPage } from './records.ts';

// ------------------------------------------------------------------ data ---
interface SpeciesRow {
  id: number;
  name: string;
  kind: string;
  population: number;
  extinct: boolean;
  genes: number[];
  maxGeneration: number;
  parent?: number | null;
  hybridOf?: [number, number] | null;
  originTick?: number;
  forageSkill?: number;
  huntSkill?: number;
  drift?: number;
}
interface StatFile {
  version: number;
  simTick: number;
  realTime: number;
  data: {
    population?: number;
    vegCover: number;
    meanTemp: number;
    drought: boolean;
    landCells: number;
    biomes: Record<string, number>;
    species?: SpeciesRow[];
    census?: { births: Record<string, number>; deaths: Record<string, Record<string, number>>; kills: number; mutations?: number; hybrids?: number };
  };
}
interface EventFile {
  id: number;
  simTick: number;
  realTime: number;
  type: string;
  significance: number;
  title: string;
  detail?: Record<string, unknown>;
}
interface DayFile {
  date: string;
  era?: number;
  image: string | null;
}
/** One saved moment, with the per-world-day rates since the moment before. */
interface Row extends StatFile {
  era: number;
  /** Eras that carried the same world on share one island; a restart begins another. */
  island: number;
  days: number;
  births: number;
  deaths: number;
  causes: Record<string, number>;
  mutations: number;
  hybrids: number;
  pop: number;
  species: SpeciesRow[];
}

const TICKS_PER_DAY = 144;
const CAUSES = ['starvation', 'thirst', 'predation', 'old age', 'exposure', 'fire', 'disease'];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Text with **bold** spans, built without ever parsing data as HTML. */
function rich(text: string, cls = ''): HTMLParagraphElement {
  const p = el('p', cls);
  text.split('**').forEach((part, k) => p.append(k % 2 ? el('b', '', part) : part));
  return p;
}
const int = (n: number) => Math.round(n).toLocaleString();
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const one = (n: number) => (Math.abs(n) >= 100 ? int(n) : n.toFixed(1));
const realDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const worldShort = (tick: number) => formatWorldDate(tick).replace(/ \d\d:\d\d$/, '');
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const sum = (o: Record<string, number> | undefined) => Object.values(o ?? {}).reduce((a, b) => a + b, 0);

function prepare(stats: StatFile[], events: EventFile[], currentEra: number): Row[] {
  const rows: Row[] = [];
  const carriedOn = events.filter((e) => e.type === 'new_era' && e.detail?.continues === true);
  let era = 1;
  let island = 1;
  stats
    .slice()
    .sort((a, b) => a.version - b.version)
    .forEach((s, k, all) => {
      const prev = all[k - 1];
      if (prev && s.simTick < prev.simTick) {
        era++;
        island++;
      } else if (prev && carriedOn.some((e) => e.realTime > prev.realTime && e.realTime <= s.realTime)) era++;
      const sameEra = prev && s.simTick >= prev.simTick;
      const days = sameEra ? Math.max(0.01, (s.simTick - prev.simTick) / TICKS_PER_DAY) : 0;
      const c = s.data.census;
      const causes: Record<string, number> = {};
      let deaths = 0;
      for (const per of Object.values(c?.deaths ?? {})) {
        for (const [cause, n] of Object.entries(per)) {
          causes[cause] = (causes[cause] ?? 0) + n;
          deaths += n;
        }
      }
      const rate = (n: number) => (days > 0 ? n / days : 0);
      for (const k2 of Object.keys(causes)) causes[k2] = rate(causes[k2]);
      const species = s.data.species ?? [];
      rows.push({ ...s, era, island, days, births: rate(sum(c?.births)), deaths: rate(deaths), causes, mutations: rate(c?.mutations ?? 0), hybrids: rate(c?.hybrids ?? 0), pop: species.length ? species.reduce((a, x) => a + x.population, 0) : (s.data.population ?? 0), species });
    });
  // The newest record belongs to the era that exists now; count the earlier ones back from it.
  const shift = rows.length ? currentEra - rows[rows.length - 1].era : 0;
  for (const r of rows) r.era = Math.max(1, r.era + shift);
  return rows;
}

// ---------------------------------------------------------- shared moment ---
let rows: Row[] = [];
let events: EventFile[] = [];
let dayFiles: DayFile[] = [];
let cursor = 0;
const followers: ((i: number) => void)[] = [];

function setCursor(i: number): void {
  cursor = Math.max(0, Math.min(rows.length - 1, i));
  for (const f of followers) f(cursor);
}

// ----------------------------------------------------------------- charts ---
type StorySpec = Omit<ChartSpec, 'x' | 'ticks' | 'head' | 'rowLabel' | 'onHover'>;
/** A time chart over the saved moments, tied to the shared cursor. */
function chart(spec: StorySpec): HTMLElement {
  const day = 86_400_000;
  const ticks: { x: number; label: string }[] = [];
  for (let t = Math.ceil(rows[0].realTime / day) * day; t <= rows[rows.length - 1].realTime; t += day) ticks.push({ x: t, label: realDate(t) });
  const data = rows;
  const c = timeChart({
    ...spec,
    x: data.map((r) => r.realTime),
    ticks,
    head: (i) => [worldShort(data[i].simTick), new Date(data[i].realTime).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })],
    rowLabel: (i) => worldShort(data[i].simTick),
    onHover: (i) => i !== cursor && setCursor(i),
  });
  followers.push(c.mark);
  return c.el;
}

// -------------------------------------------------------------- narrative ---
interface Kind {
  key: number;
  name: string;
  kind: string;
  color: string;
  first: number;
  last: number;
  peak: number;
  peakAt: number;
  extinct: boolean;
  parent: number | null;
  hybridOf: [number, number] | null;
}

function kinds(): Kind[] {
  const map = new Map<number, Kind>();
  rows.forEach((r, i) => {
    for (const s of r.species) {
      if (s.population <= 0 && !map.has(s.id)) continue;
      let k = map.get(s.id);
      if (!k) {
        k = { key: s.id, name: s.name, kind: s.kind, color: OTHER, first: i, last: i, peak: 0, peakAt: i, extinct: false, parent: s.parent ?? null, hybridOf: s.hybridOf ?? null };
        map.set(s.id, k);
      }
      if (s.population > 0) k.last = i;
      if (s.population > k.peak) {
        k.peak = s.population;
        k.peakAt = i;
      }
      k.kind = s.kind;
    }
  });
  const all = [...map.values()].sort((a, b) => a.first - b.first || a.key - b.key);
  const final = rows[rows.length - 1];
  for (const k of all) k.extinct = !(final.species.find((s) => s.id === k.key)?.population ?? 0);
  // Colour follows the kind, in order of appearance; beyond eight, the smallest share one grey.
  const ranked = all.slice().sort((a, b) => b.peak - a.peak).slice(0, HUES.length);
  all.filter((k) => ranked.includes(k)).forEach((k, n) => (k.color = HUES[n]));
  return all;
}
const popOf = (r: Row, id: number) => r.species.find((s) => s.id === id)?.population ?? 0;

function chapter(n: number, title: string, ...body: Kid[]): HTMLElement {
  const s = el('section', 'st-chapter', el('div', 'eyebrow', `Chapter ${n}`), el('h2', '', title), ...body);
  return s;
}

function build(): void {
  const host = $('st-chapters');
  followers.length = 0;
  host.replaceChildren();
  if (rows.length < 2) {
    host.append(el('p', 'page-loading', 'This island has only just begun. Its story appears once it has a few saved moments.'));
    $('st-moment').replaceChildren();
    $('st-bar').hidden = true;
    return;
  }
  const first = rows[0];
  const last = rows[rows.length - 1];
  const all = kinds();
  const alive = all.filter((k) => !k.extinct);
  const gone = all.filter((k) => k.extinct);
  const eras = [...new Set(rows.map((r) => r.era))];
  const pins: Pin[] = events
    .filter((e) => e.realTime >= first.realTime && e.realTime <= last.realTime && ['extinction', 'speciation', 'evolution', 'hybrid', 'eruption', 'new_era', ...LANDMARK_EVENTS].includes(e.type))
    .map((e) => ({ x: e.realTime, icon: ICONS[e.type] ?? '•', title: e.title }));

  // ---- Opening ----
  const peak = rows.reduce((a, r) => (r.pop > a.pop ? r : a), first);
  const worldYears = (last.simTick - first.simTick) / (TICKS_PER_DAY * 100);
  const lead = alive.slice().sort((a, b) => popOf(last, b.key) - popOf(last, a.key))[0];
  const hero = el(
    'section',
    'st-hero',
    el('div', 'eyebrow', `${eraNames(eras)} · ${worldShort(last.simTick)}`),
    el('h1', '', headline(last, peak, alive.length, gone.length)),
    rich(
      `In **${one(worldYears)} world years** (${Math.max(1, Math.round((last.realTime - first.realTime) / 86_400_000))} real days) the island has gone from **${int(first.pop)}** creatures to **${int(last.pop)}**, ` +
        `after a high of **${int(peak.pop)}** in ${worldShort(peak.simTick)}. ` +
        (lead ? `The most numerous kind today is the **${lead.name}** (${lead.kind}), ${pct(popOf(last, lead.key) / Math.max(1, last.pop))} of everything alive. ` : '') +
        (gone.length ? `${gone.length === 1 ? 'One kind has' : `${gone.length} kinds have`} died out${gone.length > 6 ? ', most recently' : ':'} the ${list(gone.slice().sort((a, b) => a.last - b.last).slice(gone.length > 6 ? -3 : 0).map((g) => g.name))}.` : 'No kind has died out yet.'),
      'st-lede',
    ),
    el(
      'div',
      'tiles',
      tile('Creatures', int(last.pop), last.pop - rows[rows.length - 2].pop, int),
      tile('Kinds alive', String(alive.length), null, int),
      tile('Plant cover', pct(last.data.vegCover), last.data.vegCover - first.data.vegCover, (n) => `${(n * 100).toFixed(1)} points`, 'since the start'),
      tile('Generations', int(Math.max(0, ...last.species.map((s) => s.maxGeneration))), null, int),
    ),
    el('p', 'note', 'Written from the simulation’s own records. Move across any chart, or press play below, and every chart and the picture follow the same moment.'),
  );
  host.append(hero);

  // ---- 1. Who lives here ----
  const popSeries: Series[] = all.filter((k) => k.color !== OTHER).map((k) => ({ name: k.name, color: k.color, values: rows.map((r) => popOf(r, k.key)) }));
  const rest = all.filter((k) => k.color === OTHER);
  if (rest.length) popSeries.push({ name: `${rest.length} smaller kinds`, color: OTHER, values: rows.map((r) => rest.reduce((a, k) => a + popOf(r, k.key), 0)) });
  let crash = { drop: 0, i: 1 };
  rows.forEach((r, i) => {
    if (i === 0) return;
    const d = (rows[i - 1].pop - r.pop) / Math.max(1, rows[i - 1].pop);
    if (d > crash.drop) crash = { drop: d, i };
  });
  const risers = alive
    .map((k) => ({ k, from: popOf(rows[k.first], k.key), to: popOf(last, k.key) }))
    .filter((x) => x.from > 0)
    .sort((a, b) => b.to / b.from - a.to / a.from);
  host.append(
    chapter(
      1,
      'Who lives here',
      rich(
        `Each band is one kind of creature; its thickness is how many were alive. ` +
          (crash.drop > 0.08 ? `The steepest fall came before ${worldShort(rows[crash.i].simTick)}, when the island lost **${pct(crash.drop)}** of its creatures between two visits (${int(rows[crash.i - 1].pop)} to ${int(rows[crash.i].pop)}). ` : 'Numbers have held steady between visits so far. ') +
          (risers[0] && risers[0].to > risers[0].from ? `The **${risers[0].k.name}** have grown the most, from ${int(risers[0].from)} to ${int(risers[0].to)}. ` : '') +
          (risers.length > 1 && risers[risers.length - 1].to < risers[risers.length - 1].from ? `The **${risers[risers.length - 1].k.name}** have lost the most ground, from ${int(risers[risers.length - 1].from)} to ${int(risers[risers.length - 1].to)}.` : ''),
      ),
      chart({ kind: 'stack', series: popSeries, fmt: int, pins, focusable: true, height: 280 }),
      el('p', 'note', 'Tap a name to pick that kind out. Marks along the top are extinctions, new kinds and eruptions.'),
    ),
  );

  // ---- 2. Life and death ----
  const causeTotals = CAUSES.map((c) => rows.reduce((a, r) => a + (r.causes[c] ?? 0) * r.days, 0));
  const allDeaths = causeTotals.reduce((a, b) => a + b, 0);
  const allBirths = rows.reduce((a, r) => a + r.births * r.days, 0);
  const rankedCauses = CAUSES.map((c, k) => ({ c, n: causeTotals[k] })).sort((a, b) => b.n - a.n);
  const half = Math.floor(rows.length / 2);
  const share = (c: string, from: number, to: number) => {
    let n = 0;
    let t = 0;
    for (let i = from; i < to; i++) {
      n += (rows[i].causes[c] ?? 0) * rows[i].days;
      t += rows[i].deaths * rows[i].days;
    }
    return t ? n / t : 0;
  };
  const shift = CAUSES.map((c) => ({ c, d: share(c, half, rows.length) - share(c, 1, half) })).sort((a, b) => Math.abs(b.d) - Math.abs(a.d))[0];
  if (allDeaths > 0) {
    host.append(
      chapter(
        2,
        'Life and death',
        rich(
          `**${int(allBirths)}** creatures have been born and **${int(allDeaths)}** have died. ` +
            `The commonest end is **${rankedCauses[0].c}** (${pct(rankedCauses[0].n / allDeaths)} of deaths)` +
            (rankedCauses[1]?.n ? `, then ${rankedCauses[1].c} (${pct(rankedCauses[1].n / allDeaths)})` : '') +
            '. ' +
            (shift && Math.abs(shift.d) > 0.04 && half > 1 ? `Lately **${shift.c}** accounts for ${shift.d > 0 ? 'more' : 'fewer'} deaths than it did early on (${pct(share(shift.c, 1, half))} then, ${pct(share(shift.c, half, rows.length))} now).` : ''),
        ),
        el('h3', '', 'Births and deaths per world day'),
        chart({ kind: 'lines', series: [{ name: 'Births', color: HUES[2], values: rows.map((r) => r.births) }, { name: 'Deaths', color: HUES[7], values: rows.map((r) => r.deaths) }], fmt: one, height: 200 }),
        el('h3', '', 'How they died, per world day'),
        chart({ kind: 'bars', series: CAUSES.map((c, k) => ({ name: c[0].toUpperCase() + c.slice(1), color: HUES[k], values: rows.map((r) => r.causes[c] ?? 0) })).filter((s) => s.values.some((v) => v > 0)), fmt: one, focusable: true, height: 240 }),
      ),
    );
  }

  // ---- 3. The land ----
  const land = Object.keys(last.data.biomes).filter((b) => !['Ocean', 'Lake', 'River', 'Coral reef'].includes(b));
  const landShare = (r: Row, b: string) => (r.data.biomes[b] ?? 0) / Math.max(1, land.reduce((a, x) => a + (r.data.biomes[x] ?? 0), 0));
  const topBiomes = land
    .map((b) => ({ b, n: rows.reduce((a, r) => a + landShare(r, b), 0) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 7)
    .map((x) => x.b);
  const biomeSeries: Series[] = topBiomes.map((b, k) => ({ name: b, color: HUES[k], values: rows.map((r) => landShare(r, b)) }));
  biomeSeries.push({ name: 'Everything else', color: OTHER, values: rows.map((r) => Math.max(0, 1 - topBiomes.reduce((a, b) => a + landShare(r, b), 0))) });
  const moved = land.map((b) => ({ b, d: landShare(last, b) - landShare(first, b) })).sort((a, b) => b.d - a.d);
  const bands: [number, number][] = [];
  rows.forEach((r, i) => {
    if (!r.data.drought) return;
    const open = bands[bands.length - 1];
    if (open && open[1] === i - 1) open[1] = i;
    else bands.push([i, i]);
  });
  const inEra = events.filter((e) => e.realTime >= first.realTime && e.realTime <= last.realTime);
  const fires = inEra.filter((e) => e.type === 'wildfire').length;
  const eruptions = inEra.filter((e) => e.type === 'eruption');
  const temps = rows.map((r) => r.data.meanTemp);
  host.append(
    chapter(
      3,
      'The land',
      landGrowth(first, last, inEra),
      rich(
        `Plants cover **${pct(last.data.vegCover)}** of the land (${pct(first.data.vegCover)} at the start). ` +
          (moved[0] && moved[0].d > 0.005 ? `**${moved[0].b}** has spread the most (${pct(landShare(first, moved[0].b))} to ${pct(landShare(last, moved[0].b))} of the land)` : 'The mix of country has barely changed') +
          (moved[moved.length - 1] && moved[moved.length - 1].d < -0.005 ? `, while **${moved[moved.length - 1].b.toLowerCase()}** has shrunk the most (${pct(landShare(first, moved[moved.length - 1].b))} to ${pct(landShare(last, moved[moved.length - 1].b))}). ` : '. ') +
          `The records show **${fires}** wildfire${fires === 1 ? '' : 's'}, ${bands.length ? `${bands.length} drought${bands.length === 1 ? '' : 's'} caught at a visit` : 'no drought at any visit'}` +
          (eruptions.length ? ` and **${eruptions.length}** eruption${eruptions.length === 1 ? '' : 's'}.` : ' and no eruption yet.') +
          ` Mean land temperature has ranged from ${Math.min(...temps).toFixed(1)} to ${Math.max(...temps).toFixed(1)} °C with the seasons.`,
      ),
      el('h3', '', 'What the land is made of'),
      chart({ kind: 'stack', series: biomeSeries, fmt: pct, focusable: true, height: 260, whole: true, pins: pins.filter((p) => p.icon === ICONS.eruption) }),
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Plant cover'), chart({ kind: 'lines', series: [{ name: 'Plant cover', color: HUES[5], values: rows.map((r) => r.data.vegCover) }], fmt: pct, height: 170, zeroBased: false, bands })),
        el('div', '', el('h3', '', 'Mean land temperature'), chart({ kind: 'lines', series: [{ name: 'Mean temperature', color: HUES[1], values: temps }], fmt: (n) => `${n.toFixed(1)}°`, height: 170, zeroBased: false, bands })),
      ),
      bands.length ? el('p', 'note', 'Shaded spans are droughts.') : null,
    ),
  );

  // ---- 4. Becoming something else ----
  host.append(evolutionChapter(all, alive.length ? alive : all));

  // ---- 5. Family tree ----
  host.append(lineageChapter(all, first, last));

  // ---- 6. Turning points ----
  const turning = inEra
    .filter((e) => e.significance >= 4 || ['eruption', 'extinction', 'speciation', 'evolution', 'hybrid', ...LANDMARK_EVENTS].includes(e.type))
    .sort((a, b) => a.realTime - b.realTime)
    .slice(-14);
  if (turning.length) {
    const cards = el('ol', 'turns');
    for (const e of turning) {
      const b = el('button', 'turn', el('span', 'turn-icon', ICONS[e.type] ?? '•'), el('span', 'turn-body', el('b', '', e.title), el('small', '', `${worldShort(e.simTick)} · ${realDate(e.realTime)}`)));
      b.addEventListener('click', () => {
        let best = 0;
        rows.forEach((r, i) => {
          if (Math.abs(r.realTime - e.realTime) < Math.abs(rows[best].realTime - e.realTime)) best = i;
        });
        setCursor(best);
        document.querySelector('.st-chapter')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      cards.append(el('li', '', b));
    }
    host.append(chapter(6, 'Turning points', rich('The moments the simulation itself marked as most significant. Choose one to take every chart back to it.'), cards));
  }

  momentPanel(all);
  const range = $<HTMLInputElement>('st-range');
  range.max = String(rows.length - 1);
  $('st-bar').hidden = false;
  followers.push((i) => {
    range.value = String(i);
    $('st-bar-world').textContent = worldShort(rows[i].simTick);
    $('st-bar-real').textContent = ` · ${realDate(rows[i].realTime)}`;
  });
  setCursor(rows.length - 1);
  const seen = new IntersectionObserver((hits) => hits.forEach((h) => h.isIntersecting && h.target.classList.add('in')), { threshold: 0.08 });
  host.querySelectorAll('.st-chapter, .st-hero').forEach((s) => seen.observe(s));
}

/** How far the island itself has grown, once it has. */
function landGrowth(first: Row, last: Row, inEra: EventFile[]): HTMLElement | null {
  const from = first.data.landCells;
  const to = last.data.landCells;
  const islets = inEra.filter((e) => e.type === 'islet').map((e) => String(e.detail?.name ?? '')).filter(Boolean);
  const began = inEra.find((e) => e.type === 'new_era' && e.detail?.continues === true);
  if (from === to && !islets.length && !began) return null;
  const born = Number(began?.detail?.land ?? 0) - Number(began?.detail?.previousLand ?? 0);
  return rich(
    (began ? `In ${worldShort(began.simTick)} the map was widened around the living island${born > 0 ? `, with **${int(born)}** cells of new coast already risen` : ''}, and since then its terrain can grow. ` : '') +
      (to !== from ? `The island has ${to > from ? 'grown' : 'shrunk'} from **${int(from)}** to **${int(to)}** cells of land (${to > from ? '+' : '−'}${pct(Math.abs(to - from) / Math.max(1, from))}). ` : 'Its area has not changed yet. ') +
      (islets.length ? `${islets.length === 1 ? 'One islet has' : `${islets.length} islets have`} risen offshore: ${list(islets.slice(-6).map((n) => `**${n}**`))}${islets.length > 6 ? ' most recently' : ''}.` : ''),
  );
}

function headline(last: Row, peak: Row, alive: number, gone: number): string {
  const share = last.pop / Math.max(1, peak.pop);
  if (last.pop === 0) return 'The island has fallen silent';
  if (peak === last) return `The island has never been so full: ${int(last.pop)} creatures of ${alive} kinds`;
  if (share < 0.45) return `After the boom, a leaner island: ${int(last.pop)} creatures of ${alive} kinds`;
  if (gone > 0) return `${int(last.pop)} creatures of ${alive} kinds hold on; ${gone} ${gone === 1 ? 'kind is' : 'kinds are'} already gone`;
  return `${int(last.pop)} creatures of ${alive} kinds share the island`;
}

function tile(label: string, value: string, delta: number | null, fmt: (n: number) => string, since = 'since the last visit'): HTMLElement {
  const t = el('div', 'tile', el('div', 'k', label), el('div', 'v', value));
  if (delta !== null && Math.abs(delta) > 1e-9) t.append(el('div', 'd', `${delta > 0 ? '▲' : '▼'} ${fmt(Math.abs(delta))} ${since}`));
  return t;
}

const TRAITS: number[] = [Gene.Size, Gene.Speed, Gene.Sense, Gene.Diet, Gene.Fertility, Gene.Care, Gene.Aggression, Gene.Social, Gene.Lifespan, Gene.Caution, Gene.Armor, Gene.Tail, Gene.Crest, Gene.Learning, Gene.Choosiness, Gene.Mutability];

/** Traits of one kind, then and at the chosen moment, so scrubbing time shows the kind changing. */
function evolutionChapter(all: Kind[], choices: Kind[]): HTMLElement {
  const last = rows[rows.length - 1];
  let chosen = choices.slice().sort((a, b) => popOf(last, b.key) - popOf(last, a.key))[0];
  const picker = el('div', 'st-legend');
  const board = el('div', 'st-traits');
  const text = el('div');
  const genesAt = (k: Kind, i: number) => rows[i].species.find((s) => s.id === k.key && s.population > 0)?.genes ?? null;
  const render = (i: number) => {
    const then = genesAt(chosen, chosen.first);
    const at = Math.max(chosen.first, Math.min(chosen.last, i));
    const now = genesAt(chosen, at) ?? then;
    board.replaceChildren();
    if (!then || !now) return;
    for (const g of [...TRAITS, ...planGenes(now)]) {
      // A gene that did not exist yet when the kind was first recorded started from nothing.
      const a = (then[g] ?? 0) / 255;
      const b = (now[g] ?? then[g] ?? 0) / 255;
      const track = el('div', 'st-track');
      const link = el('i', 'link');
      link.style.left = `${Math.min(a, b) * 100}%`;
      link.style.width = `${Math.abs(b - a) * 100}%`;
      link.style.background = chosen.color;
      const d0 = el('i', 'dot then');
      d0.style.left = `${a * 100}%`;
      const d1 = el('i', 'dot now');
      d1.style.left = `${b * 100}%`;
      d1.style.background = chosen.color;
      track.append(link, d0, d1);
      const diff = Math.round((b - a) * 100);
      const row = el('div', 'st-trait', el('span', '', GENE_NAMES[g]), track, el('em', diff === 0 ? '' : diff > 0 ? 'up' : 'down', diff === 0 ? '·' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}`));
      row.title = `${GENE_NAMES[g]}: ${Math.round(a * 100)} at first, ${Math.round(b * 100)} at ${worldShort(rows[at].simTick)} (scale 0–100)`;
      board.append(row);
    }
  };
  const describe = () => {
    const then = genesAt(chosen, chosen.first);
    const now = genesAt(chosen, chosen.last);
    const end = rows[chosen.last].species.find((s) => s.id === chosen.key);
    text.replaceChildren();
    if (!then || !now) return;
    const moves = [...TRAITS, ...planGenes(now)]
      .map((g) => ({ g, d: ((now[g] ?? then[g] ?? 0) - (then[g] ?? 0)) / 2.55 }))
      .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
    const big = moves.filter((m) => Math.abs(m.d) >= 1).slice(0, 3);
    text.append(
      rich(
        `The **${chosen.name}** are ${end?.maxGeneration ?? 0} generations deep. ` +
          (big.length
            ? `Since they were first recorded, their ${list(big.map((m) => `**${GENE_NAMES[m.g].toLowerCase()}** has ${m.d > 0 ? 'risen' : 'fallen'} ${Math.abs(m.d).toFixed(1)} points`))} (on a scale of 100). `
            : 'Their average traits have hardly moved since they were first recorded: change this slow is normal over a few generations. ') +
          (end?.drift !== undefined ? `Across all genes they have drifted **${end.drift.toFixed(1)}** from their founders. ` : '') +
          (end?.forageSkill ? `The average member has learned ${pct(end.forageSkill)} of all there is to know about foraging` + (end.huntSkill ? ` and ${pct(end.huntSkill)} about hunting.` : '.') : ''),
      ),
    );
  };
  const drawPicker = () => {
    picker.replaceChildren();
    for (const k of choices) {
      const sw = el('i', 'box');
      sw.style.background = k.color;
      const b = el('button', `st-key${k === chosen ? '' : ' dim'}`, sw, k.name);
      b.addEventListener('click', () => {
        chosen = k;
        drawPicker();
        describe();
        render(cursor);
      });
      picker.append(b);
    }
  };
  drawPicker();
  describe();
  followers.push(render);
  const hasMut = rows.some((r) => r.mutations > 0);
  return chapter(
    4,
    'Becoming something else',
    text,
    picker,
    el('div', 'st-trait-key', el('i', 'dot then'), 'when first recorded', el('i', 'dot now'), 'at the chosen moment'),
    board,
    hasMut ? el('h3', '', 'Copying errors per world day') : null,
    hasMut
      ? chart({ kind: 'lines', series: [{ name: 'Mutations', color: HUES[6], values: rows.map((r) => r.mutations) }, { name: 'Hybrid births', color: HUES[3], values: rows.map((r) => r.hybrids) }], fmt: one, height: 180 })
      : null,
    void all,
  );
}

function link(href: string, text: string): HTMLAnchorElement {
  const a = el('a', 'textlink', text);
  a.href = href;
  return a;
}

/** When each kind lived, and which kind it came from. */
function lineageChapter(all: Kind[], first: Row, last: Row): HTMLElement {
  const span = Math.max(1, last.realTime - first.realTime);
  const box = el('div', 'st-tree');
  const line = el('i', 'st-tree-now');
  box.append(line);
  followers.push((i) => box.style.setProperty('--f', String((rows[i].realTime - first.realTime) / span)));
  const order: Kind[] = [];
  const place = (parent: number | null, depth: number) => {
    for (const k of all.filter((x) => (x.parent ?? null) === parent || (parent === null && x.parent !== null && !all.some((y) => y.key === x.parent)))) {
      if (order.includes(k)) continue;
      (k as Kind & { depth?: number }).depth = depth;
      order.push(k);
      place(k.key, depth + 1);
    }
  };
  place(null, 0);
  // With many kinds, keep to the most numerous and the ones that led to them.
  const drawn = new Set(order);
  if (order.length > 30) {
    drawn.clear();
    for (const k of order.slice().sort((a, b) => b.peak - a.peak).slice(0, 24)) {
      for (let a: Kind | undefined = k; a && !drawn.has(a); a = all.find((x) => x.key === a!.parent)) drawn.add(a);
    }
  }
  for (const k of order.filter((x) => drawn.has(x))) {
    const depth = (k as Kind & { depth?: number }).depth ?? 0;
    const a = (rows[k.first].realTime - first.realTime) / span;
    const b = (rows[k.last].realTime - first.realTime) / span;
    const bar = el('i', `life${k.extinct ? ' gone' : ''}`);
    bar.style.left = `${a * 100}%`;
    bar.style.width = `${Math.max(0.8, (b - a) * 100)}%`;
    bar.style.background = k.color;
    const from = k.hybridOf ? `a cross of ${list(k.hybridOf.map((id) => all.find((x) => x.key === id)?.name ?? `kind ${id}`))}` : k.parent !== null ? `from the ${all.find((x) => x.key === k.parent)?.name ?? `kind ${k.parent}`}` : 'a founding kind';
    const name = el('span', 'name', `${depth ? '↳ ' : ''}${k.name}${k.extinct ? ' †' : ''}`);
    name.style.paddingLeft = `${depth * 12}px`;
    const row = el('div', 'st-tree-row', name, el('div', 'lane', bar));
    row.title = `${k.name}, ${k.kind}: ${from}. Peak ${int(k.peak)} in ${worldShort(rows[k.peakAt].simTick)}${k.extinct ? `; last seen ${worldShort(rows[k.last].simTick)}` : ''}.`;
    box.append(row);
  }
  const born = all.filter((k) => k.parent !== null || k.hybridOf);
  return chapter(
    5,
    'Family tree',
    rich(
      born.length
        ? `**${born.length}** new ${born.length === 1 ? 'kind has' : 'kinds have'} arisen from the founders${born.length > 12 ? ', most recently' : ':'} ${list(born.slice().sort((a, b) => a.first - b.first).slice(born.length > 12 ? -3 : 0).map((k) => `the **${k.name}**`))}. Each bar runs from a kind’s first record to its last.`
        : `All **${all.length}** kinds recorded so far are founders. New kinds appear when a population drifts far enough from its ancestors, which takes several world years; when one does, it will branch off here. Each bar runs from a kind’s first record to its last.`,
    ),
    box,
    el('p', 'note', drawn.size < order.length ? `Showing the 24 most numerous kinds and their ancestors, of ${order.length}. ` : '', 'The ', link('evolution.html', 'Evolution page'), ' has the full tree of life, with every kind’s portrait and what set it apart.'),
  );
}

/** The island at the chosen moment: its picture, its numbers and what had just happened. */
function momentPanel(all: Kind[]): void {
  const host = $('st-moment');
  const img = el('img', 'st-pic');
  img.alt = 'The island seen from above at this moment';
  const when = el('div', 'st-when');
  const tiles = el('div', 'st-mini');
  const kindsBox = el('div', 'st-kinds');
  const news = el('ul', 'st-news');
  host.replaceChildren(el('div', 'eyebrow', 'At this moment'), img, when, tiles, kindsBox, el('h4', '', 'Just before'), news);
  followers.push((i) => {
    const r = rows[i];
    const date = new Date(r.realTime).toISOString().slice(0, 10);
    // Only a picture of this same island, taken on or before this moment; none is better than a wrong one.
    const pic = dayFiles.filter((d) => d.image && d.date <= date && (d.era ?? 1) === r.era).pop();
    if (pic?.image) {
      const src = DATA + pic.image;
      if (!img.src.endsWith(pic.image)) img.src = src;
      img.hidden = false;
    } else img.hidden = true;
    when.replaceChildren(el('b', '', worldShort(r.simTick)), el('span', '', ` · ${realDate(r.realTime)}${r.data.drought ? ' · drought' : ''}`));
    const mini = (k: string, v: string) => el('div', '', el('b', '', v), el('span', '', k));
    tiles.replaceChildren(mini('creatures', int(r.pop)), mini('kinds', String(r.species.filter((s) => s.population > 0).length)), mini('plant cover', pct(r.data.vegCover)), mini('mean temp', `${r.data.meanTemp.toFixed(1)}°`));
    kindsBox.replaceChildren();
    for (const k of all) {
      const n = popOf(r, k.key);
      if (n <= 0) continue;
      const bar = el('i', '');
      bar.style.width = `${(n / Math.max(1, r.pop)) * 100}%`;
      bar.style.background = k.color;
      kindsBox.append(el('div', 'st-kind', el('span', '', k.name), el('div', 'lane', bar), el('b', '', int(n))));
    }
    const since = i > 0 && rows[i - 1].island === r.island ? rows[i - 1].realTime : r.realTime - 86_400_000;
    const recent = events
      .filter((e) => e.realTime > since && e.realTime <= r.realTime)
      .sort((a, b) => b.significance - a.significance || b.realTime - a.realTime)
      .slice(0, 4);
    news.replaceChildren(...(recent.length ? recent.map((e) => el('li', '', el('span', '', ICONS[e.type] ?? '•'), e.title)) : [el('li', 'none', 'A quiet stretch.')]));
  });
}

// ------------------------------------------------------------------ start ---
async function start(): Promise<void> {
  const get = async <T>(f: string): Promise<T> => {
    const r = await fetch(`${DATA}${f}?t=${Math.floor(Date.now() / 300_000)}`);
    if (!r.ok) throw new Error(`${f}: ${r.status}`);
    return (await r.json()) as T;
  };
  let allRows: Row[];
  try {
    const [stats, ev, days] = await Promise.all([get<StatFile[]>('stats.json'), get<EventFile[]>('events.json'), get<DayFile[]>('days.json').catch(() => [] as DayFile[])]);
    dayFiles = days.slice().sort((a, b) => a.date.localeCompare(b.date));
    events = ev;
    allRows = prepare(stats, ev, dayFiles[dayFiles.length - 1]?.era ?? 1);
  } catch {
    $('st-loading').textContent = 'The island’s records could not be read. They are published with each run; try again shortly.';
    return;
  }
  const groups = [...new Set(allRows.map((r) => r.island))];
  let island = groups[groups.length - 1];
  const filters = $('st-filters');
  const choose = (n: number) => {
    island = n;
    rows = allRows.filter((r) => r.island === island);
    // The story starts when life does: skip any record of the bare island before it was seeded.
    const alive = rows.findIndex((r) => r.pop > 0);
    if (alive > 0) rows = rows.slice(alive);
    filters.replaceChildren();
    if (groups.length > 1) {
      for (const x of groups) {
        const b = el('button', `chip${x === island ? ' on' : ''}`, islandLabel([...new Set(allRows.filter((r) => r.island === x).map((r) => r.era))], x === groups[groups.length - 1]));
        b.setAttribute('aria-pressed', String(x === island));
        b.addEventListener('click', () => choose(x));
        filters.append(b);
      }
    }
    build();
  };
  choose(island);
  restoreScroll();
  watchWorld(DATA);

  const range = $<HTMLInputElement>('st-range');
  const play = $('st-play');
  let timer = 0;
  const stop = () => {
    clearInterval(timer);
    timer = 0;
    play.textContent = '▶';
  };
  range.addEventListener('input', () => {
    stop();
    setCursor(Number(range.value));
  });
  play.addEventListener('click', () => {
    if (timer) return stop();
    if (cursor >= rows.length - 1) setCursor(0);
    play.textContent = '❚❚';
    timer = window.setInterval(() => {
      if (cursor >= rows.length - 1) return stop();
      setCursor(cursor + 1);
    }, Math.max(140, Math.min(700, 9000 / rows.length)));
  });
}

showCurrentPage();
void start();
