/**
 * Observatory: the island as a field station would write it up.
 *
 *   Ecosystem     who eats whom, how varied and how steady life is, what animals die of
 *   Societies     groups, leaders, friendships and rivalries
 *   Culture       techniques: who found each, how it spread, who holds it now
 *   Migration     movements between regions, on a map
 *   Environment   plants, water, soil, habitats and animals as maps
 *   Causes        events that grew out of the life of the island, with what led to them
 *   Statistics    the whole record, year by year
 *   Validation    the experiments run on the simulation, and what they measured
 *
 * Everything is counted by the simulation itself (data/observatory.json) or read
 * from the permanent records. Where nothing has been recorded the page says so.
 */
import './style.css';
import './pages.css';
import './observatory.css';
import { BIOMES, DAYS_PER_YEAR, DEATH_NAMES, Gene, SAMPLE_DAYS, TECHNIQUES, TICKS_PER_DAY, TICKS_PER_YEAR, dayLabel, type Craft, type DayRecord, type Watch } from '@genesis/engine';
import { HUES, OTHER, el, hideTip, showTip, svg, timeChart, type Chart, type ChartSpec, type Kid, type Series } from './charts.ts';
import { restoreScroll, watchWorld } from './live.ts';
import { portraitSvg } from './portrait.ts';
import { DATA, EVENT_ICONS, getJson, islands, showCurrentPage } from './records.ts';

// ------------------------------------------------------------------ data ---
type Link = [hunter: number, prey: number, kills: number];
type Flow = [from: number, to: number, kind: number, n: number];
/** Written by apps/runner/src/site-extras.ts (ObservatoryFile). */
interface CustomRow { name: string; what: string; parent: string | null; depth: number; firstTick: number; species: number; holders: number; peak: number; taught: number; by: [number, number][]; lostTick: number | null }
interface Observed {
  /** Absent in files written before the odds could drift. */
  wild?: { odds: [string, string, number][]; links: [string, string, number][] } | null;
  customs?: { invented: number; changed: number; keepers: number; live: CustomRow[]; past: CustomRow[] };
  instincts?: { names: string[]; all: number[]; kinds: [number, number[]][] } | null;
  tick: number;
  size: number;
  causes: string[];
  columns: string[];
  readings: [number, number[][]][];
  crafts: Craft[];
  webTick: number;
  web: { links: Link[]; total: number };
  lastWeb: { links: Link[]; total: number };
  flowCells: number;
  flowSide: number;
  flows: { rows: Flow[]; total: number };
  lastFlows: { rows: Flow[]; total: number };
  regions: Record<number, string>;
  societies: Watch['societies'];
  land: Watch['land'];
  minds: { kinds: number[][]; leaders: { id: number; species: number; followers: number; x: number; y: number; where: string }[] } | null;
  acts: [string, number][];
  maps: { side: number; biomes: string[]; habitat: string; vegetation: string; moisture: string; soil: string; animals: string };
}
interface Kind {
  id: number;
  name: string;
  founder: number[];
  genes: number[] | null;
  population: number;
  extinctTick: number | null;
  kind: string;
  plan: string[];
}
interface EventFile {
  id: number;
  simTick: number;
  type: string;
  significance: number;
  title: string;
  detail: Record<string, unknown> | null;
  refKind: string | null;
  refId: number | null;
}
interface YearEntry {
  era: number;
  year: number;
  file: string;
  records: number;
  first: number;
  last: number;
  births: number;
  deaths: number;
  causes?: Record<string, number>;
  mutations?: number;
  arose: number;
  lost: number;
  popMin: number;
  popMax: number;
  end: DayRecord;
}
interface Index {
  updatedAt: number;
  years: YearEntry[];
}
interface Picture {
  date: string;
  image: string | null;
}
interface Validation {
  generatedAt: number | string;
  tests: { id: string; title: string; question: string; method: string; outcome: string; findings: string[]; measures: { label: string; value: string }[] }[];
}

/** Years of daily records read for the recent charts. */
const YEARS_READ = 3;
/** Days the ecosystem charts and the stability figures cover. */
const RECENT = 200;
const EMERGENT: Record<string, string> = {
  discovery: 'Discoveries', tradition: 'Traditions', custom: 'New customs', lost_craft: 'Lost techniques', anomaly: 'Anomalies', collapse: 'Population collapses', explosion: 'Population explosions', migration: 'Migrations',
  invasion: 'Invasions', local_extinction: 'Local extinctions', food_web: 'Food web shifts', habitat: 'Habitat change', war: 'Wars',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const int = (n: number) => Math.round(n).toLocaleString();
const pct = (n: number, d = 0) => `${(n * 100).toFixed(d)}%`;
const one = (n: number) => (Math.abs(n) >= 100 ? int(n) : n.toFixed(1));
const two = (n: number) => n.toFixed(2);
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const plural = (n: number, a: string, b = `${a}s`) => `${int(n)} ${Math.round(n) === 1 ? a : b}`;
const day = (tick: number) => dayLabel(Math.max(1, tick)).replace(/ \(.*/, '');
const perDay = (r: DayRecord, n: number) => n / Math.max(1, r.span);

let obs: Observed | null = null;
const byId = new Map<number, Kind>();
let living: Kind[] = [];
let events: EventFile[] = [];
let index: Index | null = null;
let pictures: Picture[] = [];
let validation: Validation | null = null;
/** The latest daily records, oldest first. */
let days: DayRecord[] = [];
const colours = new Map<number, string>();

const nameOf = (id: number) => byId.get(id)?.name ?? `kind ${id}`;
const colourOf = (id: number) => colours.get(id) ?? OTHER;
const looks = (id: number) => byId.get(id)?.genes ?? byId.get(id)?.founder ?? [];
/** 0 plant-eater, 1 plants and meat, 2 meat-eater: the same lines the daily record draws. */
const dietOf = (id: number) => {
  const d = (looks(id)[Gene.Diet] ?? 0) / 255;
  return d < 0.25 ? 0 : d < 0.6 ? 1 : 2;
};

// --------------------------------------------------------------- helpers ---
function tile(k: string, v: string, d: Kid = null): HTMLElement {
  return el('div', 'tile', el('div', 'k', k), el('div', 'v', v), d ? el('div', 'd', d) : null);
}
/** Replace what a box holds, leaving out whatever does not apply. */
const fill = (box: HTMLElement, ...kids: Kid[]) => box.replaceChildren(...kids.filter((k): k is Node | string => !!k));
const SECTIONS: { id: string; label: string; build: () => HTMLElement }[] = [
  { id: 'ecosystem', label: 'Ecosystem', build: ecosystem },
  { id: 'societies', label: 'Societies', build: societies },
  { id: 'culture', label: 'Culture', build: culture },
  { id: 'instincts', label: 'Instincts', build: instinctSection },
  { id: 'migration', label: 'Migration', build: migration },
  { id: 'environment', label: 'Environment', build: environment },
  { id: 'chance', label: 'Chance', build: chance },
  { id: 'causes', label: 'Causes', build: causes },
  { id: 'statistics', label: 'Statistics', build: statistics },
  { id: 'validation', label: 'Validation', build: validationSection },
];
function section(id: string, title: string, note: Kid, ...body: Kid[]): HTMLElement {
  const s = el('section', 'card-section ob-section', el('h2', '', title), note ? el('p', 'note', note) : null, ...body);
  s.id = id;
  return s;
}
/** What to show where there is nothing yet: that there is nothing, and what would appear. */
function empty(will: string, lead = 'Nothing recorded yet.'): HTMLElement {
  return el('p', 'note ob-empty', el('b', '', lead), ` ${will}`);
}
function table(head: string[], rows: Kid[][], cls = ''): HTMLElement {
  const body = el('tbody');
  for (const r of rows) body.append(el('tr', '', ...r.map((c, k) => el('td', k ? 'num' : '', c))));
  return el('div', 'table-wrap', el('table', `data-table ${cls}`, el('thead', '', el('tr', '', ...head.map((h, k) => el('th', k ? 'num' : '', h)))), body));
}
function kindName(id: number, small?: string): HTMLElement {
  const pic = el('span', 'ob-mini', portraitSvg(looks(id)));
  return el('span', 'kind-name', pic, el('span', '', nameOf(id), small ? el('small', '', small) : null));
}
function key(colour: string, text: string): HTMLElement {
  const i = el('i', 'box');
  i.style.background = colour;
  return el('span', 'st-key', i, text);
}
/** A row of choices, one of which is on. */
function choice<T extends string>(label: string, options: [T, string][], on: T, pick: (v: T) => void): HTMLElement {
  const box = el('div', 'seg small');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', label);
  const set = (v: T) => {
    for (const b of box.querySelectorAll('button')) {
      b.classList.toggle('on', b.dataset.v === v);
      b.setAttribute('aria-pressed', String(b.dataset.v === v));
    }
  };
  for (const [v, text] of options) {
    const b = el('button', '', text);
    b.dataset.v = v;
    b.addEventListener('click', () => {
      set(v);
      pick(v);
    });
    box.append(b);
  }
  set(on);
  return box;
}
/** One bar split into parts, with the parts in words on hover. */
function splitBar(parts: { name: string; n: number; colour: string }[], label: string): HTMLElement {
  const total = Math.max(1, sum(parts.map((p) => p.n)));
  const bar = el('div', 'ob-split');
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `${label}: ${parts.filter((p) => p.n).map((p) => `${p.name} ${pct(p.n / total)}`).join(', ')}`);
  for (const p of parts) {
    if (!p.n) continue;
    const i = el('i');
    i.style.flexGrow = String(p.n);
    i.style.background = p.colour;
    bar.append(i);
  }
  bar.addEventListener('pointermove', (e) =>
    showTip(e.clientX, e.clientY, (box) => {
      box.append(el('div', 'st-tip-head', label));
      for (const p of parts.filter((q) => q.n).sort((a, b) => b.n - a.n)) {
        const i = el('i');
        i.style.background = p.colour;
        box.append(el('div', 'st-tip-row', i, el('b', '', pct(p.n / total)), el('span', '', `${p.name} (${int(p.n)})`)));
      }
    }),
  );
  bar.addEventListener('pointerleave', hideTip);
  return bar;
}
function bars(rows: { label: Kid; n: number; text?: string; colour?: string }[]): HTMLElement {
  const most = Math.max(1e-9, ...rows.map((r) => r.n));
  const box = el('div', 'ob-bars');
  for (const r of rows) {
    const fill = el('i');
    fill.style.width = `${(r.n / most) * 100}%`;
    fill.style.background = r.colour ?? HUES[0];
    box.append(el('div', 'ob-bar', el('span', '', r.label), el('div', 'ob-track', fill), el('b', '', r.text ?? int(r.n))));
  }
  return box;
}
/** Fit a drawing to its box now and whenever the box changes width. */
function fitted(box: HTMLElement, draw: (width: number) => void): void {
  let was = 0;
  new ResizeObserver(() => {
    if (box.clientWidth === was || !box.clientWidth) return;
    draw((was = box.clientWidth));
  }).observe(box);
}
const unpack = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function dayTicks(rows: DayRecord[]): { x: number; label: string }[] {
  const out: { x: number; label: string }[] = [];
  for (let d = Math.ceil(rows[0].day / 10) * 10; d <= rows[rows.length - 1].day; d += 10) {
    out.push({ x: d, label: d % DAYS_PER_YEAR ? `Day ${d % DAYS_PER_YEAR}` : `Year ${d / DAYS_PER_YEAR + 1}` });
  }
  return out;
}
type Part = Omit<ChartSpec, 'x' | 'ticks' | 'head' | 'rowLabel'>;
/** Charts over the same records, sharing one crosshair. */
function dayCharts(rows: DayRecord[]): (spec: Part) => HTMLElement {
  const group: Chart[] = [];
  const base = { x: rows.map((r) => r.day), ticks: dayTicks(rows), head: (i: number): [string, string?] => [dayLabel(rows[i].tick)], rowLabel: (i: number) => dayLabel(rows[i].tick), onHover: (i: number) => group.forEach((c) => c.mark(i)) };
  return (spec) => {
    const c = timeChart({ ...base, ...spec });
    group.push(c);
    return c.el;
  };
}
/** Charts over the readings the simulation takes of itself every SAMPLE_DAYS days, sharing one crosshair. */
function readingCharts(at: number[]): (spec: Part) => HTMLElement {
  const group: Chart[] = [];
  const step = Math.max(1, Math.ceil(at.length / 6));
  const base = { x: at.map((t) => t / TICKS_PER_DAY), ticks: at.filter((_, i) => i % step === 0).map((t) => ({ x: t / TICKS_PER_DAY, label: day(t).replace('Year ', 'Y').replace(', Day ', ' D') })), head: (i: number): [string, string?] => [dayLabel(at[i])], rowLabel: (i: number) => dayLabel(at[i]), onHover: (i: number) => group.forEach((c) => c.mark(i)) };
  return (spec) => {
    const c = timeChart({ ...base, ...spec });
    group.push(c);
    return c.el;
  };
}
const titled = (title: string, ...body: Kid[]) => el('div', '', el('h3', '', title), ...body);

// ------------------------------------------------------------- ecosystem ---
/** Spread of a run of counts around their mean: standard deviation as a share of the mean. */
function variation(xs: number[]): number {
  const mean = sum(xs) / Math.max(1, xs.length);
  return mean > 0 ? Math.sqrt(sum(xs.map((x) => (x - mean) ** 2)) / xs.length) / mean : 0;
}
const steadiness = (cv: number) => (cv < 0.05 ? 'Steady' : cv < 0.15 ? 'Shifting' : 'Unstable');

function ecosystem(): HTMLElement {
  const rows = days.slice(-RECENT);
  const last = rows[rows.length - 1];
  const pops = living.map((k) => k.population);
  const total = sum(pops);
  const h = last?.diversity ?? 0;
  const cv = variation(rows.map((r) => r.pop));
  const out: Kid[] = [];
  out.push(
    el(
      'div',
      'tiles',
      tile('Animals alive', int(total), `${plural(living.length, 'kind')}`),
      tile('Shannon diversity', last ? two(h) : '—', last ? `as varied as ${one(Math.exp(h))} equally common kinds` : 'no day recorded yet'),
      tile('Stability', last ? steadiness(cv) : '—', last ? `numbers varied by ${pct(cv, 1)} over ${plural(rows.length, 'recorded day')}` : 'no day recorded yet'),
      tile('Kills on record', obs && obs.web.total + obs.lastWeb.total ? int(obs.web.total) : 'None yet', obs && obs.web.total ? `since ${day(obs.webTick)}` : 'counted from the next runs on'),
    ),
    el('h3', '', 'Food web'),
    foodWeb(),
  );

  if (rows.length > 1) {
    const mk = dayCharts(rows);
    const line = (name: string, color: string, f: (r: DayRecord) => number): Series => ({ name, color, values: rows.map((r) => f(r) || 0) });
    out.push(el('h3', '', 'Biodiversity'), el('p', 'note', 'The Shannon index rises with the number of kinds and with how evenly animals are spread among them; 0 means a single kind.'));
    out.push(
      el('div', 'pair', titled('Shannon index', mk({ kind: 'lines', series: [line('Shannon index', HUES[6], (r) => r.diversity)], fmt: two, height: 190, zeroBased: false })), titled('Kinds alive', mk({ kind: 'lines', series: [line('Kinds alive', HUES[0], (r) => r.kinds)], fmt: (n) => n.toFixed(n % 1 ? 1 : 0), height: 190, zeroBased: false }))),
      bodyPlans(total),
    );

    const top = [...colours.keys()].filter((id) => rows.some((r) => r.species.some((s) => s.id === id)));
    const popIn = new Map(rows.map((r) => [r, new Map(r.species.map((s) => [s.id, s.pop]))]));
    const popOf = (id: number) => rows.map((r) => popIn.get(r)!.get(id) ?? 0);
    out.push(
      el('h3', '', `Population of the ${plural(top.length, 'largest kind', 'largest kinds')}`),
      mk({ kind: 'lines', series: top.map((id) => ({ name: nameOf(id), color: colourOf(id), values: popOf(id) })), fmt: int, focusable: true, height: 270 }),
      el('h3', '', 'Stability'),
      el('p', 'note', `Variation is the standard deviation of the daily count over the last ${int(rows.length)} recorded days, divided by its mean. A kind that only grows varies too: this measures change, not danger. Under 5% is called steady, under 15% shifting, anything above unstable.`),
      table(
        ['Kind', 'Now', `Change in ${int(rows[rows.length - 1].day - rows[0].day)} days`, 'Variation', 'Reading'],
        [
          ['All animals', int(last.pop), changeText(rows[0].pop, last.pop), pct(cv, 1), steadiness(cv)] as Kid[],
          ...top.map((id): Kid[] => {
            const xs = popOf(id);
            const from = xs.findIndex((n) => n > 0);
            const v = variation(xs.slice(from));
            return [kindName(id), int(xs[xs.length - 1]), from > 0 ? 'arose since' : changeText(xs[0], xs[xs.length - 1]), pct(v, 1), steadiness(v)];
          }),
        ],
      ),
      el(
        'div',
        'pair ob-gap',
        titled('Births and deaths per day', mk({ kind: 'lines', series: [line('Births', HUES[2], (r) => perDay(r, r.births)), line('Deaths', HUES[7], (r) => perDay(r, r.deaths))], fmt: int, height: 210 })),
        titled('Deaths per day, by cause', mk({ kind: 'stack', series: DEATH_NAMES.map((c, k) => ({ name: cap(c), color: HUES[k], values: rows.map((r) => perDay(r, r.causes[c] ?? 0)) })).filter((s) => s.values.some((v) => v > 0)), fmt: int, focusable: true, height: 210 })),
      ),
    );
  } else out.push(empty('Population, diversity and stability are charted once two days have been recorded.'));
  out.push(huntersAndPlants(), deathsByKind());
  return section('ecosystem', 'Ecosystem monitor', 'Who feeds on whom, how varied and how steady life is, and what animals die of.', ...out);
}
function changeText(a: number, b: number): HTMLElement {
  if (a === b) return el('span', 'delta', 'no change');
  const share = a ? ` (${b >= a ? '+' : '−'}${pct(Math.abs(b - a) / a)})` : '';
  return el('span', `delta ${b > a ? 'up' : 'down'}`, `${b > a ? '▲' : '▼'} ${int(Math.abs(b - a))}${share}`);
}

const PLANS: [string, string][] = [['', 'Walkers'], ['swimmer', 'Swimmers'], ['flyer', 'Flyers'], ['long-necked', 'Long-necked'], ['horned', 'Horned'], ['venomous', 'Venomous'], ['glowing', 'Glowing'], ['sail-backed', 'Sail-backed']];
function bodyPlans(total: number): HTMLElement {
  const rows = PLANS.map(([p, label]) => ({ label, ks: living.filter((k) => (p ? k.plan.includes(p) : !k.plan.some((q) => q === 'swimmer' || q === 'flyer'))) })).filter((r) => r.ks.length);
  const count = (ks: Kind[]) => sum(ks.map((k) => k.population));
  return el(
    'div',
    'pair',
    titled('Body plans', bars(rows.map((r) => ({ label: r.label, n: count(r.ks), text: `${int(count(r.ks))} · ${plural(r.ks.length, 'kind')}` }))), el('p', 'note', 'A kind can have more than one feature, so the bars overlap.')),
    titled(
      'What they live on',
      bars(['Plant-eaters', 'Plants and meat', 'Meat-eaters'].map((label, d) => {
        const ks = living.filter((k) => dietOf(k.id) === d);
        return { label, n: count(ks), text: `${pct(count(ks) / Math.max(1, total))} · ${plural(ks.length, 'kind')}`, colour: [HUES[5], HUES[3], HUES[7]][d] };
      })),
      el('p', 'note', 'Sorted by the average diet gene of each kind.'),
    ),
  );
}

/** Plants, animals and hunters together: whether one follows the other. */
function huntersAndPlants(): HTMLElement | null {
  const land = obs?.land ?? [];
  if (land.length < 2) return null; // the charts above already say what is still to come
  const mk = readingCharts(land.map((l) => l.tick));
  const line = (name: string, color: string, f: (l: (typeof land)[number]) => number): Series => ({ name, color, values: land.map(f) });
  return el(
    'div',
    '',
    el('h3', '', 'Plants, animals and hunters'),
    el('p', 'note', 'Each has its own scale; the times line up, so a rise in one can be followed into the next. Hunters here are single animals whose own diet gene is above 60%, whatever their kind.'),
    el(
      'div',
      'ob-three',
      titled('Mean plant growth (0–255)', mk({ kind: 'lines', series: [line('Plants', HUES[5], (l) => l.plants)], fmt: one, height: 170, zeroBased: false })),
      titled('All other animals', mk({ kind: 'lines', series: [line('Animals', HUES[0], (l) => l.alive - l.hunters)], fmt: int, height: 170, zeroBased: false })),
      titled('Hunters', mk({ kind: 'lines', series: [line('Hunters', HUES[7], (l) => l.hunters)], fmt: int, height: 170, zeroBased: false })),
    ),
  );
}

/** What each kind dies of, from its own readings. */
function deathsByKind(): HTMLElement {
  const at = obs?.columns.length ?? 0;
  const rows = (obs?.readings ?? [])
    .map(([id, rs]) => ({ id, since: rs[0]?.[0] ?? 0, n: (obs?.causes ?? []).map((_, k) => sum(rs.map((r) => r[at + k] ?? 0))) }))
    .filter((r) => sum(r.n) > 0)
    .slice(0, 12);
  const box = titled('What each kind dies of');
  if (!rows.length) {
    box.append(empty(`Every ${SAMPLE_DAYS} days the deaths of each kind are counted by cause.`));
    return box;
  }
  const parts = (n: number[]) => n.map((v, k) => ({ name: cap(obs!.causes[k]), n: v, colour: HUES[k % HUES.length] }));
  const used = obs!.causes.map((_, k) => k).filter((k) => rows.some((r) => r.n[k]));
  box.append(
    el('p', 'note', `Counted since ${day(Math.min(...rows.map((r) => r.since)) - SAMPLE_DAYS * TICKS_PER_DAY)}, for the most numerous kinds.`),
    el('div', 'st-chart', el('div', 'st-legend', ...used.map((k) => key(HUES[k % HUES.length], cap(obs!.causes[k])))), el('div', 'ob-bars bare', ...rows.map((r) => el('div', 'ob-bar', el('span', '', kindName(r.id)), splitBar(parts(r.n), nameOf(r.id)), el('b', '', int(sum(r.n))))))),
  );
  return box;
}

// -------------------------------------------------------------- food web ---
function foodWeb(): HTMLElement {
  const periods: [string, string, Observed['web'], string][] = [];
  if (obs?.web.links.length) periods.push(['now', 'This period', obs.web, `since ${day(obs.webTick)}`]);
  if (obs?.lastWeb.links.length) periods.push(['last', 'Period before', obs.lastWeb, `in the period before ${day(obs.webTick)}`]);
  if (!periods.length) return empty('Once kills are counted, this shows every hunter and its prey, with a link as thick as the number of kills.');

  const wrap = el('div', 'ob-web');
  const plot = el('div', 'ob-web-plot');
  const say = el('p', 'note ob-web-say');
  say.setAttribute('aria-live', 'polite');
  const more = el('div');
  let [, , web, when] = periods[0];
  let picked: number | null = null;
  let width = 0;

  const describe = () => {
    if (picked === null) {
      const [h, p, n] = web.links[0];
      say.replaceChildren(`${plural(web.total, 'kill')} ${when}. The busiest link: the ${nameOf(h)} took ${int(n)} ${nameOf(p)}. Choose an animal to see its links.`);
      return;
    }
    const id = picked;
    const eats = web.links.filter((l) => l[0] === id);
    const by = web.links.filter((l) => l[1] === id);
    const words = (ls: Link[], other: 0 | 1) => ls.slice(0, 5).map((l) => `${nameOf(l[other])} (${int(l[2])})`).join(', ') + (ls.length > 5 ? ` and ${ls.length - 5} more` : '');
    const base = ['Eats plants.', 'Eats plants and meat.', 'Lives on meat, fresh or dead.'][dietOf(id)];
    say.replaceChildren(el('b', '', `${nameOf(id)}: `), `${base} ${eats.length ? `Killed ${int(sum(eats.map((l) => l[2])))}: ${words(eats, 1)}.` : 'No kills counted.'} ${by.length ? `Lost ${int(sum(by.map((l) => l[2])))} to hunters: ${words(by, 0)}.` : 'Nothing hunted it.'}`);
  };

  const draw = () => {
    if (!width) return;
    const narrow = width < 620;
    const perRow = narrow ? 4 : 10;
    // The kinds that matter most to the web, up to a row of each level.
    const weight = new Map<number, number>();
    for (const [h, p, n] of web.links) for (const id of [h, p]) weight.set(id, (weight.get(id) ?? 0) + n);
    // Three levels, by what each kind did in this period: mostly the hunter, mostly the hunted, or only hunted.
    const kills = (id: number, side: 0 | 1) => sum(web.links.filter((l) => l[side] === id && l[0] !== l[1]).map((l) => l[2]));
    const role = (id: number) => (kills(id, 0) === 0 ? 0 : kills(id, 0) > kills(id, 1) ? 2 : 1);
    const levels = [2, 1, 0].map((d) => ({ name: ['Hunted, never hunting', 'Hunting, but hunted more', 'Hunting more than hunted'][d], ids: [...weight].filter(([id]) => role(id) === d).sort((a, b) => b[1] - a[1]).slice(0, narrow ? 8 : 10).map(([id]) => id) })).filter((l) => l.ids.length);
    // On a narrow screen a level takes two rows.
    const drawn = levels.flatMap((l) => (l.ids.length > perRow ? [{ name: l.name, ids: l.ids.slice(0, perRow) }, { name: '', ids: l.ids.slice(perRow) }] : [l]));
    const shown = drawn.map((l) => l.ids);
    const inWeb = new Set(shown.flat());
    const links = web.links.filter(([h, p]) => inWeb.has(h) && inWeb.has(p));
    const nodeW = narrow ? 80 : 104;
    const rowH = narrow ? 132 : 142;
    const top = 26;
    const R = 24;
    const pos = new Map<number, { x: number; y: number }>();
    const place = (l: number[], r: number) => l.forEach((id, k) => pos.set(id, { x: ((k + 0.5) / l.length) * width, y: top + r * rowH + R }));
    shown.forEach(place);
    // Set each kind near what it is linked to, so fewer links cross.
    for (let pass = 0; pass < 4; pass++) {
      shown.forEach((l, r) => {
        const pull = (id: number) => {
          let [w, x] = [0.001, pos.get(id)!.x * 0.001];
          for (const [h, p, n] of links) {
            const other = h === id ? p : p === id ? h : null;
            if (other === null || other === id || l.includes(other)) continue;
            w += Math.sqrt(n);
            x += pos.get(other)!.x * Math.sqrt(n);
          }
          return x / w;
        };
        const want = new Map(l.map((id) => [id, pull(id)]));
        l.sort((a, b) => want.get(a)! - want.get(b)!);
        place(l, r);
      });
    }
    const baseY = top + shown.length * rowH + 10;
    const H = baseY + 58;
    const root = svg('svg', { viewBox: `0 0 ${width} ${H}`, width, height: H, 'aria-hidden': 'true' });
    const base = [
      { name: 'Plants', sub: 'fed by soil and rain', x: width * 0.2 },
      { name: 'Soil', sub: 'fed by the dead', x: width * 0.5 },
      { name: 'Carrion', sub: 'the dead, until eaten', x: width * 0.8 },
    ];
    const lit = (...ids: number[]) => picked === null || ids.includes(picked);
    const faint = svg('g', { class: 'ob-web-base' });
    for (const id of inWeb) {
      const { x, y } = pos.get(id)!;
      const d = dietOf(id);
      const from = [...(d < 2 ? [base[0]] : []), ...(d > 0 ? [base[2]] : [])];
      for (const b of from) faint.append(svg('path', { d: `M${b.x},${baseY} C${b.x},${baseY - 46} ${x},${y + rowH * 0.75} ${x},${y + R}`, class: `${b.name === 'Plants' ? 'plants' : 'carrion'}${picked === id ? ' on' : ''}` }));
    }
    // The dead feed the soil, and the soil the plants.
    for (const [a, b] of [[base[2], base[1]], [base[1], base[0]]]) {
      const reach = narrow ? 44 : 78;
      const [x0, x1] = [a.x - reach, b.x + reach];
      if (x0 > x1 + 8) faint.append(svg('line', { x1: x0, x2: x1 + 5, y1: baseY + 22, y2: baseY + 22, class: 'cycle' }), svg('path', { d: `M${x1},${baseY + 22} l8,-4 v8 z`, class: 'tip' }));
    }
    const strands = svg('g');
    const most = Math.max(1, ...links.map((l) => l[2]));
    for (const [h, p, n] of links.slice().sort((a, b) => b[2] - a[2])) {
      const a = pos.get(p)!;
      const b = pos.get(h)!;
      const w = 1.2 + Math.sqrt(n / most) * (narrow ? 9 : 13);
      let d: string;
      if (h === p) d = `M${a.x - 10},${a.y - R + 6} C${a.x - 34},${a.y - R - 26} ${a.x + 34},${a.y - R - 26} ${a.x + 10},${a.y - R + 6}`;
      else if (a.y === b.y) {
        const lift = Math.min(54, 16 + Math.abs(a.x - b.x) * 0.16);
        d = `M${a.x},${a.y} C${a.x + (b.x - a.x) * 0.2},${a.y - lift - R} ${b.x - (b.x - a.x) * 0.2},${b.y - lift - R} ${b.x},${b.y}`;
      } else {
        const mid = (a.y + b.y) / 2;
        d = `M${a.x},${a.y} C${a.x},${mid} ${b.x},${mid} ${b.x},${b.y}`;
      }
      const on = lit(h, p);
      const path = svg('path', { d, 'stroke-width': w.toFixed(1), 'stroke-linecap': 'round', opacity: on ? (picked === null ? 0.5 : 0.85) : 0.07, class: 'strand' });
      path.addEventListener('pointermove', (e) => showTip(e.clientX, e.clientY, (box) => box.append(el('div', 'st-tip-head', `${nameOf(h)} → ${nameOf(p)}`), el('div', 'st-tip-sub', `${plural(n, 'kill')}, ${pct(n / web.total, 1)} of all`))));
      path.addEventListener('pointerleave', hideTip);
      strands.append(path);
    }
    root.append(faint, strands);
    const nodes = [...inWeb].map((id) => {
      const { x, y } = pos.get(id)!;
      const near = picked === null || picked === id || links.some(([h, p]) => (h === picked && p === id) || (p === picked && h === id));
      const b = el('button', `ob-node${picked === id ? ' on' : ''}${near ? '' : ' far'}`, el('span', 'ob-face', portraitSvg(looks(id))), el('b', '', nameOf(id)), el('small', '', byId.get(id)?.population ? `${int(byId.get(id)!.population)} alive` : 'died out'));
      b.style.cssText = `left:${x}px;top:${y - R}px;width:${Math.min(nodeW, width / perRow)}px;--c:${colourOf(id)}`;
      b.setAttribute('aria-pressed', String(picked === id));
      b.addEventListener('click', () => {
        picked = picked === id ? null : id;
        draw();
        [...plot.querySelectorAll<HTMLElement>('.ob-node')].find((n) => n.dataset.id === String(id))?.focus({ preventScroll: true });
      });
      b.dataset.id = String(id);
      return b;
    });
    const labels = drawn.map((l, r) => {
      const t = el('span', 'ob-level', l.name);
      t.style.top = `${top + r * rowH - 22}px`;
      return t;
    });
    const pills = base.map((b) => {
      const p = el('div', 'ob-base', el('b', '', b.name), narrow ? null : el('small', '', b.sub));
      p.style.cssText = `left:${b.x}px;top:${baseY}px`;
      return p;
    });
    plot.style.height = `${H}px`;
    plot.replaceChildren(root, ...labels, ...nodes, ...pills);
    describe();
    const hidden = web.total - sum(links.map((l) => l[2]));
    const kindsLeft = weight.size - inWeb.size;
    more.replaceChildren(
      el('p', 'note', `Food flows upwards: a link runs from the prey up to its hunter and is as thick as the kills between them. Dashed lines are plants and carrion, which are eaten but not counted meal by meal.${kindsLeft > 0 ? ` The ${plural(kindsLeft, 'kind')} with the fewest links (${pct(hidden / Math.max(1, web.total), 1)} of kills) ${kindsLeft === 1 ? 'is' : 'are'} only in the table.` : ''}`),
      allLinks(web),
    );
  };
  const tools = el('div', 'ob-tools');
  if (periods.length > 1)
    tools.append(
      choice('Which period', periods.map(([v, label]): [string, string] => [v, label]), 'now', (v) => {
        [, , web, when] = periods.find((p) => p[0] === v)!;
        picked = null;
        draw();
      }),
    );
  wrap.append(tools, plot, say, more);
  fitted(plot, (w) => {
    width = w;
    draw();
  });
  return wrap;
}
function allLinks(web: Observed['web']): HTMLElement {
  const d = el('details', 'st-table', el('summary', '', `Show all ${int(web.links.length)} links`));
  d.addEventListener('toggle', () => {
    if (d.querySelector('table')) return;
    const t = el('table', '', el('tr', '', el('th', '', 'Hunter'), el('th', '', 'Prey'), el('th', '', 'Kills'), el('th', '', 'Share')));
    for (const [h, p, n] of web.links) t.append(el('tr', '', el('td', '', nameOf(h)), el('td', '', nameOf(p)), el('td', '', int(n)), el('td', '', pct(n / web.total, 1))));
    d.append(el('div', 'st-table-scroll', t));
  });
  return d;
}

// ------------------------------------------------------------- societies ---
function societies(): HTMLElement {
  const past = obs?.societies ?? [];
  const s = past[past.length - 1];
  const minds = obs?.minds;
  const known = !!s && [s.groups, s.followers, s.friendships, s.rivalries, s.fights, s.treks].some((v) => v > 0);
  const leaders = minds?.leaders ?? [];
  const body: Kid[] = [];
  if (!known && !leaders.length) {
    body.push(empty('Animals choose for themselves whom to follow, befriend or fight. Groups, leaders and rivalries are listed here once they exist.'));
  }
  if (known) {
    body.push(
      el(
        'div',
        'tiles',
        tile('Groups', int(s.groups), s.largest ? `the largest has ${plural(s.largest, 'member')}` : null),
        tile('Followers', int(s.followers), 'animals keeping to a leader they chose'),
        tile('Friendships', int(s.friendships), 'strong likings, counted from each side'),
        tile('Rivalries', int(s.rivalries), 'strong dislikes, counted from each side'),
        tile('Fights', int(s.fights), `over food, rank or ground, in ${SAMPLE_DAYS} days`),
        tile('Treks', int(s.treks), `long journeys ended, in ${SAMPLE_DAYS} days`),
      ),
      el('p', 'note ob-after', `As counted on ${dayLabel(s.tick)}. The tables below are counted afresh from every living animal, so they can differ a little.`),
    );
    if (past.length > 1) {
      const mk = readingCharts(past.map((p) => p.tick));
      const line = (name: string, color: string, f: (p: (typeof past)[number]) => number): Series => ({ name, color, values: past.map(f) });
      body.push(
        el(
          'div',
          'pair',
          titled('Bonds and followers', mk({ kind: 'lines', series: [line('Followers', HUES[0], (p) => p.followers), line('Friendships', HUES[2], (p) => p.friendships), line('Rivalries', HUES[7], (p) => p.rivalries)], fmt: int, height: 200 })),
          titled(`Fights and treks in each ${SAMPLE_DAYS} days`, mk({ kind: 'lines', series: [line('Fights', HUES[1], (p) => p.fights), line('Treks', HUES[6], (p) => p.treks)], fmt: int, height: 200 })),
        ),
      );
    }
  }
  if (leaders.length) {
    body.push(
      el('h3', '', 'Leaders with the most followers'),
      table(['Leader', 'Followers', 'Where'], leaders.map((l): Kid[] => [kindName(l.species, `animal ${l.id}`), int(l.followers), cap(l.where)])),
    );
  }
  const social = (minds?.kinds ?? []).filter((k) => k[1] + k[3] + k[4] > 0).slice(0, 14);
  if (social.length) {
    body.push(
      el('h3', '', 'Social life by kind'),
      el('p', 'note', 'Friends and rivals are counted from each side, so one shared friendship counts twice. Traits are averages from 0 to 100.'),
      table(['Kind', 'Followers', 'Leaders', 'Friends', 'Rivals', 'Boldness', 'Curiosity', 'Temper', 'Warmth'], social.map((k): Kid[] => [kindName(k[0]), ...k.slice(1).map((v) => int(v))])),
    );
  }
  const acts = (obs?.acts ?? []).filter(([, n]) => n > 0);
  if (acts.length) {
    const all = sum(acts.map(([, n]) => n));
    body.push(el('h3', '', `What they were doing at ${dayLabel(Math.max(1, obs!.tick))}`), bars(acts.map(([a, n]) => ({ label: a, n, text: `${int(n)} · ${n / all < 0.0005 ? '<0.1%' : pct(n / all, n / all < 0.1 ? 1 : 0)}` }))));
  }
  return section('societies', 'Societies', 'Who keeps company with whom. No animal is assigned a group or a leader: each one comes from choices made by individuals.', ...body);
}

// --------------------------------------------------------------- culture ---
function culture(): HTMLElement {
  const crafts = new Map((obs?.crafts ?? []).map((c) => [c.tech, c]));
  const found = TECHNIQUES.filter((_, t) => crafts.has(t)).length;
  const alive = [...crafts.values()].filter((c) => c.holders > 0).length;
  const cards = el('div', 'ob-crafts', ...TECHNIQUES.map((t, k) => ({ t, c: crafts.get(k) })).sort((a, b) => (b.c?.holders ?? -1) - (a.c?.holders ?? -1)).map(({ t, c }) => craftCard(t, c)));
  return section(
    'culture',
    'Culture',
    'Techniques no animal is born with. Each one has to be worked out by trying, or learned by watching another, and is lost when its last holder dies.',
    el('p', 'ob-count', found ? `${found} of ${TECHNIQUES.length} techniques discovered, ${alive} in use today.` : `None of the ${TECHNIQUES.length} techniques has been discovered yet.`),
    cards,
    ...customs(),
  );
}
/** Habits nobody wrote down beforehand: where each came from, what it does, and who keeps it. */
function customs(): Kid[] {
  const c = obs?.customs;
  const head = el('h3', '', 'Customs');
  const note = el('p', 'note', 'Beyond the techniques above there is no list. A custom is a habit some animal fell into, and what it does is drawn by chance, for better or worse. Others copy it, now and then wrongly, and a wrong copy is a new custom.');
  if (!c || !c.live.length) return [head, note, empty('Customs appear here once an animal comes up with one.', 'No custom is being kept yet.')];
  const row = (k: string, v: Kid) => el('div', 'kv-row', el('span', '', k), el('b', '', v));
  const card = (q: CustomRow) =>
    el('article', `card ob-craft${q.lostTick !== null ? ' lost' : ''}`,
      el('div', 'ob-craft-head', el('h3', '', `The ${q.name}`), el('span', `ob-state ${q.lostTick !== null ? 'bad' : 'good'}`, q.lostTick !== null ? 'Forgotten' : plural(q.holders, 'keeper'))),
      el('p', 'note', `${cap(q.what)}.`),
      row('First kept by', `the ${nameOf(q.species)}, ${day(q.firstTick)}`),
      row('Came from', q.parent ? `a wrong copy of the ${q.parent} (${plural(q.depth, 'step')} from the first)` : 'nothing before it'),
      row('Taken up from another', `${int(q.taught)} times`),
      q.lostTick !== null ? row('Forgotten', `${day(q.lostTick)}, once ${plural(q.peak, 'keeper')}`) : null,
      q.by.length ? el('div', 'ob-holders', ...q.by.slice(0, 3).map(([id, n]) => el('div', '', kindName(id), el('b', '', int(n))))) : null,
    );
  return [
    head, note,
    el('p', 'ob-count', `${int(c.invented)} invented from nothing, ${int(c.changed)} born of a wrong copy. ${plural(c.keepers, 'animal')} keep${c.keepers === 1 ? 's' : ''} at least one today.`),
    el('div', 'ob-crafts', ...c.live.map(card)),
    ...(c.past.length ? [el('h3', '', 'Lately forgotten'), el('div', 'ob-crafts', ...c.past.map(card))] : []),
  ];
}
// ------------------------------------------------------------- instincts ---
const signed = (v: number) => (v > 0 ? `+${v}` : v < 0 ? `−${-v}` : '0');
function instinctSection(): HTMLElement {
  const note = 'How strongly each need pulls is inherited, one leaning at a time, with copying errors. Nobody decides what a good leaning is: those that get an animal killed die with it. The first kinds to have them were dealt small ones by chance, and castaways bring their own. 0 is neutral, 100 is as far as a leaning can go.';
  const q = obs?.instincts;
  if (!q) return section('instincts', 'Instincts', note, empty('Leanings are shown from the next update.'));
  const order = q.names.map((_, k) => k).sort((a, b) => Math.abs(q.all[b]) - Math.abs(q.all[a]));
  const rows = q.kinds.map(([id, v]): Kid[] => {
    const far = v.map((x, k) => [x, k]).sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).slice(0, 3);
    return [kindName(id), ...far.map(([x, k]) => `${cap(q.names[k])} ${signed(x)}`)];
  });
  return section(
    'instincts', 'Instincts', note,
    el('h3', '', 'Where the whole island has moved furthest'),
    table(['Leaning', 'Average'], order.slice(0, 8).map((k): Kid[] => [cap(q.names[k]), signed(q.all[k])])),
    el('h3', '', 'What sets each kind apart'),
    table(['Kind', 'Strongest leaning', 'Second', 'Third'], rows),
  );
}
// ---------------------------------------------------------------- chance ---
function chance(): HTMLElement {
  const note = 'No upheaval has a fixed rate. Each one’s odds take a small step every day and now and then a leap, and how strongly one upheaval brings on another drifts too. At every new island day during an update, true random numbers are mixed in, so nothing here can be worked out in advance.';
  const w = obs?.wild;
  if (!w) return section('chance', 'Chance', note, empty('The odds are shown from the next update.'));
  const times = (n: number) => (n >= 1 ? `${n.toFixed(1)}×` : `${n.toFixed(2)}×`);
  return section(
    'chance', 'Chance', note,
    el('h3', '', 'Today’s odds, against the founding'),
    bars(w.odds.map(([, name, n]) => ({ label: cap(name), n, text: times(n), colour: n >= 1 ? HUES[7] : HUES[0] }))),
    el('h3', '', 'What brings on what, these days'),
    w.links.length ? table(['Upheaval', 'Can set off', 'Chance'], w.links.map(([a, b, p]): Kid[] => [cap(a), b, pct(p)])) : empty('', 'Nothing is reliably setting off anything else just now.'),
  );
}
function craftCard(t: (typeof TECHNIQUES)[number], c: Craft | undefined): HTMLElement {
  if (!c) return el('article', 'card ob-craft none', el('div', 'ob-craft-head', el('h3', '', t.short), el('span', 'ob-state', 'Not yet discovered')), el('p', 'note', `${cap(t.name)}.`));
  const lost = c.lostTick !== null && c.holders === 0;
  const way = c.way - 128;
  const quality = Math.abs(way) < 8 ? 'ordinary' : `${Math.abs(way) > 50 ? 'much ' : ''}${way > 0 ? 'better' : 'worse'} than ordinary`;
  const row = (k: string, v: Kid) => el('div', 'kv-row', el('span', '', k), el('b', '', v));
  const total = Math.max(1, sum(c.by.map((b) => b[1])));
  return el(
    'article',
    `card ob-craft${lost ? ' lost' : ''}`,
    el('div', 'ob-craft-head', el('h3', '', t.short), el('span', `ob-state ${lost ? 'bad' : 'good'}`, lost ? 'Lost' : 'In use')),
    el('p', 'note', `${cap(t.name)}.`),
    row('First worked out by', `${nameOf(c.firstSpecies)}, animal ${c.firstId}`),
    row('When', day(c.firstTick)),
    row('Holders now', `${int(c.holders)} (most ever ${int(c.peak)})`),
    lost ? row('Lost', day(c.lostTick!)) : row('Skill of the holders', `${quality} (${Math.round((c.way / 255) * 100)} of 100)`),
    el('div', 'ob-learnt', el('span', '', `${int(c.found)} worked it out alone`), el('span', '', `${int(c.taught)} learned it from another`)),
    splitBar([{ name: 'Worked out alone', n: c.found, colour: HUES[3] }, { name: 'Learned from another', n: c.taught, colour: HUES[0] }], t.short),
    c.by.length
      ? el('div', 'ob-holders', ...c.by.slice(0, 4).map(([id, n]) => el('div', '', kindName(id), el('b', '', `${int(n)} · ${pct(n / total)}`))), c.by.length > 4 ? el('small', '', `and ${plural(c.by.length - 4, 'more kind')} with ${plural(sum(c.by.slice(4).map((b) => b[1])), 'holder')}`) : null)
      : null,
  );
}

// ------------------------------------------------------------- migration ---
const COMPASS = ['east', 'south-east', 'south', 'south-west', 'west', 'north-west', 'north', 'north-east'];
function islandPicture(): { img: HTMLImageElement; date: string } | null {
  const pic = pictures.filter((p) => p.image).pop();
  if (!pic?.image) return null;
  const img = el('img');
  img.src = DATA + pic.image;
  img.alt = '';
  img.loading = 'lazy';
  return { img, date: pic.date };
}

function migration(): HTMLElement {
  const note = `The island is divided into regions ${obs?.flowCells ?? 64} cells across, and every ${SAMPLE_DAYS} days each animal found in another region than the last time is counted.`;
  const periods = ([['now', 'This period', obs?.flows], ['last', 'Period before', obs?.lastFlows]] as const).filter((p) => p[2]?.rows.length);
  if (!obs || !periods.length) {
    const map = el('div', 'ob-map');
    const pic = islandPicture();
    if (pic) map.append(pic.img);
    return section('migration', 'Migration map', note, empty('Arrows appear on the map once two readings can be compared.'), pic ? el('div', 'ob-map-row', map) : null);
  }
  const o = obs;
  const cells = o.flowCells;
  const side = o.flowSide;
  let period: string = periods[0][0];
  let mode: 'net' | 'all' = 'net';
  let kind = 0;
  const map = el('div', 'ob-map dim');
  const pic = islandPicture();
  if (pic) map.append(pic.img);
  const overlay = el('div', 'ob-overlay');
  map.append(overlay);
  const facts = el('div', 'ob-map-side');
  const who = el('select', 'select');
  who.setAttribute('aria-label', 'Which kind');

  const centre = (r: number) => ({ x: ((r % side) + 0.5) * cells, y: (Math.floor(r / side) + 0.5) * cells });
  const flowsNow = () => periods.find((p) => p[0] === period)![2]!;
  const fillKinds = () => {
    const n = new Map<number, number>();
    for (const [, , sp, k] of flowsNow().rows) n.set(sp, (n.get(sp) ?? 0) + k);
    if (kind && !n.has(kind)) kind = 0;
    who.replaceChildren(new Option('All kinds', '0', false, kind === 0), ...[...n].sort((a, b) => b[1] - a[1]).map(([id, k]) => new Option(`${nameOf(id)} (${int(k)})`, String(id), false, id === kind)));
  };
  const draw = () => {
    const f = flowsNow();
    const rows = f.rows.filter((r) => !kind || r[2] === kind);
    const pairs = new Map<string, { a: number; b: number; n: number }>();
    for (const [a, b, , n] of rows) {
      const k = `${a}>${b}`;
      const p = pairs.get(k) ?? { a, b, n: 0 };
      p.n += n;
      pairs.set(k, p);
    }
    let list = [...pairs.values()];
    if (mode === 'net') list = list.map((p) => ({ ...p, n: p.n - (pairs.get(`${p.b}>${p.a}`)?.n ?? 0) })).filter((p) => p.n > 0);
    list.sort((p, q) => q.n - p.n);
    const shown = list.slice(0, 70);
    const most = Math.max(1, ...shown.map((p) => p.n));
    const root = svg('svg', { viewBox: `0 0 ${o.size} ${o.size}`, 'aria-hidden': 'true' });
    // Sizes are for a map 1280 cells wide; other maps scale them.
    const unit = o.size / 1280;
    for (const p of shown.slice().reverse()) {
      const a = centre(p.a);
      const b = centre(p.b);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const [ux, uy] = [(b.x - a.x) / len, (b.y - a.y) / len];
      const w = (3 + Math.sqrt(p.n / most) * 13) * unit;
      // Traffic both ways runs side by side.
      const off = mode === 'all' ? w * 0.7 + 3 * unit : 0;
      const at = (k: number, s: number) => `${(a.x + ux * k - uy * (s + off)).toFixed(1)},${(a.y + uy * k + ux * (s + off)).toFixed(1)}`;
      const head = Math.min(len * 0.45, 10 * unit + w * 1.1);
      const [s, e, h] = [len * 0.08, len * 0.94, w / 2];
      const shape = svg('polygon', { points: [at(s, -h * 0.55), at(e - head, -h * 0.7), at(e - head, -h - 6 * unit), at(e, 0), at(e - head, h + 6 * unit), at(e - head, h * 0.7), at(s, h * 0.55)].join(' '), class: 'ob-arrow', 'stroke-width': 3 * unit, opacity: (0.5 + 0.5 * Math.sqrt(p.n / most)).toFixed(2) });
      shape.addEventListener('pointermove', (ev) => showTip(ev.clientX, ev.clientY, (box) => box.append(el('div', 'st-tip-head', `${plural(p.n, 'animal')}${mode === 'net' ? ' more one way than back' : ''}`), el('div', 'st-tip-sub', `${cap(o.regions[p.a] ?? '')} to ${o.regions[p.b] ?? ''}`))));
      shape.addEventListener('pointerleave', hideTip);
      root.append(shape);
    }
    overlay.replaceChildren(root);

    // Which way they went on balance: the mean of every crossing.
    let [dx, dy, n] = [0, 0, 0];
    for (const p of pairs.values()) {
      const a = centre(p.a);
      const b = centre(p.b);
      dx += (b.x - a.x) * p.n;
      dy += (b.y - a.y) * p.n;
      n += p.n;
    }
    const drift = Math.hypot(dx, dy) / Math.max(1, n) / cells;
    const heading = COMPASS[(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8];
    const name = kind ? `The ${nameOf(kind)}` : 'The animals';
    // Neighbouring regions often share a name: add up what goes the same way in words.
    const routes = new Map<string, number>();
    for (const p of list) {
      const way = o.regions[p.a] === o.regions[p.b] ? `Within the ${o.regions[p.a]}` : `${cap(o.regions[p.a] ?? '')} to ${o.regions[p.b] ?? ''}`;
      routes.set(way, (routes.get(way) ?? 0) + p.n);
    }
    fill(
      facts,
      el('div', 'ob-fact', el('b', '', int(kind ? n : f.total)), el('span', '', `moves between regions ${kind ? 'by this kind ' : ''}${period === 'now' ? `since ${day(o.webTick)}` : `in the period before ${day(o.webTick)}`}`)),
      el('p', 'note', drift < 0.12 ? `${name} moved about without any common direction.` : `On balance ${kind ? name.replace('The', 'the') : 'the animals'} headed ${heading}. If every move had gone that way this would read 100%; it reads ${pct(Math.min(1, drift))}.`),
      el('h3', '', mode === 'net' ? 'Largest movements one way' : 'Busiest routes'),
      shown.length ? el('ol', 'ob-routes', ...[...routes].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([way, k]) => el('li', '', el('span', '', way), el('b', '', int(k))))) : el('p', 'note', 'As many went back as came.'),
      list.length > shown.length ? el('p', 'note', `The ${shown.length} largest of ${int(list.length)} are drawn.`) : null,
      kind === 0 && sum(f.rows.map((r) => r[3])) < f.total ? el('p', 'note', `${pct(1 - sum(f.rows.map((r) => r[3])) / f.total, 1)} of the moves, all small ones, are left out of the map.`) : null,
    );
  };
  who.addEventListener('change', () => {
    kind = Number(who.value);
    draw();
  });
  const tools = el('div', 'ob-tools', periods.length > 1 ? choice('Period', periods.map((p): [string, string] => [p[0], p[1]]), period, (v) => ((period = v), fillKinds(), draw())) : null, choice<'net' | 'all'>('Count', [['net', 'Net movement'], ['all', 'All moves']], mode, (v) => ((mode = v), draw())), who);
  fillKinds();
  draw();
  return section('migration', 'Migration map', `${note} Arrows grow with the number of animals.`, tools, el('div', 'ob-map-row', el('div', '', map, pic ? el('p', 'note ob-after', `Picture of ${pic.date}.`) : null), facts));
}

// ----------------------------------------------------------- environment ---
type RGB = [number, number, number];
const rgb = (h: string): RGB => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16)) as RGB;
/** One hue from dark to light for each measure. */
const RAMPS = {
  vegetation: { label: 'Vegetation', title: 'Plant growth', from: '#1c2219', to: '#a6e07c', lo: 'bare', hi: 'dense', note: 'Mean plant growth on the ground of each square, 0 to 255.' },
  moisture: { label: 'Moisture', title: 'Soil moisture', from: '#1d2026', to: '#79bdf7', lo: 'dry', hi: 'soaked', note: 'Water held in the soil, 0 to 255.' },
  soil: { label: 'Soil', title: 'Soil quality', from: '#211d19', to: '#efb25c', lo: 'poor', hi: 'rich', note: 'How fertile the soil is, 0 to 255. Ash, floods and the dead enrich it; fires and heavy use drain it.' },
  animals: { label: 'Animals', title: 'Animals', from: '#20242b', to: '#ff9d7d', lo: 'none', hi: '', note: 'Animals standing in each square at the moment of the reading.' },
} as const;
/** Habitats in the colours they have on the island, told apart further by name on hover and by choosing one in the key. */
const HABITAT: Record<string, string> = {
  Ocean: '#12293d', Lake: '#3f86b4', River: '#5aa3cf', Beach: '#e2d09c', Desert: '#d9a864', Scrubland: '#9c9a62', Grassland: '#86b04f', Forest: '#2f6e30', Taiga: '#2f6656', Rainforest: '#17814a', Wetland: '#5b8a73',
  Tundra: '#8c8f72', 'Bare rock': '#7c7770', 'Snow and ice': '#eef3f6', Savanna: '#c9b84e', Mangrove: '#3e7f63', Volcanic: '#55484d', 'Coral reef': '#e7877a', 'Alpine meadow': '#a7cf6a', Badlands: '#b4673c', Moorland: '#8f6f8a',
};
const WATERS = new Set(['Ocean', 'Lake', 'River', 'Coral reef']);

function environment(): HTMLElement {
  if (!obs) return section('environment', 'Environment map', null, empty('The maps are drawn from the next published run on.'));
  const m = obs.maps;
  const side = m.side;
  const cellsWide = obs.size / side;
  const grid = { habitat: unpack(m.habitat), vegetation: unpack(m.vegetation), moisture: unpack(m.moisture), soil: unpack(m.soil), animals: unpack(m.animals) };
  const names = m.biomes ?? BIOMES;
  const isWater = names.map((b) => WATERS.has(b));
  type View = keyof typeof grid;
  let view: View = 'vegetation';
  let only = -1;
  const canvas = el('canvas', 'ob-canvas');
  canvas.width = canvas.height = side;
  const map = el('div', 'ob-map', canvas);
  const facts = el('div', 'ob-map-side');
  const most = Math.max(1, ...grid.animals);
  const land = grid.habitat.reduce((a, b) => a + (isWater[b] ? 0 : 1), 0);

  const draw = () => {
    const ctx = canvas.getContext('2d')!;
    const px = ctx.createImageData(side, side);
    const ramp = view === 'habitat' ? null : RAMPS[view];
    const [from, to] = ramp ? [rgb(ramp.from), rgb(ramp.to)] : [rgb('#000000'), rgb('#000000')];
    const sea = names.map((b) => rgb(b === 'Ocean' || b === 'Coral reef' ? '#0c1a27' : '#19364b'));
    const own = names.map((b) => rgb(HABITAT[b] ?? OTHER));
    for (let c = 0; c < side * side; c++) {
      const b = grid.habitat[c];
      let v: RGB;
      if (view === 'habitat') v = only < 0 || only === b ? own[b] : ([26, 32, 40] as RGB);
      else if (isWater[b] && !(view === 'animals' && grid.animals[c])) v = sea[b];
      else {
        // Crowds are rare, so animals are drawn on a square-root scale: the key says so.
        const t = view === 'animals' ? Math.sqrt(grid.animals[c] / most) : grid[view][c] / 255;
        v = [0, 1, 2].map((k) => from[k] + (to[k] - from[k]) * t) as RGB;
      }
      px.data.set([v[0], v[1], v[2], 255], c * 4);
    }
    ctx.putImageData(px, 0, 0);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', view === 'habitat' ? 'Map of habitats' : `Map of ${RAMPS[view].title.toLowerCase()}`);

    if (view === 'habitat') {
      const count = names.map((_, k) => grid.habitat.reduce((a, b) => a + Number(b === k), 0));
      const box = el('div', 'ob-habitats');
      for (const k of names.map((_, i) => i).filter((i) => count[i]).sort((a, b) => Number(isWater[a]) - Number(isWater[b]) || count[b] - count[a])) {
        const i = el('i');
        i.style.background = HABITAT[names[k]] ?? OTHER;
        const b = el('button', only === k ? 'on' : '', i, el('span', '', names[k]), el('b', '', isWater[k] ? '' : count[k] / land < 0.001 ? '<0.1%' : pct(count[k] / land, 1)));
        b.setAttribute('aria-pressed', String(only === k));
        b.addEventListener('click', () => {
          only = only === k ? -1 : k;
          draw();
        });
        box.append(b);
      }
      facts.replaceChildren(el('h3', '', 'Habitats'), el('p', 'note', 'The commonest habitat of each square, and its share of the land. Choose one to pick it out.'), box);
      return;
    }
    const r = RAMPS[view];
    const bar = el('div', 'ob-ramp');
    // The key shows the same steps the map uses.
    bar.style.background = `linear-gradient(90deg, ${Array.from({ length: 9 }, (_, k) => { const t = view === 'animals' ? Math.sqrt(k / 8) : k / 8; return `rgb(${[0, 1, 2].map((q) => Math.round(from[q] + (to[q] - from[q]) * t)).join(' ')})`; }).join(', ')})`;
    const onLand = [...grid[view].keys()].filter((c) => !isWater[grid.habitat[c]]);
    const values = onLand.map((c) => grid[view][c]);
    const mean = sum(values) / Math.max(1, values.length);
    const rows: Kid[] = [];
    if (view === 'animals') {
      const taken = grid.animals.reduce((a, n) => a + Number(n > 0), 0);
      rows.push(el('div', 'ob-fact', el('b', '', int(sum([...grid.animals]))), el('span', '', `animals in ${plural(taken, 'occupied square')}`)), el('p', 'note', `The most crowded square holds ${int(most)}${most === 255 ? ' or more' : ''}.`));
    } else rows.push(el('div', 'ob-fact', el('b', '', one(mean)), el('span', '', 'mean over the land, of 255')));
    // Which habitats hold the most of it.
    const by = new Map<number, { n: number; v: number }>();
    for (const c of view === 'animals' ? grid.habitat.keys() : onLand) {
      const h = by.get(grid.habitat[c]) ?? { n: 0, v: 0 };
      h.n++;
      h.v += grid[view][c];
      by.set(grid.habitat[c], h);
    }
    const ranked = [...by].filter(([, h]) => h.n >= 8).map(([b, h]) => ({ b, v: h.v / h.n })).sort((a, b) => b.v - a.v).slice(0, 6);
    fill(
      facts,
      el('h3', '', r.title),
      el('p', 'note', `${r.note}${view === 'animals' ? ' Shades follow a square-root scale, so that single animals still show.' : ''}`),
      bar,
      el('div', 'ob-ramp-key', el('span', '', view === 'animals' ? '0' : `0, ${r.lo}`), el('span', '', view === 'animals' ? `${int(most)}` : `255, ${r.hi}`)),
      ...rows,
      el('h3', '', view === 'animals' ? 'Animals per square, by habitat' : 'Highest by habitat'),
      bars(ranked.map((q) => ({ label: names[q.b], n: q.v, text: view === 'animals' ? two(q.v) : int(q.v), colour: r.to }))),
    );
  };
  const tip = (e: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    const [x, y] = [Math.floor(((e.clientX - box.left) / box.width) * side), Math.floor(((e.clientY - box.top) / box.height) * side)];
    if (x < 0 || y < 0 || x >= side || y >= side) return hideTip();
    const c = y * side + x;
    const b = grid.habitat[c];
    showTip(e.clientX, e.clientY, (t) => {
      t.append(el('div', 'st-tip-head', names[b]), el('div', 'st-tip-sub', `${int(x * cellsWide)}, ${int(y * cellsWide)}`));
      const row = (n: number, label: string) => t.append(el('div', 'st-tip-row plain', el('i'), el('b', '', int(n)), el('span', '', label)));
      if (!isWater[b]) for (const v of ['vegetation', 'moisture', 'soil'] as const) row(grid[v][c], RAMPS[v].title.toLowerCase());
      row(grid.animals[c], 'animals');
    });
  };
  canvas.addEventListener('pointermove', tip);
  canvas.addEventListener('pointerdown', tip);
  canvas.addEventListener('pointerleave', hideTip);
  draw();
  const views: [View, string][] = [['vegetation', 'Vegetation'], ['moisture', 'Moisture'], ['soil', 'Soil'], ['habitat', 'Habitat'], ['animals', 'Animals']];
  return section(
    'environment',
    'Environment map',
    `The land and what lives on it at ${dayLabel(Math.max(1, obs.tick))}, in squares of ${int(cellsWide)} by ${int(cellsWide)} cells. Point at the map for the figures.`,
    el('div', 'ob-tools', choice('Which map', views, view, (v) => ((view = v), (only = -1), draw()))),
    el('div', 'ob-map-row', map, facts),
  );
}

// ---------------------------------------------------------------- causes ---
const causesOf = (e: EventFile): string[] => (Array.isArray(e.detail?.causes) ? (e.detail.causes as unknown[]).map(String).filter(Boolean) : []);
function causes(): HTMLElement {
  const all = events.filter((e) => e.type in EMERGENT || causesOf(e).length).sort((a, b) => b.simTick - a.simTick || b.id - a.id);
  const note = 'Events nobody planned: they grew out of what many animals did, the weather and the land. Under each one is what led to it, as measured by the simulation when it happened.';
  if (!all.length) return section('causes', 'Event chronicle with causes', note, empty('Discoveries, traditions, collapses, migrations, invasions, wars and the like are listed here with their causes as they happen.'));
  let type = '';
  let shown = 20;
  const list = el('ol', 'ob-events');
  const more = el('button', 'btn ghost fit', 'Show more');
  const draw = () => {
    const pick = all.filter((e) => !type || e.type === type);
    list.replaceChildren(
      ...pick.slice(0, shown).map((e) => {
        const why = causesOf(e);
        return el(
          'li',
          `card${e.significance >= 4 ? ' big' : ''}`,
          el('span', 'turn-icon', EVENT_ICONS[e.type] ?? '•'),
          el('div', '', el('b', '', e.title), el('small', '', `${dayLabel(Math.max(1, e.simTick))} · ${EMERGENT[e.type] ?? cap(e.type.replace(/_/g, ' '))}`), why.length ? el('div', 'ob-why', el('span', 'label', why.length > 1 ? 'Causes' : 'Cause'), el('ul', '', ...why.map((w) => el('li', '', cap(w))))) : el('small', 'ob-unknown', 'No cause was recorded.')),
        );
      }),
    );
    more.hidden = pick.length <= shown;
    more.textContent = `Show ${Math.min(20, pick.length - shown)} more of ${int(pick.length)}`;
  };
  more.addEventListener('click', () => {
    shown += 20;
    draw();
  });
  const types = [...new Set(all.map((e) => e.type))].map((t) => ({ t, n: all.filter((e) => e.type === t).length })).sort((a, b) => b.n - a.n);
  const chips = el('div', 'chips wrap');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Kind of event');
  for (const { t, n } of [{ t: '', n: all.length }, ...types]) {
    const b = el('button', `chip${t === type ? ' on' : ''}`, `${t ? `${EVENT_ICONS[t] ?? '•'} ${EMERGENT[t] ?? cap(t.replace(/_/g, ' '))}` : 'All'} `, el('small', '', int(n)));
    b.setAttribute('aria-pressed', String(t === type));
    b.addEventListener('click', () => {
      type = t;
      shown = 20;
      for (const c of chips.children) {
        c.classList.toggle('on', c === b);
        c.setAttribute('aria-pressed', String(c === b));
      }
      draw();
    });
    chips.append(b);
  }
  draw();
  return section('causes', 'Event chronicle with causes', note, chips, list, more);
}

// ------------------------------------------------------------ statistics ---
/** One entry per world year of the present island. A year filed in two parts (a new era took over) is put together. */
function yearTotals(): YearEntry[] {
  if (!index) return [];
  const eras = islands(index.years).pop() ?? [];
  const out: YearEntry[] = [];
  for (const y of index.years.filter((e) => eras.includes(e.era))) {
    const a = out[out.length - 1];
    if (!a || a.year !== y.year) out.push(y);
    else out[out.length - 1] = { ...y, records: a.records + y.records, first: a.first, births: a.births + y.births, deaths: a.deaths + y.deaths, mutations: (a.mutations ?? 0) + (y.mutations ?? 0), arose: a.arose + y.arose, lost: a.lost + y.lost, popMin: Math.min(a.popMin, y.popMin), popMax: Math.max(a.popMax, y.popMax) };
  }
  return out;
}
function statistics(): HTMLElement {
  const years = yearTotals();
  const note = 'The whole record of this island, year by year.';
  if (!years.length) return section('statistics', 'Statistics', note, empty('Totals appear after the first recorded day.'));
  const last = years[years.length - 1];
  // A year still under way would look like a crash in every total: it waits until it is complete.
  const open = last.records < DAYS_PER_YEAR && years.length > 2;
  const shut = open ? years.slice(0, -1) : years;
  const group: Chart[] = [];
  const base = { x: shut.map((y) => y.year), ticks: shut.map((y) => ({ x: y.year, label: `Year ${y.year}` })), head: (i: number): [string, string] => [`Year ${shut[i].year}`, plural(shut[i].records, 'recorded day')], rowLabel: (i: number) => `Year ${shut[i].year}`, tableHead: 'Year', onHover: (i: number) => group.forEach((c) => c.mark(i)) };
  const mk = (title: string, spec: Part, under?: string) => {
    const c = timeChart({ ...base, height: 200, ...spec });
    group.push(c);
    return titled(title, c.el, under ? el('p', 'note ob-after', under) : null);
  };
  const line = (name: string, color: string, f: (y: YearEntry) => number): Series => ({ name, color, values: shut.map((y) => f(y) || 0) });
  const inYear = (types: string[]) => {
    const n = new Map<number, number>();
    for (const e of events) if (types.includes(e.type)) n.set(Math.floor(Math.max(0, e.simTick - 1) / TICKS_PER_YEAR) + 1, (n.get(Math.floor(Math.max(0, e.simTick - 1) / TICKS_PER_YEAR) + 1) ?? 0) + 1);
    return (y: YearEntry) => n.get(y.year) ?? 0;
  };
  const tally = (name: string, color: string, type: string): Series => ({ name, color, values: crafty.map(inYear([type])) });
  // Techniques are news: this chart keeps the unfinished year, and starts where the first one was found.
  const firstCraft = Math.min(...events.filter((e) => ['discovery', 'tradition', 'lost_craft'].includes(e.type)).map((e) => Math.floor(Math.max(0, e.simTick - 1) / TICKS_PER_YEAR) + 1));
  const crafty = years.filter((y) => y.year >= firstCraft - 1);
  const whole = (n: number) => n.toFixed(n % 1 ? 1 : 0);
  const has = (types: string[]) => events.some((e) => types.includes(e.type));
  const totals = (f: (y: YearEntry) => number) => sum(years.map(f));
  const body: Kid[] = [
    el(
      'div',
      'tiles',
      tile('Born', int(totals((y) => y.births)), `in ${plural(years.length, 'year')} on record`),
      tile('Died', int(totals((y) => y.deaths))),
      tile('Kinds arisen', int(totals((y) => y.arose))),
      tile('Kinds died out', int(totals((y) => y.lost))),
      tile('Copying errors', int(totals((y) => y.mutations ?? 0)), 'genes changed in newborns'),
      tile('Discoveries', int(obs?.crafts.length ?? 0), `of ${TECHNIQUES.length} techniques`),
    ),
  ];
  if (years.length > 1) {
    body.push(
      el('p', 'note ob-after', open ? `Year ${last.year} has ${plural(last.records, 'recorded day')} so far. The totals above include it; the charts by year show finished years.` : null),
      el(
        'div',
        'pair',
        mk('Births and deaths in the year', { kind: 'lines', series: [line('Births', HUES[2], (y) => y.births), line('Deaths', HUES[7], (y) => y.deaths)], fmt: int }),
        mk('Animals: the year’s high and low', { kind: 'lines', series: [line('Highest', HUES[0], (y) => y.popMax), line('Lowest', HUES[1], (y) => y.popMin)], fmt: int }),
        mk('New kinds and extinctions', { kind: 'lines', series: [line('Arose', HUES[2], (y) => y.arose), line('Died out', HUES[7], (y) => y.lost)], fmt: whole }),
        mk('Copying errors per birth', { kind: 'lines', series: [line('Per birth', HUES[6], (y) => (y.mutations ?? 0) / Math.max(1, y.births))], fmt: two }, 'Mutations: genes that changed as they were copied, for the average newborn.'),
        mk('Diversity at the year’s end (Shannon)', { kind: 'lines', series: [line('Diversity', HUES[6], (y) => y.end.diversity)], fmt: two }),
        mk('Kinds alive at the year’s end', { kind: 'lines', series: [line('Kinds', HUES[0], (y) => y.end.kinds)], fmt: whole }),
        has(['discovery', 'tradition', 'lost_craft'])
          ? titled('Techniques found, taken up and lost', timeChart({ kind: 'bars', series: [tally('Discoveries', HUES[3], 'discovery'), tally('Traditions', HUES[0], 'tradition'), tally('Lost', HUES[7], 'lost_craft')], fmt: whole, height: 200, x: crafty.map((y) => y.year), ticks: crafty.map((y) => ({ x: y.year, label: `Year ${y.year}` })), head: (i) => [`Year ${crafty[i].year}`, open && i === crafty.length - 1 ? 'unfinished' : undefined], rowLabel: (i) => `Year ${crafty[i].year}`, tableHead: 'Year' }).el, el('p', 'note ob-after', 'Events on record in each year.'))
          : titled('Techniques found, taken up and lost', empty('No technique has been discovered.')),
        movedChart(),
      ),
    );
  } else body.push(empty('Charts by year begin with the second recorded year.'));
  return section('statistics', 'Statistics', note, ...body);
}
/** Share of all animals that changed country between readings, from every kind's own readings. */
function movedChart(): HTMLElement {
  const title = 'Animals on the move';
  const [popAt, movedAt] = ['pop', 'moved'].map((c) => obs?.columns.indexOf(c) ?? -1);
  const at = new Map<number, { pop: number; moved: number }>();
  for (const [, rows] of obs?.readings ?? [])
    for (const r of rows) {
      const s = at.get(r[0]) ?? { pop: 0, moved: 0 };
      s.pop += r[popAt];
      s.moved += r[popAt] * r[movedAt];
      at.set(r[0], s);
    }
  const pts = [...at].filter(([, s]) => s.pop > 0).sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) return titled(title, empty(`Every ${SAMPLE_DAYS} days the simulation notes how many animals have changed region.`));
  const chart = readingCharts(pts.map(([t]) => t))({ kind: 'lines', series: [{ name: 'Moved', color: HUES[2], values: pts.map(([, q]) => q.moved / q.pop) }], fmt: (n) => pct(n, n < 0.1 ? 1 : 0), height: 200 });
  return titled(title, chart, el('p', 'note ob-after', `Share found in another region than at the reading before, ${SAMPLE_DAYS} days earlier. Living kinds only.`));
}

// ------------------------------------------------------------ validation ---
function validationSection(): HTMLElement {
  const note = 'Experiments run on copies of the simulation, to check that what happens on the island comes from its animals and not from a script. The live island is never touched. Results are shown as they came out, failures included.';
  const tests = validation?.tests ?? [];
  if (!tests.length) return section('validation', 'Validation', note, empty('Results appear here once the experiments have been run and published.', 'No experiment has been published yet.'));
  const count = (o: string) => tests.filter((t) => t.outcome === o).length;
  const when = new Date(validation!.generatedAt);
  const mark: Record<string, [string, string]> = { supported: ['good', '✓ Supported'], 'not supported': ['bad', '✕ Not supported'], mixed: ['warn', '~ Mixed'] };
  return section(
    'validation',
    'Validation',
    note,
    el('p', 'ob-count', `${plural(tests.length, 'experiment')}: ${count('supported')} supported, ${count('mixed')} mixed, ${count('not supported')} not supported.${Number.isNaN(when.getTime()) ? '' : ` Run on ${when.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}.`}`),
    el(
      'div',
      'ob-tests',
      ...tests.map((t) => {
        const [cls, label] = mark[t.outcome] ?? ['', cap(t.outcome)];
        return el(
          'article',
          'card ob-test',
          el('div', 'ob-craft-head', el('h3', '', `${t.id}. ${t.title}`), el('span', `ob-state ${cls}`, label)),
          el('p', 'ob-question', t.question),
          t.measures?.length ? el('div', 'ob-measures', ...t.measures.map((m) => el('div', 'kv-row', el('span', '', m.label), el('b', '', m.value)))) : null,
          t.findings?.length ? el('ul', 'ob-findings', ...t.findings.map((f) => el('li', '', f))) : null,
          el('details', 'st-table', el('summary', '', 'How it was tested'), el('p', 'note', t.method)),
        );
      }),
    ),
  );
}

// ------------------------------------------------------------------ page ---
/** Links to the sections, with the one being read marked. */
function buildIndex(): void {
  const nav = $('ob-index');
  const links = SECTIONS.map((s) => {
    const a = el('a', '', s.label);
    a.href = `#${s.id}`;
    return a;
  });
  nav.replaceChildren(el('div', 'ob-index-in', ...links));
  nav.hidden = false;
  const row = nav.firstElementChild as HTMLElement;
  let on = -1;
  const mark = () => {
    const line = nav.offsetHeight + 90;
    let k = 0;
    SECTIONS.forEach((s, i) => {
      if (($(s.id)?.getBoundingClientRect().top ?? Infinity) < line) k = i;
    });
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4) k = SECTIONS.length - 1;
    if (k === on) return;
    on = k;
    links.forEach((a, i) => {
      a.classList.toggle('on', i === k);
      if (i === k) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
    row.scrollLeft = links[k].offsetLeft - row.offsetLeft - (row.clientWidth - links[k].offsetWidth) / 2;
  };
  document.addEventListener('scroll', mark, { passive: true });
  mark();
}

async function start(): Promise<void> {
  const [o, sp, ev, ix, pics, val] = await Promise.all([
    getJson<Observed>('observatory.json').catch(() => null),
    getJson<{ tick: number; species: Kind[] }>('species.json').catch(() => null),
    getJson<EventFile[]>('events.json').catch(() => [] as EventFile[]),
    getJson<Index>('history/index.json').catch(() => null),
    getJson<Picture[]>('days.json').catch(() => [] as Picture[]),
    getJson<Validation>('validation.json').catch(() => null),
  ]);
  if (!o && !sp && !ix) {
    $('ob-loading').textContent = 'The records could not be read. They are published with each run; try again shortly.';
    return;
  }
  obs = o;
  validation = val;
  index = ix;
  pictures = pics.slice().sort((a, b) => a.date.localeCompare(b.date));
  for (const k of sp?.species ?? []) byId.set(k.id, k);
  living = [...byId.values()].filter((k) => k.population > 0).sort((a, b) => b.population - a.population);
  // Colour follows the kind: the eight most numerous today, in the order they appeared.
  living.slice(0, HUES.length).sort((a, b) => a.id - b.id).forEach((k, n) => colours.set(k.id, HUES[n]));
  // An earlier island numbered its kinds from 1 too: keep only what has happened since the last fresh start.
  const restart = ev.filter((e) => e.type === 'new_era' && e.detail?.continues !== true).reduce((a, e) => Math.max(a, e.id), 0);
  events = ev.filter((e) => e.id >= restart);
  if (index?.years.length) {
    const eras = islands(index.years).pop() ?? [];
    const chunks = await Promise.all(index.years.filter((y) => eras.includes(y.era)).slice(-YEARS_READ).map((y) => getJson<{ days: DayRecord[] }>(`history/${y.file}`).catch(() => ({ days: [] as DayRecord[] }))));
    days = chunks.flatMap((c) => c.days).sort((a, b) => a.tick - b.tick);
    $('ob-sync').textContent = `Last day recorded ${new Date(index.updatedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  }
  $('ob-world-date').textContent = dayLabel(Math.max(1, o?.tick ?? sp?.tick ?? 1));
  $('ob-main').replaceChildren(
    el('section', 'ob-hero', el('div', 'eyebrow', 'Observatory'), el('h1', '', 'The island under study'), el('p', 'note', 'Measurements of the living world: who eats whom, who follows whom, what is learned and forgotten, and why things happen. Every figure is counted by the simulation itself.')),
    ...SECTIONS.map((s) => s.build()),
  );
  buildIndex();
  if (location.hash.length > 1) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  restoreScroll();
  watchWorld(DATA);
}

showCurrentPage();
void start();
