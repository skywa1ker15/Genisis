/**
 * History: every simulated day the runner has put on record.
 *
 *   Trends            charts of the whole record, with the biggest changes picked out
 *   Day by day        any recorded day, in full
 *   Compare two days  one day set against another
 *
 * Everything shown is read from the permanent daily records (data/history/);
 * nothing is estimated or filled in. The page checks for new days on its own.
 */
import './style.css';
import './pages.css';
import './history.css';
import { DAYS_PER_YEAR, GENE_NAMES, Gene, dayLabel, type DayRecord, type DaySpecies } from '@genesis/engine';
import { HUES, OTHER, el, hideTip, timeChart, type Chart, type ChartSpec, type Kid, type Series } from './charts.ts';
import { DATA, EVENT_ICONS as ICONS, LANDMARK_EVENTS, PLAN_GENES, eraNames, getJson, islandLabel, islands, mapShift, planGenes, showCurrentPage } from './records.ts';

// ------------------------------------------------------------------ data ---
/** A day's record and the era whose map its positions refer to. */
type Rec = DayRecord & { era: number };
interface YearEntry {
  era: number;
  year: number;
  file: string;
  records: number;
  first: number;
  last: number;
  daily: boolean;
  births: number;
  deaths: number;
  arose: number;
  lost: number;
  popMin: number;
  popMax: number;
  vegCover: number;
  temp: number;
  end: DayRecord;
}
interface Index {
  updatedAt: number;
  era: number;
  lastDay: number;
  lastTick: number;
  biomes: string[];
  deathCauses: string[];
  sizes?: Record<string, number>;
  years: YearEntry[];
}
interface Picture {
  date: string;
  era?: number;
  image: string | null;
}

/** Years of daily records read at once; older years are read when asked for. */
const YEARS_AT_ONCE = 40;
const SEASONS = ['Spring', 'Summer', 'Autumn', 'Winter'];
const DIETS = ['Plant-eaters', 'Plants and meat', 'Meat-eaters'];
const WATER = ['Ocean', 'Lake', 'River', 'Coral reef'];
const TRAITS: number[] = [Gene.Size, Gene.Speed, Gene.Sense, Gene.Diet, Gene.Fertility, Gene.Care, Gene.Aggression, Gene.Social, Gene.Lifespan, Gene.Caution, Gene.Armor, Gene.Tail, Gene.Crest, Gene.Learning, Gene.Choosiness, Gene.Mutability];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const int = (n: number) => Math.round(n).toLocaleString();
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const one = (n: number) => (Math.abs(n) >= 100 ? int(n) : n.toFixed(1));
const deg = (n: number) => `${n.toFixed(1)}°`;
const realDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
/** Counts are per record; a record from before daily tracking covers several days. */
const perDay = (r: DayRecord, n: number) => n / Math.max(1, r.span);
const landShare = (r: DayRecord, n: number | undefined) => (n === undefined ? NaN : n / Math.max(1, r.land.cells));

let index: Index;
/** The eras of the island being shown: more than one when a later era carried the same world on. */
let chain: number[] = [];
let pictures: Picture[] = [];
const yearCache = new Map<string, { records: number; days: Rec[] }>();
/** Every record read for the chosen island, oldest first. */
let days: Rec[] = [];
let colors = new Map<number, string>();
let names = new Map<number, string>();
let extraYears = 0;

const state = { view: 'overview' as 'overview' | 'day' | 'compare', era: 0, win: 100, day: null as number | null, a: null as number | null, b: null as number | null, kind: null as number | null };

function readHash(): void {
  const q = new URLSearchParams(location.hash.slice(1));
  const v = q.get('view');
  if (v === 'overview' || v === 'day' || v === 'compare') state.view = v;
  const num = (k: string) => (q.has(k) && Number.isFinite(Number(q.get(k))) ? Number(q.get(k)) : null);
  state.era = num('era') ?? state.era;
  state.day = num('day');
  state.a = num('a');
  state.b = num('b');
  state.win = num('win') ?? state.win;
}
function writeHash(): void {
  const q = new URLSearchParams({ view: state.view, era: String(state.era) });
  if (state.day !== null) q.set('day', String(state.day));
  if (state.a !== null) q.set('a', String(state.a));
  if (state.b !== null) q.set('b', String(state.b));
  if (state.win !== 100) q.set('win', String(state.win));
  history.replaceState(null, '', `#${q}`);
}

const allIslands = () => islands(index.years);

async function loadEra(): Promise<void> {
  chain = allIslands().find((c) => c.includes(state.era)) ?? [state.era];
  const years = index.years.filter((y) => chain.includes(y.era));
  const wanted = years.slice(-(YEARS_AT_ONCE + extraYears));
  await Promise.all(
    wanted.map(async (y) => {
      const hit = yearCache.get(y.file);
      if (hit && hit.records === y.records) return;
      const chunk = await getJson<{ days: DayRecord[] }>(`history/${y.file}`);
      yearCache.set(y.file, { records: y.records, days: chunk.days.map((d) => ({ ...d, era: y.era })) });
    }),
  );
  days = wanted.flatMap((y) => yearCache.get(y.file)?.days ?? []);
  // Colour follows the kind: the eight largest take the fixed hues in order of appearance.
  const seen = new Map<number, { first: number; peak: number }>();
  names = new Map();
  for (const d of days) {
    for (const s of d.species) {
      const k = seen.get(s.id) ?? { first: d.day, peak: 0 };
      k.peak = Math.max(k.peak, s.pop);
      seen.set(s.id, k);
      names.set(s.id, s.name);
    }
  }
  const top = [...seen].sort((a, b) => b[1].peak - a[1].peak).slice(0, HUES.length).map(([id]) => id);
  colors = new Map();
  [...seen].sort((a, b) => a[1].first - b[1].first || a[0] - b[0]).filter(([id]) => top.includes(id)).forEach(([id], n) => colors.set(id, HUES[n]));
}
const colorOf = (id: number) => colors.get(id) ?? OTHER;
const nameOf = (id: number) => names.get(id) ?? `kind ${id}`;
/** The record for a day, or the nearest one before it. */
function recordIndex(day: number | null): number {
  if (day === null) return days.length - 1;
  let best = 0;
  for (let i = 0; i < days.length; i++) if (days[i].day <= day) best = i;
  return best;
}

// --------------------------------------------------------------- helpers ---
function delta(change: number, fmt: (n: number) => string, suffix = ''): HTMLElement {
  if (!Number.isFinite(change) || Math.abs(change) < 1e-9) return el('span', 'delta', 'no change');
  return el('span', `delta ${change > 0 ? 'up' : 'down'}`, `${change > 0 ? '▲' : '▼'} ${fmt(Math.abs(change))}${suffix}`);
}
function tile(label: string, value: string, change?: HTMLElement | string | null): HTMLElement {
  return el('div', 'tile', el('div', 'k', label), el('div', 'v', value), change ? el('div', 'd', change) : null);
}
function section(title: string, note: string | null, ...body: Kid[]): HTMLElement {
  return el('section', 'card-section', el('h2', '', title), note ? el('p', 'note', note) : null, ...body);
}
function table(head: string[], rows: Kid[][], cls = ''): HTMLElement {
  const t = el('table', `data-table ${cls}`);
  t.append(el('thead', '', el('tr', '', ...head.map((h, k) => el('th', k ? 'num' : '', h)))));
  const body = el('tbody');
  for (const r of rows) body.append(el('tr', '', ...r.map((c, k) => el('td', k ? 'num' : '', c))));
  t.append(body);
  return el('div', 'table-wrap', t);
}
function swatch(id: number, label: string): HTMLElement {
  const i = el('i', 'dotkey');
  i.style.background = colorOf(id);
  return el('span', 'kind-name', i, label);
}
function hbar(share: number, color: string): HTMLElement {
  const fill = el('i');
  fill.style.width = `${Math.max(0, Math.min(1, share)) * 100}%`;
  fill.style.background = color;
  return el('div', 'hbar', fill);
}
const dayHead = (r: DayRecord): [string, string] => [dayLabel(r.tick), `${realDate(r.at)}${r.snap ? ' · run snapshot' : ''}`];
function ticksFor(rows: Rec[]): { x: number; label: string }[] {
  const out: { x: number; label: string }[] = [];
  const first = rows[0].day;
  const last = rows[rows.length - 1].day;
  const fine = last - first <= 220;
  for (let d = Math.ceil(first / 10) * 10; d <= last; d += 10) {
    const ofYear = d % DAYS_PER_YEAR;
    if (ofYear === 0) out.push({ x: d, label: `Year ${d / DAYS_PER_YEAR + 1}` });
    else if (fine) out.push({ x: d, label: `Day ${ofYear}` });
  }
  return out;
}

function openDay(day: number): void {
  state.view = 'day';
  state.day = day;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** One entry per world year. A year in which a new era took over is filed in two parts: put them together. */
function yearTotals(): YearEntry[] {
  const out: YearEntry[] = [];
  for (const y of index.years.filter((e) => chain.includes(e.era))) {
    const a = out[out.length - 1];
    if (!a || a.year !== y.year) {
      out.push(y);
      continue;
    }
    const records = a.records + y.records;
    const mean = (f: (e: YearEntry) => number) => (f(a) * a.records + f(y) * y.records) / records;
    out[out.length - 1] = {
      ...y,
      records,
      first: a.first,
      daily: a.daily && y.daily,
      births: a.births + y.births,
      deaths: a.deaths + y.deaths,
      arose: a.arose + y.arose,
      lost: a.lost + y.lost,
      popMin: Math.min(a.popMin, y.popMin),
      popMax: Math.max(a.popMax, y.popMax),
      vegCover: mean((e) => e.vegCover),
      temp: mean((e) => e.temp),
    };
  }
  return out;
}
/** What to say at the first record of an era that carried this island on. */
const handoverText = (r: Rec) => `Era ${r.era} begins: the same animals on a larger map`;
/** Side of the map a day's positions refer to: its own, or for older records the one its era began on. */
const mapSize = (r: Rec) => r.size ?? index.sizes?.[String(r.era)];

// ----------------------------------------------------------------- trends ---
function viewOverview(main: HTMLElement): void {
  const last = days[days.length - 1];
  const prev = days[days.length - 2] ?? last;
  const rows = state.win === 0 ? days : days.filter((d) => d.day > last.day - state.win);
  const first = rows[0];
  const eraYears = yearTotals();

  main.append(
    el(
      'div',
      'tiles',
      tile('Days on record', int(sum(eraYears.map((y) => y.records))), `since ${dayLabel(days[0].tick)}`),
      tile('Creatures', int(last.pop), el('span', '', delta(last.pop - prev.pop, int), ' since the day before')),
      tile('Kinds alive', String(last.kinds), el('span', '', delta(last.kinds - first.kinds, int), ` over ${int(last.day - first.day)} days`)),
      tile('Plant cover', pct(last.veg.cover), el('span', '', delta((last.veg.cover - first.veg.cover) * 100, (n) => n.toFixed(1), ' points'), ` over ${int(last.day - first.day)} days`)),
      tile('Born / died that day', `${int(perDay(last, last.births))} / ${int(perDay(last, last.deaths))}`, last.span > 1 ? `average over ${last.span} days` : dayLabel(last.tick)),
      tile('Mean land temperature', deg(last.climate.temp), `${SEASONS[last.climate.season]}${last.climate.drought ? ', in drought' : ''}`),
    ),
  );

  // Window
  const chips = el('div', 'chips');
  for (const [w, label] of [[100, 'Last 100 days'], [500, 'Last 500 days'], [0, `All ${int(days.length)} recorded days`]] as const) {
    const b = el('button', `chip${state.win === w ? ' on' : ''}`, label);
    b.addEventListener('click', () => {
      state.win = w;
      render();
    });
    chips.append(b);
  }
  main.append(el('div', 'page-bar inner', el('span', 'label', 'Period'), chips));
  if (rows.some((r) => r.snap)) main.append(el('p', 'note', 'Days before daily tracking began are known only from the snapshot saved at each run; their births and deaths are shown as daily averages over the days each snapshot covers.'));

  // How the period changed.
  const change = (label: string, a: number, b: number, fmt: (n: number) => string, points = false): Kid[] => [
    label,
    fmt(a),
    fmt(b),
    points ? delta((b - a) * 100, (n) => n.toFixed(1), ' points') : delta(b - a, fmt),
    points || fmt === deg || a === 0 || a === b ? '' : `${b >= a ? '+' : '−'}${Math.abs(((b - a) / Math.abs(a)) * 100).toFixed(0)}%`,
  ];
  if (first.era !== last.era) main.append(el('p', 'callout', `Era ${last.era} began in this period. ${handoverNote(...handover(first, last))}`));
  main.append(
    section(
      'What changed over this period',
      `${dayLabel(first.tick)} to ${dayLabel(last.tick)}.`,
      table(
        ['', 'At the start', 'At the end', 'Change', ''],
        [
          change('Creatures', first.pop, last.pop, int),
          change('Kinds alive', first.kinds, last.kinds, int),
          change('Plant-eaters', first.diet[0], last.diet[0], int),
          change('Mixed feeders', first.diet[1], last.diet[1], int),
          change('Meat-eaters', first.diet[2], last.diet[2], int),
          change('Plant cover', first.veg.cover, last.veg.cover, pct, true),
          change('Mean plant biomass (0–255)', first.veg.biomass, last.veg.biomass, one),
          change('Soil moisture (0–255)', first.res.moisture, last.res.moisture, one),
          change('Soil quality (0–255)', first.res.soil, last.res.soil, one),
          change('Mean land temperature', first.climate.temp, last.climate.temp, deg),
        ],
      ),
    ),
  );
  main.append(section('The biggest changes on record', 'Found by comparing every recorded day of this island with the one before it. Choose one to open that day.', turningPoints()));

  // Charts over the period, all sharing one crosshair.
  const group: Chart[] = [];
  const x = rows.map((r) => r.day);
  const base = { x, ticks: ticksFor(rows), head: (i: number) => dayHead(rows[i]), rowLabel: (i: number) => dayLabel(rows[i].tick), onHover: (i: number) => group.forEach((c) => c.mark(i)), onPick: (i: number) => openDay(rows[i].day) };
  const mk = (spec: Omit<ChartSpec, 'x' | 'ticks' | 'head' | 'rowLabel'>): HTMLElement => {
    const c = timeChart({ ...base, ...spec });
    group.push(c);
    return c.el;
  };
  const line = (name: string, color: string, f: (r: DayRecord) => number): Series => ({ name, color, values: rows.map((r) => f(r) || 0) });

  const ids = [...new Set(rows.flatMap((r) => r.species.map((s) => s.id)))];
  const main8 = ids.filter((id) => colors.has(id));
  const rest = ids.filter((id) => !colors.has(id));
  const popOf = (r: DayRecord, id: number) => r.species.find((s) => s.id === id)?.pop ?? 0;
  const popSeries: Series[] = main8.map((id) => ({ name: nameOf(id), color: colorOf(id), values: rows.map((r) => popOf(r, id)) }));
  if (rest.length) popSeries.push({ name: `${rest.length} smaller kinds`, color: OTHER, values: rows.map((r) => sum(rest.map((id) => popOf(r, id)))) });
  const pins = rows.flatMap((r, i) => [
    ...r.lost.map((id) => ({ x: r.day, icon: ICONS.extinction, title: `The ${nameOf(id)} died out` })),
    ...r.arose.map((id) => ({ x: r.day, icon: ICONS.speciation, title: `The ${nameOf(id)} arose` })),
    ...(i > 0 && (r.land.eruptions ?? 0) > (rows[i - 1].land.eruptions ?? 0) ? [{ x: r.day, icon: ICONS.eruption, title: 'The volcano erupted' }] : []),
    ...(i > 0 && rows[i - 1].era !== r.era ? [{ x: r.day, icon: ICONS.new_era, title: handoverText(r) }] : []),
    ...r.events.filter((e) => LANDMARK_EVENTS.includes(e.type)).map((e) => ({ x: r.day, icon: ICONS[e.type], title: e.title })),
  ]);
  const bands: [number, number][] = [];
  rows.forEach((r, i) => {
    if (!r.climate.drought) return;
    const open = bands[bands.length - 1];
    if (open && open[1] === i - 1) open[1] = i;
    else bands.push([i, i]);
  });
  const causes = index.deathCauses.filter((c) => rows.some((r) => r.causes[c]));

  main.append(
    section(
      'Animals',
      'Each band is one kind of creature. Marks along the top are kinds arising and dying out, new body plans, techniques found and lost, wars, eruptions and new land. Click any chart to open that day.',
      el('h3', '', 'Creatures alive, by kind'),
      mk({ kind: 'stack', series: popSeries, fmt: int, pins, focusable: true, height: 280 }),
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Births and deaths per day'), mk({ kind: 'lines', series: [line('Births', HUES[2], (r) => perDay(r, r.births)), line('Deaths', HUES[7], (r) => perDay(r, r.deaths))], fmt: one, height: 210 })),
        el('div', '', el('h3', '', 'Deaths per day, by cause'), mk({ kind: 'stack', series: causes.map((c) => ({ name: cap(c), color: HUES[index.deathCauses.indexOf(c) % HUES.length], values: rows.map((r) => perDay(r, r.causes[c] ?? 0)) })), fmt: one, focusable: true, height: 210 })),
      ),
    ),
  );

  const hasLush = rows.some((r) => r.veg.lush !== undefined);
  const landCover: Series[] = [line('Plant cover', HUES[5], (r) => r.veg.cover)];
  if (hasLush) landCover.push(line('Lush growth', HUES[2], (r) => landShare(r, r.veg.lush)), line('Bare ground', HUES[3], (r) => landShare(r, r.veg.bare)));
  main.append(
    section(
      'Plants and ecosystems',
      hasLush ? 'Plant cover is land carrying meaningful growth; lush is dense growth; bare ground has no plants at all.' : null,
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Share of the land'), mk({ kind: 'lines', series: landCover, fmt: pct, height: 210, bands })),
        el('div', '', el('h3', '', 'Mean plant biomass (0–255)'), mk({ kind: 'lines', series: [line('Biomass', HUES[5], (r) => r.veg.biomass)], fmt: one, height: 210, zeroBased: false, bands })),
      ),
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Food chain: creatures by what they eat'), mk({ kind: 'stack', series: DIETS.map((d, k) => line(d, [HUES[5], HUES[3], HUES[7]][k], (r) => r.diet[k])), fmt: int, focusable: true, height: 210 })),
        el('div', '', el('h3', '', 'Biodiversity: kinds alive'), mk({ kind: 'lines', series: [line('Kinds alive', HUES[0], (r) => r.kinds)], fmt: (n) => n.toFixed(n % 1 ? 1 : 0), height: 210 })),
      ),
      el('h3', '', 'Evenness of the kinds (Shannon index: 0 means one kind holds everything)'),
      mk({ kind: 'lines', series: [line('Diversity', HUES[6], (r) => r.diversity)], fmt: (n) => n.toFixed(2), height: 170 }),
    ),
  );

  const drifters = main8.filter((id) => rows[rows.length - 1].species.some((s) => s.id === id && s.pop > 0));
  main.append(
    section(
      'Evolution',
      'Drift is how far a kind’s average genes have moved from its founders (0–255 per gene). Copying errors are genes changed in newborns. The Evolution page shows the whole tree of life.',
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Genetic drift from the founders, by kind'), mk({ kind: 'lines', series: drifters.map((id) => ({ name: nameOf(id), color: colorOf(id), values: rows.map((r) => r.species.find((s) => s.id === id)?.drift ?? 0) })), fmt: (n) => n.toFixed(1), focusable: true, height: 210 })),
        el('div', '', el('h3', '', 'Copying errors and hybrid births per day'), mk({ kind: 'lines', series: [line('Copying errors', HUES[6], (r) => perDay(r, r.mutations)), line('Hybrid births', HUES[3], (r) => perDay(r, r.hybrids))], fmt: one, height: 210 })),
      ),
    ),
  );

  const landBiomes = index.biomes.map((b, k) => ({ b, k })).filter((x) => !WATER.includes(x.b));
  const share = (r: DayRecord, k: number) => r.land.biomes[k] / Math.max(1, sum(landBiomes.map((x) => r.land.biomes[x.k])));
  const topB = landBiomes.map((x) => ({ ...x, n: sum(rows.map((r) => share(r, x.k))) })).sort((a, b) => b.n - a.n).slice(0, 7);
  const biomeSeries: Series[] = topB.map((x, n) => ({ name: x.b, color: HUES[n], values: rows.map((r) => share(r, x.k)) }));
  biomeSeries.push({ name: 'Everything else', color: OTHER, values: rows.map((r) => Math.max(0, 1 - sum(topB.map((x) => share(r, x.k))))) });
  const grew = rows.some((r) => r.land.cells !== rows[0].land.cells);
  const hasVolcano = rows.some((r) => r.land.pressure !== undefined);
  main.append(
    section(
      'Climate, resources and the land',
      bands.length ? 'Shaded spans are droughts.' : null,
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Mean land temperature'), mk({ kind: 'lines', series: [line('Temperature', HUES[1], (r) => r.climate.temp)], fmt: deg, height: 210, zeroBased: false, bands })),
        el('div', '', el('h3', '', 'Storms and fires under way'), mk({ kind: 'lines', series: [line('Storms', HUES[0], (r) => r.climate.storms), line('Fires', HUES[1], (r) => r.climate.fires)], fmt: (n) => n.toFixed(0), height: 210 })),
      ),
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'Water and soil (0–255)'), mk({ kind: 'lines', series: [line('Soil moisture', HUES[0], (r) => r.res.moisture), line('Soil quality', HUES[3], (r) => r.res.soil)], fmt: one, height: 210, zeroBased: false, bands })),
        hasVolcano ? el('div', '', el('h3', '', 'Pressure under the volcano'), mk({ kind: 'lines', series: [line('Pressure', HUES[7], (r) => r.land.pressure ?? 0)], fmt: one, height: 210 })) : null,
      ),
      grew ? el('h3', '', 'Size of the island, in cells of land') : null,
      grew ? mk({ kind: 'lines', series: [line('Land', HUES[3], (r) => r.land.cells)], fmt: int, height: 210, zeroBased: false, pins: pins.filter((p) => [ICONS.islet, ICONS.land_bridge, ICONS.new_era, ICONS.eruption].includes(p.icon)) }) : null,
      el('h3', '', 'What the land is made of'),
      mk({ kind: 'stack', series: biomeSeries, fmt: pct, focusable: true, height: 260, whole: true }),
    ),
  );

  // The whole era at a glance, from the yearly totals (always complete, however long the record).
  if (eraYears.length > 1) {
    const yg: Chart[] = [];
    const ybase = { x: eraYears.map((y) => y.year), ticks: eraYears.map((y) => ({ x: y.year, label: `Year ${y.year}` })), head: (i: number): [string, string] => [`Year ${eraYears[i].year}`, `${eraYears[i].records} day records`], rowLabel: (i: number) => `Year ${eraYears[i].year}`, tableHead: 'Year', onHover: (i: number) => yg.forEach((c) => c.mark(i)), onPick: (i: number) => openDay(eraYears[i].last) };
    const ymk = (spec: Omit<ChartSpec, 'x' | 'ticks' | 'head' | 'rowLabel'>) => {
      const c = timeChart({ ...ybase, ...spec });
      yg.push(c);
      return c.el;
    };
    main.append(
      section(
        'Year by year, the whole record',
        'Every year this island has existed, from the yearly totals.',
        el(
          'div',
          'pair',
          el('div', '', el('h3', '', 'Creatures: the year’s high, close and low'), ymk({ kind: 'lines', series: [{ name: 'Highest', color: HUES[0], values: eraYears.map((y) => y.popMax) }, { name: 'At year’s end', color: HUES[2], values: eraYears.map((y) => y.end.pop) }, { name: 'Lowest', color: HUES[1], values: eraYears.map((y) => y.popMin) }], fmt: int, height: 220 })),
          el('div', '', el('h3', '', 'Births and deaths in the year'), ymk({ kind: 'lines', series: [{ name: 'Births', color: HUES[2], values: eraYears.map((y) => y.births) }, { name: 'Deaths', color: HUES[7], values: eraYears.map((y) => y.deaths) }], fmt: int, height: 220 })),
        ),
        table(
          ['Year', 'Days recorded', 'Creatures at close', 'High', 'Low', 'Births', 'Deaths', 'Kinds at close', 'Arose', 'Died out', 'Plant cover', 'Mean temp.'],
          eraYears.map((y) => [`Year ${y.year}`, int(y.records), int(y.end.pop), int(y.popMax), int(y.popMin), int(y.births), int(y.deaths), String(y.end.kinds), String(y.arose), String(y.lost), pct(y.vegCover), deg(y.temp)]),
        ),
      ),
    );
  }
  const unread = eraYears.length - (YEARS_AT_ONCE + extraYears);
  if (unread > 0) {
    const more = el('button', 'btn ghost fit', `Read ${Math.min(unread, YEARS_AT_ONCE)} earlier years of daily records`);
    more.addEventListener('click', async () => {
      extraYears += YEARS_AT_ONCE;
      await loadEra();
      render();
    });
    main.append(more);
  }
}

/** The largest swings and the rarest events, each a button that opens its day. */
function turningPoints(): HTMLElement {
  const found: { icon: string; title: string; r: Rec }[] = [];
  const by = (f: (r: Rec, p: Rec | null) => number, pool = days) => pool.reduce<{ r: Rec; v: number } | null>((best, r, i) => {
    const v = f(r, i > 0 ? pool[i - 1] : null);
    return Number.isFinite(v) && (!best || v > best.v) ? { r, v } : best;
  }, null);
  const step = (r: DayRecord, p: DayRecord | null) => (p && r.day - p.day === 1 ? r.pop - p.pop : NaN);
  const peak = by((r) => r.pop);
  const low = by((r) => -r.pop);
  const gain = by(step);
  const loss = by((r, p) => -step(r, p));
  const deadly = by((r) => perDay(r, r.deaths));
  const hot = by((r) => r.climate.temp);
  const cold = by((r) => -r.climate.temp);
  if (peak) found.push({ icon: '▲', title: `Most creatures ever: ${int(peak.r.pop)}`, r: peak.r });
  if (low && low.r !== peak?.r) found.push({ icon: '▼', title: `Fewest creatures: ${int(low.r.pop)}`, r: low.r });
  if (gain && gain.v > 0) found.push({ icon: '↗', title: `Largest one-day rise: +${int(gain.v)} creatures`, r: gain.r });
  if (loss && loss.v > 0) found.push({ icon: '↘', title: `Largest one-day fall: −${int(loss.v)} creatures`, r: loss.r });
  if (deadly && deadly.v > 0) found.push({ icon: '✝', title: `Deadliest day: ${int(deadly.v)} deaths`, r: deadly.r });
  if (hot) found.push({ icon: '☀', title: `Warmest day: ${deg(hot.r.climate.temp)}`, r: hot.r });
  if (cold) found.push({ icon: '❄', title: `Coldest day: ${deg(-cold.v)}`, r: cold.r });
  days.forEach((r, i) => {
    for (const id of r.lost) found.push({ icon: ICONS.extinction, title: `The ${nameOf(id)} died out`, r });
    for (const id of r.arose) found.push({ icon: ICONS.speciation, title: `The ${nameOf(id)} arose`, r });
    if (i > 0 && (r.land.eruptions ?? 0) > (days[i - 1].land.eruptions ?? 0)) found.push({ icon: ICONS.eruption, title: 'The volcano erupted', r });
    if (i > 0 && days[i - 1].era !== r.era) found.push({ icon: ICONS.new_era, title: handoverText(r), r });
    for (const e of r.events) if (LANDMARK_EVENTS.includes(e.type)) found.push({ icon: ICONS[e.type], title: e.title, r });
  });
  // The records first, then the newest events: a long history has more of these than fit.
  const extremes = found.filter((f) => !Object.values(ICONS).includes(f.icon) || ['▲', '▼'].includes(f.icon));
  const marks = found.filter((f) => !extremes.includes(f)).sort((a, b) => b.r.day - a.r.day);
  const list = el('ol', 'turns');
  for (const f of [...extremes, ...marks].slice(0, 18)) {
    const b = el('button', 'turn', el('span', 'turn-icon', f.icon), el('span', 'turn-body', el('b', '', f.title), el('small', '', `${dayLabel(f.r.tick)}${f.r.snap ? ' (by this run snapshot)' : ''}`)));
    b.addEventListener('click', () => openDay(f.r.day));
    list.append(el('li', '', b));
  }
  return list;
}

// ------------------------------------------------------------- day by day ---
function dayPicker(current: Rec, onPick: (day: number) => void, label: string): HTMLElement {
  const years = [...new Set(days.map((d) => Math.floor((d.day - 1) / DAYS_PER_YEAR) + 1))];
  const year = Math.floor((current.day - 1) / DAYS_PER_YEAR) + 1;
  const ySel = el('select', 'select');
  ySel.setAttribute('aria-label', `${label}: year`);
  for (const y of years) ySel.append(new Option(`Year ${y}`, String(y), false, y === year));
  const dSel = el('select', 'select');
  dSel.setAttribute('aria-label', `${label}: day`);
  for (const d of days.filter((r) => Math.floor((r.day - 1) / DAYS_PER_YEAR) + 1 === year)) dSel.append(new Option(`Day ${((d.day - 1) % DAYS_PER_YEAR) + 1}${d.snap ? ' ·' : ''}`, String(d.day), false, d.day === current.day));
  ySel.addEventListener('change', () => {
    const inYear = days.filter((r) => Math.floor((r.day - 1) / DAYS_PER_YEAR) + 1 === Number(ySel.value));
    onPick(inYear[inYear.length - 1].day);
  });
  dSel.addEventListener('change', () => onPick(Number(dSel.value)));
  return el('div', 'picker', el('span', 'label', label), ySel, dSel);
}

function viewDay(main: HTMLElement): void {
  const i = recordIndex(state.day);
  const r = days[i];
  const p = i > 0 ? days[i - 1] : null;
  const go = (k: number) => {
    state.day = k >= days.length - 1 ? null : days[Math.max(0, k)].day;
    render();
  };

  // Navigator: step, scrub, jump.
  const prevB = el('button', 'icon-btn', '◀');
  prevB.setAttribute('aria-label', 'Previous recorded day');
  prevB.disabled = i === 0;
  prevB.addEventListener('click', () => go(i - 1));
  const nextB = el('button', 'icon-btn', '▶');
  nextB.setAttribute('aria-label', 'Next recorded day');
  nextB.disabled = i === days.length - 1;
  nextB.addEventListener('click', () => go(i + 1));
  const range = el('input', 'scrub');
  range.type = 'range';
  range.min = '0';
  range.max = String(days.length - 1);
  range.value = String(i);
  range.setAttribute('aria-label', 'Recorded day');
  range.addEventListener('change', () => go(Number(range.value)));
  const latest = el('button', 'chip', 'Latest day');
  latest.disabled = i === days.length - 1;
  latest.addEventListener('click', () => go(days.length - 1));
  const cmp = el('button', 'chip', 'Compare with another day');
  cmp.addEventListener('click', () => {
    state.view = 'compare';
    state.b = r.day;
    state.a = (p ?? r).day;
    render();
  });
  main.append(
    el('div', 'day-head', el('div', '', el('div', 'label', `Era ${r.era} · record ${i + 1} of ${days.length}`), el('h1', '', dayLabel(r.tick)), el('p', 'note', `${realDate(r.at)} · ${SEASONS[r.climate.season]}${r.climate.drought ? ' · drought' : ''}`))),
    el('div', 'day-nav', prevB, range, nextB, dayPicker(r, (d) => openDay(d), 'Go to'), latest, cmp),
    yearStrip(r),
  );
  if (r.snap) main.append(el('p', 'callout', `This record comes from the snapshot saved at a run, before daily tracking began. Its births, deaths and events cover ${r.span} days, and a few measures were not being recorded yet.`));
  else if (r.partial) main.append(el('p', 'callout', 'Daily tracking began partway through this day, so its births and deaths miss the first hours.'));

  if (p && p.era !== r.era) main.append(el('p', 'callout', `Era ${r.era} began here. ${handoverNote(p, r)}`));

  const since = p ? (r.day - p.day === 1 ? 'since the day before' : `since day ${((p.day - 1) % DAYS_PER_YEAR) + 1} (${r.day - p.day} days earlier)`) : '';
  const d = (now: number, before: number | undefined, fmt: (n: number) => string, suffix = '') => (p && before !== undefined ? el('span', '', delta(now - before, fmt, suffix), ` ${since}`) : null);
  main.append(
    el(
      'div',
      'tiles',
      tile('Creatures', int(r.pop), d(r.pop, p?.pop, int)),
      tile('Kinds alive', String(r.kinds), d(r.kinds, p?.kinds, int)),
      tile(r.span > 1 ? `Born in ${r.span} days` : 'Born', int(r.births), r.span > 1 ? `${one(perDay(r, r.births))} a day` : null),
      tile(r.span > 1 ? `Died in ${r.span} days` : 'Died', int(r.deaths), r.span > 1 ? `${one(perDay(r, r.deaths))} a day` : `${int(r.kills)} killed by hunters`),
      tile('Plant cover', pct(r.veg.cover), d(r.veg.cover * 100, p ? p.veg.cover * 100 : undefined, (n) => n.toFixed(2), ' points')),
      tile('Mean land temperature', deg(r.climate.temp), d(r.climate.temp, p?.climate.temp, deg)),
    ),
  );

  // Animals
  const moved = (s: DaySpecies) => {
    const b = p?.species.find((x) => x.id === s.id);
    // An earlier, smaller map sits inside the present one: compare places, not raw coordinates.
    const off = p ? mapShift(mapSize(p), mapSize(r)) : 0;
    return b && b.pop > 0 && s.pop > 0 ? Math.hypot(s.x - b.x - off, s.y - b.y - off) : NaN;
  };
  const blocks = Math.max(1, r.land.cells / 256);
  main.append(
    section(
      'Animals',
      'Every kind alive at the end of the day. Range is the share of the land’s 16×16-cell areas holding at least one; moved is how far the centre of the population shifted.',
      table(
        ['Kind', 'Creatures', 'Change', 'Young', 'Born', 'Died', 'Energy', 'Mean age', 'Generation', 'Range', 'Moved', 'Drift'],
        r.species.map((s) => {
          const b = p?.species.find((x) => x.id === s.id);
          return [
            el('div', '', swatch(s.id, `${s.name}${s.pop === 0 ? ' †' : ''}`), el('small', '', `${s.kind} · ${DIETS[s.diet].toLowerCase()}`)),
            int(s.pop),
            b ? delta(s.pop - b.pop, int) : p ? 'new' : '',
            int(s.juv),
            int(s.births),
            int(s.deaths),
            s.pop ? pct(s.energy) : '–',
            s.pop ? `${int(s.age)} d` : '–',
            String(s.gen),
            s.range === undefined ? 'not recorded' : pct(Math.min(1, s.range / blocks)),
            Number.isFinite(moved(s)) ? `${moved(s).toFixed(1)} cells` : '–',
            s.drift.toFixed(1),
          ];
        }),
      ),
      el('div', 'pair', el('div', '', el('h3', '', 'Where they are'), whereMap(r, p)), el('div', '', el('h3', '', 'Traits of a kind (average genes, 0–100)'), traitBoard(r, p))),
    ),
  );

  // Deaths, food chain
  const causeRows = Object.entries(r.causes).sort((a, b) => b[1] - a[1]);
  main.append(
    section(
      'Life, death and the food chain',
      null,
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', r.span > 1 ? `How they died over ${r.span} days` : 'How they died'), causeRows.length ? el('div', 'bars', ...causeRows.map(([c, n]) => el('div', 'bar-row', el('span', '', cap(c)), hbar(n / Math.max(1, r.deaths), HUES[index.deathCauses.indexOf(c) % HUES.length]), el('b', '', int(n))))) : el('p', 'note', 'No creature died.')),
        el('div', '', el('h3', '', 'Creatures by what they eat'), el('div', 'bars', ...DIETS.map((name, k) => el('div', 'bar-row', el('span', '', name), hbar(r.diet[k] / Math.max(1, r.pop), [HUES[5], HUES[3], HUES[7]][k]), el('b', '', int(r.diet[k])))))),
      ),
      el('div', 'kvs', kv('Copying errors in newborns', int(r.mutations)), kv('Hybrid births', int(r.hybrids)), ...(r.arrived ? [kv('Washed ashore', int(r.arrived))] : []), kv('Kills by hunters', int(r.kills)), kv('Diversity (Shannon)', r.diversity.toFixed(2)), kv('Kinds that arose', r.arose.length ? r.arose.map(nameOf).join(', ') : 'none'), kv('Kinds that died out', r.lost.length ? r.lost.map(nameOf).join(', ') : 'none')),
    ),
  );

  // Plants, climate, resources
  const opt = (n: number | undefined, fmt: (n: number) => string) => (n === undefined ? 'not recorded' : fmt(n));
  main.append(
    section(
      'Plants, climate and resources',
      null,
      el(
        'div',
        'kvs',
        kv('Plant cover', pct(r.veg.cover)),
        kv('Mean plant biomass', `${one(r.veg.biomass)} of 255`),
        kv('Lush growth', opt(r.veg.lush, (n) => pct(landShare(r, n)))),
        kv('Bare ground', opt(r.veg.bare, (n) => pct(landShare(r, n)))),
        kv('Season', SEASONS[r.climate.season]),
        kv('Mean land temperature', deg(r.climate.temp)),
        kv('Drought', r.climate.drought ? 'yes' : 'no'),
        kv('Storms under way', int(r.climate.storms)),
        kv('Fires under way', `${int(r.climate.fires)} (${int(r.climate.burning)} cells burning)`),
        kv('Soil moisture', `${one(r.res.moisture)} of 255`),
        kv('Soil quality', `${one(r.res.soil)} of 255`),
        kv('Fresh water', `${int(r.res.freshwater)} cells`),
        kv('Carrion lying on the land', opt(r.res.carrion, int)),
        kv('Volcano pressure', opt(r.land.pressure, one)),
        kv('Eruptions so far', opt(r.land.eruptions, int)),
        kv('Land', `${int(r.land.cells)} cells`),
      ),
    ),
  );

  // Land
  const total = sum(r.land.biomes);
  const biomeRows = index.biomes.map((b, k) => ({ b, n: r.land.biomes[k], was: p?.land.biomes[k] })).filter((x) => x.n > 0 || (x.was ?? 0) > 0).sort((a, b) => b.n - a.n);
  main.append(section('The land, by kind of country', 'Cells of the whole map, sea included.', table(['Country', 'Cells', 'Share of the map', p ? `Change ${since}` : ''], biomeRows.map((x) => [x.b, int(x.n), pct(x.n / total), x.was === undefined ? '' : delta(x.n - x.was, int, ' cells')]))));

  // Events
  const ev = el('ul', 'events');
  for (const e of r.events) ev.append(el('li', '', el('span', 'turn-icon', ICONS[e.type] ?? '•'), e.title));
  main.append(section(r.span > 1 ? `What happened in these ${r.span} days` : 'What happened that day', null, r.events.length ? ev : el('p', 'note', 'Nothing out of the ordinary was noted.')));
}
/** The two records either side of the change of map between two days. */
const handover = (a: Rec, b: Rec): [Rec, Rec] => {
  const i = days.findIndex((r) => r.day > a.day && r.era !== a.era && r.day <= b.day);
  return i > 0 ? [days[i - 1], days[i]] : [a, b];
};
/** What the change of map did to the figures. */
const handoverNote = (a: Rec, b: Rec) => {
  const added = b.land.cells - a.land.cells;
  return `The same animals, plants and land carried on, on a map ${mapNote(a, b)}. ` + (added > 0 ? `It came with ${int(added)} cells of young, mostly bare coast, so plant cover and other shares of the land shifted at once.` : 'Only the count of open sea is not comparable.');
};
const mapNote = (a: Rec, b: Rec) => {
  const [from, to] = [mapSize(a), mapSize(b)];
  return from && to ? `${int(to)} cells across instead of ${int(from)}` : 'of a different size';
};
const kv = (k: string, v: string) => el('div', 'kv-row', el('span', '', k), el('b', '', v));

/** One year as a strip of days, coloured by the day's change in population. Click a day to open it. */
function yearStrip(current: Rec): HTMLElement {
  const year = Math.floor((current.day - 1) / DAYS_PER_YEAR) + 1;
  const inYear = new Map(days.filter((d) => Math.floor((d.day - 1) / DAYS_PER_YEAR) + 1 === year).map((d) => [d.day, d]));
  const change = (d: Rec) => {
    const k = days.indexOf(d);
    return k > 0 ? (d.pop - days[k - 1].pop) / Math.max(1, d.day - days[k - 1].day) : 0;
  };
  const big = Math.max(1, ...[...inYear.values()].map((d) => Math.abs(change(d))));
  const strip = el('div', 'strip');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', `Year ${year}, day by day`);
  for (let n = 1; n <= DAYS_PER_YEAR; n++) {
    const day = (year - 1) * DAYS_PER_YEAR + n;
    const d = inYear.get(day);
    const cell = el('button', `strip-cell${d ? '' : ' none'}${day === current.day ? ' on' : ''}`);
    if (d) {
      const c = change(d);
      // Two hues around a neutral middle: blue for growth, orange for decline.
      const strength = Math.min(1, Math.abs(c) / big);
      cell.style.background = Math.abs(c) < 1e-9 ? '#3a4450' : `color-mix(in srgb, ${c > 0 ? HUES[0] : HUES[1]} ${Math.round(25 + strength * 75)}%, #3a4450)`;
      cell.title = `${dayLabel(d.tick)}: ${int(d.pop)} creatures (${c >= 0 ? '+' : '−'}${one(Math.abs(c))} a day)`;
      cell.addEventListener('click', () => openDay(day));
    } else {
      cell.disabled = true;
      cell.title = `Year ${year}, Day ${n}: no record`;
    }
    cell.setAttribute('aria-label', cell.title);
    strip.append(cell);
  }
  const key = (color: string, text: string) => {
    const i = el('i', 'dotkey');
    i.style.background = color;
    return el('span', 'kind-name', i, text);
  };
  return el('div', 'strip-wrap', el('div', 'strip-head', el('span', 'label', `Year ${year}, day by day`), el('span', 'strip-key', key(HUES[0], 'population grew'), key(HUES[1], 'population fell'), key('transparent', 'no record'))), strip);
}

/** Where each kind's population is centred, on that day's picture of the island when there is one. */
function whereMap(r: Rec, p: Rec | null): HTMLElement {
  const size = mapSize(r);
  const off = p ? mapShift(mapSize(p), size) : 0;
  if (!size) return el('p', 'note', 'The map size of this island was not recorded.');
  const date = new Date(r.at).toISOString().slice(0, 10);
  const pic = pictures.filter((d) => d.image && d.date <= date && (d.era ?? 1) === r.era).pop();
  const box = el('div', 'where');
  if (pic?.image) {
    const img = el('img');
    img.src = DATA + pic.image;
    img.alt = '';
    img.loading = 'lazy';
    // The day's picture may show a wider sea than this record's map, or a narrower one: line the two up by their middles.
    img.addEventListener('load', () => {
      const wide = img.naturalWidth / size;
      if (wide === 1) return;
      img.style.position = 'absolute';
      img.style.left = img.style.top = `${((1 - wide) / 2) * 100}%`;
      img.style.width = img.style.height = `${wide * 100}%`;
      img.style.maxWidth = 'none';
    });
    box.append(img);
  }
  for (const s of r.species) {
    if (s.pop === 0) continue;
    const was = p?.species.find((x) => x.id === s.id && x.pop > 0);
    const b = was && { x: was.x + off, y: was.y + off };
    if (b && (b.x !== s.x || b.y !== s.y)) {
      const trail = el('i', 'trail');
      const dx = ((s.x - b.x) / size) * 100;
      const dy = ((s.y - b.y) / size) * 100;
      trail.style.left = `${(b.x / size) * 100}%`;
      trail.style.top = `${(b.y / size) * 100}%`;
      trail.style.width = `${Math.hypot(dx, dy)}%`;
      trail.style.transform = `rotate(${Math.atan2(dy, dx)}rad)`;
      trail.style.background = colorOf(s.id);
      box.append(trail);
    }
    const m = el('i', 'marker');
    m.style.left = `${(s.x / size) * 100}%`;
    m.style.top = `${(s.y / size) * 100}%`;
    m.style.background = colorOf(s.id);
    m.title = `${s.name}: ${int(s.pop)} creatures, centred at ${s.x}, ${s.y}`;
    box.append(m);
  }
  return el('div', '', box, el('p', 'note', `${pic?.image ? `Picture of ${pic.date}. ` : ''}Each dot is the centre of a kind’s population${p ? '; a tail shows where it was at the previous record' : ''}.`), el('div', 'st-legend', ...r.species.filter((s) => s.pop > 0).map((s) => swatch(s.id, s.name))));
}

function traitBoard(r: DayRecord, p: DayRecord | null): HTMLElement {
  const living = r.species.filter((s) => s.pop > 0 && s.genes.length);
  if (!living.length) return el('p', 'note', 'No kind is alive.');
  const wrap = el('div');
  const draw = () => {
    const s = living.find((x) => x.id === state.kind) ?? living.slice().sort((a, b) => b.pop - a.pop)[0];
    const b = p?.species.find((x) => x.id === s.id && x.genes.length);
    const chips = el('div', 'chips wrap');
    for (const k of living) {
      const c = el('button', `chip${k.id === s.id ? ' on' : ''}`, k.name);
      c.addEventListener('click', () => {
        state.kind = k.id;
        draw();
      });
      chips.append(c);
    }
    const board = el('div', 'bars tight');
    for (const g of [...TRAITS, ...planGenes(s.genes)]) {
      if (s.genes[g] === undefined) continue;
      const v = s.genes[g] / 2.55;
      const ch = b ? (s.genes[g] - (b.genes[g] ?? 0)) / 2.55 : 0;
      board.append(el('div', 'bar-row', el('span', '', GENE_NAMES[g]), hbar(v / 100, colorOf(s.id)), el('b', '', `${v.toFixed(0)}${Math.abs(ch) >= 0.5 ? ` (${ch > 0 ? '+' : '−'}${Math.abs(ch).toFixed(0)})` : ''}`)));
    }
    wrap.replaceChildren(chips, board);
  };
  draw();
  return wrap;
}

// ---------------------------------------------------------------- compare ---
function viewCompare(main: HTMLElement): void {
  const ia = recordIndex(state.a ?? days[Math.max(0, days.length - 1 - DAYS_PER_YEAR)].day);
  const ib = recordIndex(state.b);
  const [lo, hi] = ia <= ib ? [ia, ib] : [ib, ia];
  const A = days[lo];
  const B = days[hi];
  const set = (a: number, b: number) => {
    state.a = a;
    state.b = b;
    render();
  };
  const presets = el('div', 'chips wrap');
  const latest = days[days.length - 1];
  for (const [label, a, b] of [
    ['First record to latest', days[0].day, latest.day],
    ['The last 100 days', days[recordIndex(latest.day - DAYS_PER_YEAR)].day, latest.day],
    ['The last 10 days', days[recordIndex(latest.day - 10)].day, latest.day],
    ['The latest day and the one before', days[Math.max(0, days.length - 2)].day, latest.day],
  ] as const) {
    const c = el('button', `chip${A.day === a && B.day === b ? ' on' : ''}`, label);
    c.addEventListener('click', () => set(a, b));
    presets.append(c);
  }
  main.append(
    el('div', 'day-head', el('div', '', el('div', 'label', `${eraNames(A.era === B.era ? [A.era] : [A.era, B.era])} · ${int(B.day - A.day)} days apart`), el('h1', '', `${dayLabel(A.tick)} → ${dayLabel(B.tick)}`))),
    el('div', 'day-nav', dayPicker(A, (d) => set(d, B.day), 'From'), dayPicker(B, (d) => set(A.day, d), 'To')),
    presets,
  );
  if (A === B) {
    main.append(el('p', 'callout', 'Both sides are the same day. Choose two different days to compare.'));
    return;
  }

  if (A.era !== B.era) main.append(el('p', 'callout', `Era ${B.era} began in between. ${handoverNote(...handover(A, B))}`));
  const between = days.slice(lo + 1, hi + 1);
  main.append(
    el(
      'div',
      'tiles',
      tile('Creatures', `${int(A.pop)} → ${int(B.pop)}`, delta(B.pop - A.pop, int)),
      tile('Kinds alive', `${A.kinds} → ${B.kinds}`, delta(B.kinds - A.kinds, int)),
      tile('Born in between', int(sum(between.map((d) => d.births))), `${one(sum(between.map((d) => d.births)) / Math.max(1, B.day - A.day))} a day`),
      tile('Died in between', int(sum(between.map((d) => d.deaths))), `${one(sum(between.map((d) => d.deaths)) / Math.max(1, B.day - A.day))} a day`),
      tile('Kinds arose / died out', `${sum(between.map((d) => d.arose.length))} / ${sum(between.map((d) => d.lost.length))}`, null),
      tile('Plant cover', `${pct(A.veg.cover)} → ${pct(B.veg.cover)}`, delta((B.veg.cover - A.veg.cover) * 100, (n) => n.toFixed(1), ' points')),
    ),
  );

  const row = (label: string, a: number | undefined, b: number | undefined, fmt: (n: number) => string, points = false): Kid[] => {
    if (a === undefined || b === undefined || Number.isNaN(a) || Number.isNaN(b)) return [label, a === undefined || Number.isNaN(a) ? 'not recorded' : fmt(a), b === undefined || Number.isNaN(b) ? 'not recorded' : fmt(b), '', ''];
    return [label, fmt(a), fmt(b), points ? delta((b - a) * 100, (n) => n.toFixed(1), ' points') : delta(b - a, fmt), points || fmt === deg || a === 0 || a === b ? '' : `${b >= a ? '+' : '−'}${Math.abs(((b - a) / Math.abs(a)) * 100).toFixed(0)}%`];
  };
  const head = ['', dayLabel(A.tick), dayLabel(B.tick), 'Change', ''];
  main.append(
    section(
      'Side by side',
      null,
      table(head, [
        row('Creatures', A.pop, B.pop, int),
        row('Kinds alive', A.kinds, B.kinds, int),
        row('Births per day', perDay(A, A.births), perDay(B, B.births), one),
        row('Deaths per day', perDay(A, A.deaths), perDay(B, B.deaths), one),
        row('Plant-eaters', A.diet[0], B.diet[0], int),
        row('Mixed feeders', A.diet[1], B.diet[1], int),
        row('Meat-eaters', A.diet[2], B.diet[2], int),
        row('Diversity (Shannon)', A.diversity, B.diversity, (n) => n.toFixed(2)),
        row('Plant cover', A.veg.cover, B.veg.cover, pct, true),
        row('Lush growth', landShare(A, A.veg.lush), landShare(B, B.veg.lush), pct, true),
        row('Bare ground', landShare(A, A.veg.bare), landShare(B, B.veg.bare), pct, true),
        row('Mean plant biomass (0–255)', A.veg.biomass, B.veg.biomass, one),
        row('Soil moisture (0–255)', A.res.moisture, B.res.moisture, one),
        row('Soil quality (0–255)', A.res.soil, B.res.soil, one),
        row('Carrion on the land', A.res.carrion, B.res.carrion, int),
        row('Mean land temperature', A.climate.temp, B.climate.temp, deg),
        row('Storms under way', A.climate.storms, B.climate.storms, int),
        row('Fires under way', A.climate.fires, B.climate.fires, int),
        row('Eruptions so far', A.land.eruptions, B.land.eruptions, int),
        row('Land cells', A.land.cells, B.land.cells, int),
      ]),
    ),
  );

  // Kinds
  const ids = [...new Set([...A.species, ...B.species].map((s) => s.id))];
  const big = Math.max(1, ...ids.map((id) => Math.max(A.species.find((s) => s.id === id)?.pop ?? 0, B.species.find((s) => s.id === id)?.pop ?? 0)));
  const dumb = el('div', 'dumbbells');
  for (const id of ids) {
    const a = A.species.find((s) => s.id === id)?.pop ?? 0;
    const b = B.species.find((s) => s.id === id)?.pop ?? 0;
    const track = el('div', 'track');
    const link = el('i', 'link');
    link.style.left = `${(Math.min(a, b) / big) * 100}%`;
    link.style.width = `${(Math.abs(b - a) / big) * 100}%`;
    link.style.background = colorOf(id);
    const d0 = el('i', 'dot then');
    d0.style.left = `${(a / big) * 100}%`;
    const d1 = el('i', 'dot now');
    d1.style.left = `${(b / big) * 100}%`;
    d1.style.background = colorOf(id);
    track.append(link, d0, d1);
    const note = a === 0 ? 'new' : b === 0 ? 'died out' : `${b >= a ? '+' : '−'}${Math.abs(((b - a) / a) * 100).toFixed(0)}%`;
    dumb.append(el('div', 'dumb-row', swatch(id, nameOf(id)), track, el('b', '', `${int(a)} → ${int(b)}`), el('em', '', note)));
  }
  main.append(section('Each kind, then and now', 'The hollow dot is the earlier day, the filled dot the later one.', dumb));

  // Traits
  const both = B.species.filter((s) => s.pop > 0 && s.genes.length && A.species.some((x) => x.id === s.id && x.genes.length));
  if (both.length) {
    const rows: Kid[][] = [];
    for (const s of both) {
      const a = A.species.find((x) => x.id === s.id)!;
      const moves = [...TRAITS, ...PLAN_GENES.map((p) => p.gene)].filter((g) => s.genes[g] !== undefined).map((g) => ({ g, d: (s.genes[g] - (a.genes[g] ?? 0)) / 2.55 })).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).filter((m) => Math.abs(m.d) >= 0.5).slice(0, 4);
      rows.push([swatch(s.id, s.name), `${a.gen} → ${s.gen}`, `${a.drift.toFixed(1)} → ${s.drift.toFixed(1)}`, moves.length ? moves.map((m) => `${GENE_NAMES[m.g]} ${m.d > 0 ? '+' : '−'}${Math.abs(m.d).toFixed(0)}`).join(', ') : 'no trait moved by a point']);
    }
    main.append(section('How each kind evolved in between', 'Average genes on a scale of 100; only the traits that moved most are listed.', table(['Kind', 'Generation', 'Drift from founders', 'Largest trait changes'], rows, 'wide-last')));
  }

  // Land
  const tot = (r: DayRecord) => sum(r.land.biomes);
  const biomes = index.biomes.map((b, k) => ({ b, a: A.land.biomes[k], n: B.land.biomes[k] })).filter((x) => x.a !== x.n).sort((x, y) => Math.abs(y.n - y.a) - Math.abs(x.n - x.a));
  main.append(section('How the land changed', null, biomes.length ? table(['Country', dayLabel(A.tick), dayLabel(B.tick), 'Change'], biomes.map((x) => [x.b, pct(x.a / tot(A)), pct(x.n / tot(B)), delta(x.n - x.a, int, ' cells')])) : el('p', 'note', 'No kind of country gained or lost a single cell.')));

  // Events in between
  const notable = between.flatMap((d) => d.events.filter((e) => e.sig >= 3).map((e) => ({ e, d }))).slice(-30).reverse();
  if (notable.length) {
    const ev = el('ul', 'events');
    for (const { e, d } of notable) {
      const b = el('button', 'event-link', el('span', 'turn-icon', ICONS[e.type] ?? '•'), el('span', '', e.title, el('small', '', ` · ${dayLabel(d.tick)}`)));
      b.addEventListener('click', () => openDay(d.day));
      ev.append(el('li', '', b));
    }
    main.append(section('Notable events in between', 'Most recent first. Choose one to open its day.', ev));
  }
}

// ------------------------------------------------------------------ shell ---
function render(): void {
  writeHash();
  hideTip();
  const main = $('hi-main');
  main.replaceChildren();
  for (const b of $('hi-views').querySelectorAll('button')) {
    const on = b.dataset.view === state.view;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  }
  const groups = allIslands();
  const eraBox = $('hi-eras');
  eraBox.replaceChildren();
  if (groups.length > 1) {
    for (const g of groups) {
      const on = g.includes(state.era);
      const b = el('button', `chip${on ? ' on' : ''}`, islandLabel(g, g.includes(index.era)));
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', async () => {
        state.era = g[g.length - 1];
        state.day = state.a = state.b = state.kind = null;
        extraYears = 0;
        await loadEra();
        render();
      });
      eraBox.append(b);
    }
  }
  const newest = index.years[index.years.length - 1].end;
  $('hi-world-date').textContent = dayLabel(newest.tick);
  $('hi-sync').textContent = `Last day recorded ${new Date(index.updatedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  if (!days.length) {
    main.append(el('p', 'page-loading', 'No day has been recorded for this island yet. The first appear after the next run.'));
    return;
  }
  if (state.view === 'overview') viewOverview(main);
  else if (state.view === 'day') viewDay(main);
  else viewCompare(main);
}

async function refresh(): Promise<boolean> {
  const next = await getJson<Index>('history/index.json');
  const changed = !index || next.updatedAt !== index.updatedAt || next.lastTick !== index.lastTick;
  index = next;
  return changed;
}

async function start(): Promise<void> {
  try {
    await refresh();
    pictures = await getJson<Picture[]>('days.json').catch(() => []);
    pictures.sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    $('hi-loading').textContent = 'The daily records could not be read. They are published with each run; try again shortly.';
    return;
  }
  if (!index.years.length) {
    $('hi-loading').textContent = 'No day has been recorded yet. The first appear after the next run.';
    return;
  }
  state.era = index.era;
  readHash();
  if (!index.years.some((y) => y.era === state.era)) state.era = index.era;
  await loadEra();
  render();
  for (const b of $('hi-views').querySelectorAll('button')) {
    b.addEventListener('click', () => {
      state.view = b.dataset.view as typeof state.view;
      render();
    });
  }
  window.addEventListener('hashchange', async () => {
    const era = state.era;
    readHash();
    if (era !== state.era) await loadEra();
    render();
  });
  // New days are filed by each run: pick them up without a reload.
  const check = async () => {
    if (document.hidden) return;
    try {
      const before = index.lastDay;
      if (!(await refresh())) return;
      await loadEra();
      render();
      const added = index.lastDay - before;
      const toast = $('hi-toast');
      toast.textContent = added > 0 ? `${int(added)} new day${added === 1 ? '' : 's'} recorded, up to ${dayLabel(index.lastTick)}.` : 'The records were updated.';
      toast.hidden = false;
      window.setTimeout(() => (toast.hidden = true), 8000);
    } catch {
      /* offline or mid-deploy: try again next time */
    }
  };
  window.setInterval(() => void check(), 120_000);
  document.addEventListener('visibilitychange', () => void check());
}

showCurrentPage();
void start();
