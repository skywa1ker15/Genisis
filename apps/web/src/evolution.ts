/**
 * Evolution: where every kind on the island came from and how it changed.
 *
 *   Tree of life   every kind on a time axis, branching from the kind it arose from
 *   Milestones     the first swimmers, flyers and long necks, once they really exist
 *   Traits         how the average genes have moved, for the whole fauna and one lineage
 *   The island     how much land there is and where it is still rising
 *
 * Lineage and genomes come from the published checkpoint (data/species.json),
 * numbers over time from the daily records. Nothing is estimated: where a kind's
 * numbers were not recorded its branch is drawn as a thin line.
 */
import './style.css';
import './pages.css';
import './evolution.css';
import { DAYS_PER_YEAR, GENE_NAMES, Gene, TICKS_PER_DAY, TICKS_PER_YEAR, dayLabel, geneticDistance, type DayRecord } from '@genesis/engine';
import { HUES, OTHER, el, hideTip, showTip, svg, timeChart, type Chart, type Kid } from './charts.ts';
import { restoreScroll, watchWorld } from './live.ts';
import { portraitSvg } from './portrait.ts';
import { DATA, EVENT_ICONS, PLAN_GENES, getJson, islands, showCurrentPage } from './records.ts';

// ------------------------------------------------------------------ data ---
interface Kind {
  id: number;
  name: string;
  parent: number | null;
  hybridOf: [number, number] | null;
  originTick: number;
  extinctTick: number | null;
  peak: number;
  founder: number[];
  /** Castaways from beyond the map have no parent on the island. */
  origin?: 'sea';
  genes: number[] | null;
  population: number;
  generation: number;
  kind: string;
  plan: string[];
}
interface SpeciesFile {
  tick: number;
  species: Kind[];
}
interface Geology {
  size: number;
  base: { size: number; ox: number; oy: number };
  foundedLand: number;
  landCells: number;
  landforms: { id: number; kind: string; name: string | null; x: number; y: number; r: number; grown: number; bornTick: number; risen?: boolean; joined?: boolean }[];
}
interface EventFile {
  id: number;
  simTick: number;
  type: string;
  significance: number;
  title: string;
  detail: Record<string, unknown>;
  refKind: string | null;
  refId: number | null;
}
interface YearEntry {
  era: number;
  year: number;
  file: string;
  first: number;
  last: number;
  end: DayRecord;
}
interface Index {
  updatedAt: number;
  sizes?: Record<string, number>;
  years: YearEntry[];
}
interface Picture {
  date: string;
  era?: number;
  image: string | null;
}

/** Years of daily records read at first; older years come from the yearly summaries until asked for. */
const YEARS_AT_ONCE = 20;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const int = (n: number) => Math.round(n).toLocaleString();
const day = (tick: number) => dayLabel(Math.max(1, tick)).replace(/ \(.*/, '');
const years = (ticks: number) => {
  const y = ticks / TICKS_PER_YEAR;
  if (y >= 1) return `${y.toFixed(1)} years`;
  const d = Math.max(1, Math.round(ticks / TICKS_PER_DAY));
  return `${d} day${d === 1 ? '' : 's'}`;
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n: number, one: string, many = `${one}s`) => `${int(n)} ${n === 1 ? one : many}`;
const phone = matchMedia('(max-width: 980px)');

let file: SpeciesFile;
let kinds: Kind[] = [];
const byId = new Map<number, Kind>();
let geology: Geology | null = null;
let events: EventFile[] = [];
let index: Index | null = null;
let pictures: Picture[] = [];
let chain: YearEntry[] = [];
/** Daily records read so far, oldest first. */
let days: DayRecord[] = [];
let yearsRead = YEARS_AT_ONCE;
/** Recorded numbers of each kind over time. */
let counts = new Map<number, { t: number; n: number }[]>();
/** The last genome on record for each kind. */
let lastGenes = new Map<number, number[]>();
const lineage = new Map<number, number>();
const colours = new Map<number, string>();
const children = new Map<number, Kind[]>();

const parentOf = (k: Kind): Kind | null => byId.get(k.parent ?? k.hybridOf?.[0] ?? -1) ?? null;
const nameOf = (id: number) => byId.get(id)?.name ?? `kind ${id}`;
const colourOf = (id: number) => colours.get(lineage.get(id) ?? id) ?? OTHER;
const looks = (k: Kind) => k.genes ?? lastGenes.get(k.id) ?? k.founder;
const alive = (k: Kind) => k.population > 0;

function ancestry(k: Kind): Kind[] {
  const out = [k];
  for (let p = parentOf(k); p && !out.includes(p); p = parentOf(p)) out.unshift(p);
  return out;
}

function relate(): void {
  kinds = file.species.slice().sort((a, b) => a.originTick - b.originTick || a.id - b.id);
  for (const k of kinds) byId.set(k.id, k);
  for (const k of kinds) {
    lineage.set(k.id, ancestry(k)[0].id);
    const p = parentOf(k);
    if (p) children.set(p.id, [...(children.get(p.id) ?? []), k]);
  }
  // Colour follows the founding lineage, in the order the founders appeared; beyond eight they share one grey.
  kinds.filter((k) => !parentOf(k)).forEach((k, n) => colours.set(k.id, HUES[n] ?? OTHER));
}

async function readDays(): Promise<void> {
  const wanted = chain.slice(-yearsRead);
  const chunks = await Promise.all(wanted.map((y) => getJson<{ days: DayRecord[] }>(`history/${y.file}`).catch(() => ({ days: [] as DayRecord[] }))));
  days = chunks.flatMap((c) => c.days).sort((a, b) => a.tick - b.tick);
  const older = chain.slice(0, -yearsRead).map((y) => y.end);
  counts = new Map();
  lastGenes = new Map();
  for (const r of [...older, ...days]) {
    for (const s of r.species) {
      let c = counts.get(s.id);
      if (!c) counts.set(s.id, (c = []));
      c.push({ t: r.tick, n: s.pop });
      if (s.pop > 0 && s.genes.length) lastGenes.set(s.id, s.genes);
    }
  }
}

// ----------------------------------------------------------------- state ---
type Filter = 'living' | 'major' | 'all';
const state = { filter: 'all' as Filter, zoom: 1, kind: null as number | null, /** Chosen by the visitor, not just the opening example. */ picked: false, group: 0, mode: 'change' as 'change' | 'level', root: null as number | null };

function readHash(): void {
  const q = new URLSearchParams(location.hash.slice(1));
  const id = Number(q.get('kind'));
  if (q.has('kind') && byId.has(id)) {
    state.kind = id;
    state.picked = true;
  }
  const f = q.get('show');
  if (f === 'living' || f === 'major' || f === 'all') state.filter = f;
}
function writeHash(): void {
  const q = new URLSearchParams({ show: state.filter });
  if (state.kind !== null && state.picked) q.set('kind', String(state.kind));
  history.replaceState(null, '', `#${q}`);
}

// ------------------------------------------------------------------ tree ---
/** The kinds a filter lets through, plus every ancestor needed to join them up. */
function visible(): Kind[] {
  const pick = state.filter === 'all' ? kinds : state.filter === 'living' ? kinds.filter(alive) : kinds.slice().sort((a, b) => b.peak - a.peak).slice(0, 20);
  const ids = new Set(pick.flatMap((k) => ancestry(k).map((a) => a.id)));
  if (state.kind !== null) for (const a of ancestry(byId.get(state.kind)!)) ids.add(a.id);
  // Newest branches sit nearest their parent, so no branch ever has to cross another on its way down.
  const out: Kind[] = [];
  const place = (k: Kind) => {
    if (!ids.has(k.id) || out.includes(k)) return;
    out.push(k);
    for (const c of (children.get(k.id) ?? []).slice().sort((a, b) => b.originTick - a.originTick || b.id - a.id)) place(c);
  };
  for (const k of kinds) if (!parentOf(k)) place(k);
  return out;
}

let redrawTree: () => void = () => {};
let revealKind: (id: number) => void = () => {};

function treeSection(): HTMLElement {
  const note = el('p', 'note');
  const bar = el('div', 'ev-tools');
  const seg = el('div', 'seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Which kinds to show');
  const living = kinds.filter(alive).length;
  for (const [f, label] of [['living', `Living (${living})`], ['major', 'Major'], ['all', `All (${kinds.length})`]] as const) {
    const b = el('button', '', label);
    b.dataset.filter = f;
    b.addEventListener('click', () => {
      state.filter = f;
      writeHash();
      redrawTree();
    });
    seg.append(b);
  }
  const zoomOut = el('button', 'icon-btn', '−');
  zoomOut.setAttribute('aria-label', 'Show more time');
  const zoomIn = el('button', 'icon-btn', '+');
  zoomIn.setAttribute('aria-label', 'Zoom in on time');
  const zoomed = el('span', 'ev-zoom');
  zoomed.setAttribute('aria-live', 'polite');
  bar.append(seg, el('div', 'ev-zoomer', zoomOut, zoomed, zoomIn));

  const scroller = el('div', 'tree');
  scroller.tabIndex = -1;
  const names = el('div', 'tree-names');
  names.setAttribute('role', 'group');
  names.setAttribute('aria-label', 'Kinds, in family order. Use the arrow keys to move between them.');
  const corner = el('div', 'tree-corner', 'Kind');
  const axisBox = el('div', 'tree-axis');
  const plot = el('div', 'tree-plot');
  scroller.append(corner, axisBox, names, plot);
  const legend = el('div', 'st-legend');

  let rows: Kind[] = [];
  let rowH = 40;
  let chartW = 600;
  let labelW = 190;
  const t1 = Math.max(file.tick, 1);
  const PAD = 14;
  const xOf = (t: number) => PAD + (t / t1) * (chartW - PAD * 2);
  const tOf = (x: number) => Math.max(0, Math.min(t1, ((x - PAD) / (chartW - PAD * 2)) * t1));
  const biggest = Math.max(1, ...kinds.map((k) => k.peak));
  let hoverBand: SVGRectElement | null = null;

  const draw = () => {
    if (!scroller.isConnected || scroller.clientWidth === 0) return;
    rows = visible();
    const at = new Map(rows.map((k, i) => [k.id, i]));
    const narrow = scroller.clientWidth < 560;
    labelW = narrow ? 132 : 210;
    rowH = rows.length > 60 ? 30 : narrow ? 36 : 40;
    chartW = Math.max(240, scroller.clientWidth - labelW - 2) * state.zoom;
    scroller.style.setProperty('--label', `${labelW}px`);
    scroller.style.setProperty('--chart', `${chartW}px`);
    scroller.style.setProperty('--row', `${rowH}px`);
    for (const b of seg.querySelectorAll('button')) {
      const on = b.dataset.filter === state.filter;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    }
    zoomed.textContent = state.zoom === 1 ? 'All time' : `${state.zoom}×`;
    zoomOut.disabled = state.zoom <= 1;
    zoomIn.disabled = state.zoom >= 16;
    note.textContent =
      `Time runs from left to right. A branch leaves its parent where a new kind arose; its thickness is how many were alive, and it ends where the kind died out. ` +
      (state.filter === 'living' ? 'Showing living kinds and their ancestors.' : state.filter === 'major' ? 'Showing the twenty kinds that were ever most numerous, and their ancestors.' : 'Showing every kind there has ever been.') +
      ' Choose one for its story.';

    // Names, one button per kind. Only the chosen one is a tab stop; arrows move between the rest.
    const focused = names.contains(document.activeElement) ? Number((document.activeElement as HTMLElement).dataset.id) : null;
    const tabStop = state.kind !== null && at.has(state.kind) ? state.kind : rows[0]?.id;
    names.replaceChildren(
      ...rows.map((k) => {
        const depth = Math.min(narrow ? 4 : 8, ancestry(k).length - 1);
        const b = el('button', `tree-name${alive(k) ? '' : ' gone'}${k.id === state.kind ? ' on' : ''}`);
        b.dataset.id = String(k.id);
        b.tabIndex = k.id === tabStop ? 0 : -1;
        b.style.paddingLeft = `${6 + depth * (narrow ? 5 : 9)}px`;
        const pic = el('span', 'tree-pic', portraitSvg(looks(k)));
        const label = el('span', 'tree-text', el('b', '', k.name), rowH >= 36 ? el('small', '', alive(k) ? `${int(k.population)} alive` : `† ${narrow ? day(k.extinctTick ?? 0).replace(/, Day.*/, '') : day(k.extinctTick ?? 0)}`) : null);
        const from = parentOf(k);
        b.setAttribute('aria-label', `${k.name}, ${k.kind}, ${from ? `from the ${from.name}` : 'a founding kind'}, ${alive(k) ? `${int(k.population)} alive` : `extinct since ${day(k.extinctTick ?? 0)}`}`);
        b.setAttribute('aria-pressed', String(k.id === state.kind));
        b.append(pic, label);
        b.addEventListener('click', () => choose(k.id, true));
        return b;
      }),
    );
    if (focused !== null) names.querySelector<HTMLElement>(`[data-id="${focused}"]`)?.focus({ preventScroll: true });

    // Axis: whole years, as many as fit.
    const axis = svg('svg', { width: chartW, height: 28, 'aria-hidden': 'true' });
    const H = rows.length * rowH;
    const root = svg('svg', { width: chartW, height: H, 'aria-hidden': 'true' });
    const nYears = t1 / TICKS_PER_YEAR;
    const perYear = (chartW - PAD * 2) / nYears;
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500].find((s) => s * perYear >= 58) ?? 1000;
    for (let y = 0; y <= nYears; y += step) {
      const x = xOf(y * TICKS_PER_YEAR);
      root.append(svg('line', { x1: x, x2: x, y1: 0, y2: H, class: 'grid' }));
      if (x > chartW - 40) continue;
      const t = svg('text', { x: x + 4, y: 18, class: 'tick' });
      t.textContent = `Year ${y + 1}`;
      axis.append(t, svg('line', { x1: x, x2: x, y1: 8, y2: 28, class: 'axis' }));
    }
    const began = events.find((e) => e.type === 'new_era' && e.detail?.continues === true);
    if (began) {
      const x = xOf(began.simTick);
      const mark = svg('line', { x1: x, x2: x, y1: 0, y2: H, class: 'era' });
      const title = svg('title');
      title.textContent = began.title;
      const g = svg('text', { x, y: 9, class: 'eramark', 'text-anchor': 'middle' });
      g.textContent = '✦';
      g.append(title);
      root.append(mark);
      axis.append(g);
    }
    hoverBand = svg('rect', { x: 0, y: 0, width: chartW, height: rowH, class: 'hoverband', visibility: 'hidden' });
    root.append(hoverBand);

    const kin = state.kind !== null && state.picked ? new Set(ancestry(byId.get(state.kind)!).map((k) => k.id)) : null;
    if (kin && state.kind !== null) for (const c of children.get(state.kind) ?? []) kin.add(c.id);
    const mid = (id: number) => at.get(id)! * rowH + rowH / 2;
    const stems = svg('g');
    const limbs = svg('g');
    const curve = (x: number, y0: number, y1: number, from: number) => {
      // Never leave the parent before the parent itself arose.
      const lead = Math.max(1, Math.min(18, 6 + perYear * 0.2, x - from));
      return `M${(x - lead).toFixed(1)},${y0.toFixed(1)}C${(x - lead * 0.1).toFixed(1)},${y0.toFixed(1)} ${(x - lead * 0.9).toFixed(1)},${y1.toFixed(1)} ${(x + 1).toFixed(1)},${y1.toFixed(1)}`;
    };
    for (const k of rows) {
      const y = mid(k.id);
      const colour = colourOf(k.id);
      const faint = kin ? (kin.has(k.id) ? 1 : 0.32) : alive(k) ? 1 : 0.62;
      const x0 = xOf(k.originTick);
      const p = parentOf(k);
      if (p && at.has(p.id)) stems.append(svg('path', { d: curve(x0, mid(p.id), y, xOf(p.originTick)), fill: 'none', stroke: colour, 'stroke-width': 2, opacity: faint }));
      const other = k.hybridOf?.find((id) => id !== p?.id);
      if (other !== undefined && at.has(other)) stems.append(svg('path', { d: curve(x0, mid(other), y, xOf(byId.get(other)!.originTick)), fill: 'none', stroke: colourOf(other), 'stroke-width': 2, 'stroke-dasharray': '4 3', opacity: faint * 0.55 }));

      // The limb: a thin line for the kind's whole life, swelling with its recorded numbers.
      const x1 = xOf(k.extinctTick ?? t1);
      const limb = svg('g', { opacity: faint });
      limbs.append(limb);
      limb.append(svg('line', { x1: x0, x2: Math.max(x0 + 2, x1), y1: y, y2: y, stroke: colour, 'stroke-width': 2, 'stroke-linecap': 'round' }));
      const c = (counts.get(k.id) ?? []).filter((r) => r.n > 0);
      if (c.length) {
        // One point per couple of pixels is all the eye can use.
        const pts: [number, number][] = [];
        for (let i = 0; i < c.length; ) {
          const x = xOf(c[i].t);
          let sum = 0;
          let n = 0;
          while (i < c.length && xOf(c[i].t) < x + 1.5) {
            sum += c[i].n;
            n++;
            i++;
          }
          pts.push([x, 1 + Math.sqrt(sum / n / biggest) * (rowH * 0.46 - 1)]);
        }
        const up = pts.map(([x, w]) => `${x.toFixed(1)},${(y - w).toFixed(1)}`);
        const down = pts.map(([x, w]) => `${x.toFixed(1)},${(y + w).toFixed(1)}`).reverse();
        limb.append(svg('polygon', { points: [...up, ...down].join(' '), fill: colour, 'stroke-linejoin': 'round' }));
      }
      if (!alive(k)) {
        limb.append(svg('line', { x1: x1 + 1, x2: x1 + 1, y1: y - 6, y2: y + 6, stroke: colour, 'stroke-width': 2, 'stroke-linecap': 'round' }));
      } else limb.append(svg('circle', { cx: x1 + 3, cy: y, r: 3.5, fill: colour, stroke: '#10161e', 'stroke-width': 1.5 }));
      if (k.id === state.kind) root.append(svg('rect', { x: 0, y: y - rowH / 2, width: chartW, height: rowH, class: 'chosenband' }));
    }
    root.append(stems, limbs);
    axisBox.replaceChildren(axis);
    plot.replaceChildren(root);

    const roots = [...new Set(rows.map((k) => lineage.get(k.id)!))];
    const key = (colour: string, text: string) => {
      const i = el('i', 'box');
      i.style.background = colour;
      return el('span', 'st-key', i, text);
    };
    const greys = roots.filter((id) => colourOf(id) === OTHER);
    legend.replaceChildren(el('span', 'label', 'Lineage of the'), ...roots.filter((id) => colourOf(id) !== OTHER).map((id) => key(colourOf(id), nameOf(id))), ...(greys.length ? [key(OTHER, `${plural(greys.length, 'later lineage')}`)] : []), rows.some((k) => k.hybridOf) ? el('span', 'st-key', '┄ second parent of a cross') : '');
  };
  redrawTree = draw;

  const zoomTo = (z: number) => {
    // From the whole of time, go to the chosen kind's beginning, or else to the present, where most branches are.
    const start = state.kind !== null && state.picked ? byId.get(state.kind)!.originTick : t1;
    const centre = state.zoom === 1 ? start : tOf(scroller.scrollLeft + (scroller.clientWidth - labelW) / 2);
    state.zoom = Math.max(1, Math.min(16, z));
    draw();
    scroller.scrollLeft = xOf(centre) - (scroller.clientWidth - labelW) / 2;
  };
  zoomIn.addEventListener('click', () => zoomTo(state.zoom * 2));
  zoomOut.addEventListener('click', () => zoomTo(state.zoom / 2));
  scroller.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    zoomTo(state.zoom * (e.deltaY < 0 ? 2 : 0.5));
  }, { passive: false });

  names.addEventListener('keydown', (e) => {
    const move = { ArrowDown: 1, ArrowUp: -1, Home: -1e9, End: 1e9 }[e.key];
    if (move === undefined) return;
    e.preventDefault();
    const all = [...names.querySelectorAll<HTMLElement>('.tree-name')];
    const next = all[Math.max(0, Math.min(all.length - 1, all.indexOf(document.activeElement as HTMLElement) + move))];
    for (const b of all) b.tabIndex = b === next ? 0 : -1;
    next?.focus();
  });

  const under = (e: PointerEvent | MouseEvent) => {
    const box = plot.getBoundingClientRect();
    return { k: rows[Math.floor((e.clientY - box.top) / rowH)], t: tOf(e.clientX - box.left) };
  };
  plot.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') return;
    const { k, t } = under(e);
    if (!k) return hideTip();
    hoverBand?.setAttribute('visibility', 'visible');
    hoverBand?.setAttribute('y', String(rows.indexOf(k) * rowH));
    showTip(e.clientX, e.clientY, (box) => {
      box.append(el('div', 'st-tip-head', k.name), el('div', 'st-tip-sub', `${cap(k.kind)} · ${day(t)}`));
      const end = k.extinctTick ?? file.tick;
      const c = (counts.get(k.id) ?? []).reduce<{ t: number; n: number } | null>((best, p) => (!best || Math.abs(p.t - t) < Math.abs(best.t - t) ? p : best), null);
      if (t < k.originTick) box.append(el('div', '', 'Not yet arisen'));
      else if (t > end) box.append(el('div', '', 'Already extinct'));
      else if (c && Math.abs(c.t - t) < Math.max(TICKS_PER_DAY * 3, (t1 / chartW) * 6)) box.append(el('div', 'ev-tip-n', el('b', '', int(c.n)), ` alive on ${day(c.t)}`));
      else box.append(el('div', '', 'Numbers were not recorded here'));
    });
  });
  plot.addEventListener('pointerleave', () => {
    hoverBand?.setAttribute('visibility', 'hidden');
    hideTip();
  });
  plot.addEventListener('click', (e) => {
    const { k } = under(e);
    if (k) choose(k.id, true);
  });

  revealKind = (id) => {
    const i = rows.findIndex((k) => k.id === id);
    if (i < 0) return;
    const y = i * rowH;
    const view = scroller.clientHeight - 28;
    if (y < scroller.scrollTop || y + rowH > scroller.scrollTop + view) scroller.scrollTop = Math.max(0, y - view / 2 + rowH / 2);
  };

  let width = 0;
  new ResizeObserver(() => {
    if (scroller.clientWidth === width) return;
    width = scroller.clientWidth;
    draw();
  }).observe(scroller);

  // The same tree in words.
  const table = el('details', 'st-table');
  table.append(el('summary', '', 'Show every kind as a table'));
  table.addEventListener('toggle', () => {
    if (table.querySelector('table')) return;
    const t = el('table');
    t.append(el('tr', '', ...['Kind', 'What it is', 'Came from', 'Arose', 'Died out', 'Most ever', 'Alive now'].map((h) => el('th', '', h))));
    for (const k of kinds) t.append(el('tr', '', el('td', '', k.name), el('td', '', k.kind), el('td', '', origin(k)), el('td', '', day(k.originTick)), el('td', '', k.extinctTick === null ? '–' : day(k.extinctTick)), el('td', '', int(k.peak)), el('td', '', int(k.population))));
    table.append(el('div', 'st-table-scroll', t));
  });

  return el('section', 'ev-tree', el('h2', '', 'Tree of life'), note, bar, el('div', 'ev-split', el('div', 'ev-treecol', scroller, legend, table), detailBox));
}

const origin = (k: Kind) => (k.hybridOf ? `${list(k.hybridOf.map(nameOf))} (a cross)` : parentOf(k) ? parentOf(k)!.name : k.origin === 'sea' ? 'castaways from across the sea' : 'a founding kind');

// ---------------------------------------------------------------- detail ---
const detailBox = el('aside', 'ev-detail');
detailBox.setAttribute('aria-label', 'The chosen kind');
let detailMode: 'parent' | 'since' = 'parent';

function choose(id: number | null, byHand = false): void {
  state.kind = id;
  if (byHand || id === null) state.picked = id !== null;
  if (id !== null) detailMode = parentOf(byId.get(id)!) ? 'parent' : 'since';
  writeHash();
  hideTip();
  redrawTree();
  if (id !== null) revealKind(id);
  drawDetail();
  detailBox.classList.toggle('open', id !== null);
  document.body.classList.toggle('ev-sheet-open', id !== null && phone.matches);
  if (id !== null && byHand && phone.matches) detailBox.querySelector<HTMLElement>('.icon-btn')?.focus({ preventScroll: true });
}

/** Two genomes set side by side: a bar per gene, right for more and left for less. */
function geneBars(before: ArrayLike<number>, after: ArrayLike<number>): HTMLElement {
  const moves = GENE_NAMES.map((name, g) => ({ name, g, a: (before[g] ?? 0) / 2.55, b: (after[g] ?? 0) / 2.55 })).map((m) => ({ ...m, d: m.b - m.a }));
  moves.sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || x.g - y.g);
  const span = Math.max(12, ...moves.map((m) => Math.abs(m.d)));
  const box = el('div', 'ev-genes');
  const row = (m: (typeof moves)[number]) => {
    const bar = el('i', m.d >= 0 ? 'up' : 'down');
    bar.style.width = `${(Math.abs(m.d) / span) * 50}%`;
    const r = el('div', 'ev-gene', el('span', '', m.name), el('div', 'ev-axis', bar), el('b', '', Math.abs(m.d) < 0.5 ? '·' : `${m.d > 0 ? '+' : '−'}${Math.abs(m.d).toFixed(0)}`));
    r.title = `${m.name}: ${m.a.toFixed(0)} before, ${m.b.toFixed(0)} after (scale 0–100)`;
    return r;
  };
  const big = moves.filter((m) => Math.abs(m.d) >= 0.5);
  const shown = Math.min(7, Math.max(3, big.length));
  box.append(el('div', 'ev-gene head', el('span', '', ''), el('div', 'ev-axis-key', el('span', '', '◀ less'), el('span', '', 'more ▶')), el('b')), ...moves.slice(0, shown).map(row));
  const more = el('button', 'chip', `All ${moves.length} genes`);
  more.addEventListener('click', () => {
    more.replaceWith(...moves.slice(shown).map(row));
  });
  box.append(more);
  return box;
}

/** The parent as it was when this kind split off: its recorded genes just before, or failing that its founders. */
function parentThen(p: Kind, tick: number): { genes: number[]; when: string } {
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].tick > tick || days[i].tick < tick - TICKS_PER_DAY * 12) continue;
    const s = days[i].species.find((x) => x.id === p.id);
    if (s?.genes.length && s.pop > 0) return { genes: s.genes, when: `the ${p.name} as they were on ${day(days[i].tick)}` };
  }
  return { genes: p.founder, when: `the founders of the ${p.name}` };
}

function drawDetail(): void {
  const k = state.kind === null ? null : byId.get(state.kind)!;
  if (!k) {
    detailBox.replaceChildren(el('p', 'note', 'Choose a kind in the tree to see its portrait, its ancestors and what set it apart.'));
    return;
  }
  const close = el('button', 'icon-btn', '✕');
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', closeSheet);
  const kindButton = (x: Kind, cls = 'chip') => {
    const b = el('button', cls, x.name);
    b.addEventListener('click', () => choose(x.id, true));
    return b;
  };
  const p = parentOf(k);
  const kids = children.get(k.id) ?? [];
  const crosses = kinds.filter((x) => x.hybridOf?.includes(k.id) && !kids.includes(x));
  const lived = (k.extinctTick ?? file.tick) - k.originTick;
  const fact = (label: string, value: string, sub = '') => el('div', '', el('span', '', label), el('b', '', value), sub ? el('small', '', sub) : null);
  const genes = looks(k);

  // Ancestors, oldest first, ending with this kind.
  const line = ancestry(k);
  const chainBox = el('ol', 'ev-chain');
  line.forEach((a) => {
    const b = el('button', a === k ? 'on' : '', el('span', 'tree-pic', portraitSvg(looks(a))), el('span', '', el('b', '', a.name), el('small', '', day(a.originTick))));
    if (a === k) b.setAttribute('aria-current', 'true');
    b.addEventListener('click', () => choose(a.id, true));
    chainBox.append(el('li', '', b));
  });

  // What changed.
  const change = el('div');
  const drawChange = () => {
    const seg = el('div', 'seg small');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Compare genes');
    for (const [m, label] of [['parent', 'From its parent'], ['since', 'Since it arose']] as const) {
      const b = el('button', detailMode === m ? 'on' : '', label);
      b.setAttribute('aria-pressed', String(detailMode === m));
      b.addEventListener('click', () => {
        detailMode = m;
        drawChange();
      });
      seg.append(b);
    }
    if (detailMode === 'parent' && p) {
      const ref = parentThen(p, k.originTick);
      const others = k.hybridOf ? ` It is a cross of the ${list(k.hybridOf.map(nameOf))}.` : '';
      change.replaceChildren(seg, el('p', 'note', `Its first members against ${ref.when}: ${geneticDistance(k.founder, 0, ref.genes, 0).toFixed(1)} apart per working gene, of 255.${others}`), geneBars(ref.genes, k.founder));
    } else {
      const known = k.genes ?? lastGenes.get(k.id);
      change.replaceChildren(
        ...(p ? [seg] : []),
        known
          ? el('p', 'note', `Average of the ${alive(k) ? 'living' : 'last recorded members'} against the ${p ? 'first members' : 'founders'}, on a scale of 100.`)
          : el('p', 'note', 'Its genes were never recorded after it arose, so there is nothing to compare.'),
        ...(known ? [geneBars(k.founder, known)] : []),
      );
    }
  };
  drawChange();

  const mine = events
    .filter((e) => (e.refKind === 'species' && e.refId === k.id) || (e.detail?.parent === k.id && e.type !== 'population_boom') || (Array.isArray(e.detail?.parents) && (e.detail.parents as number[]).includes(k.id)))
    .sort((a, b) => b.simTick - a.simTick || b.id - a.id);
  const ev = el('ul', 'ev-events');
  for (const e of mine.slice(0, 10)) ev.append(el('li', '', el('span', '', EVENT_ICONS[e.type] ?? '•'), el('div', '', e.title, el('small', '', day(e.simTick)))));

  const pic = el('div', 'ev-portrait', portraitSvg(genes, `Portrait of the ${k.name}, drawn from its genes: ${k.kind}`));
  pic.style.setProperty('--tone', colourOf(k.id));
  detailBox.replaceChildren(
    ...([
      el('div', 'ev-detail-head', el('div', '', el('h3', '', k.name), el('p', '', `${cap(k.kind)}${k.plan.length ? ` · ${list(k.plan)}` : ''}`)), close),
      pic,
      el(
        'div',
        'ev-facts',
        fact(alive(k) ? 'Alive now' : 'Died out', alive(k) ? int(k.population) : day(k.extinctTick ?? 0), alive(k) ? `generation ${int(k.generation)}` : `after ${years(lived)}`),
        fact('Arose', day(k.originTick), alive(k) ? `${years(lived)} ago` : ''),
        fact('Most ever', int(k.peak), ''),
        fact('New kinds from it', String(kids.length + crosses.length), ''),
      ),
      line.length > 1 ? el('h4', '', `Ancestry · ${plural(line.length - 1, 'step')} from the founders`) : el('p', 'note', k.origin === 'sea' ? 'Castaways: its first members washed ashore from beyond the map.' : 'One of the kinds this island was founded with.'),
      line.length > 1 ? chainBox : null,
      kids.length + crosses.length ? el('h4', '', 'Kinds that arose from it') : null,
      kids.length + crosses.length ? el('div', 'chips wrap', ...[...kids, ...crosses].map((c) => kindButton(c))) : null,
      el('h4', '', 'What changed, gene by gene'),
      change,
      mine.length ? el('h4', '', 'What happened to it') : null,
      mine.length ? ev : null,
      mine.length > 10 ? el('p', 'note', `The latest 10 of ${mine.length} events.`) : null,
    ].filter(Boolean) as Node[]),
  );
  detailBox.scrollTop = 0;
}

function closeSheet(): void {
  const id = state.kind;
  choose(null);
  if (id !== null) document.querySelector<HTMLElement>(`.tree-name[data-id="${id}"]`)?.focus({ preventScroll: true });
}

// ------------------------------------------------------------ milestones ---
function milestones(): HTMLElement {
  const cards = el('div', 'ev-miles');
  const titles: Record<string, [string, string]> = { swimmer: ['First swimmers', 'swim'], flyer: ['First flyers', 'fly'], 'long-necked': ['First long necks', 'have long necks'], horned: ['First horns', 'have horns'], venomous: ['First venom', 'are venomous'], glowing: ['First living light', 'glow'], 'sail-backed': ['First sails', 'have sails'] };
  for (const { gene, plan, noun, at, also } of PLAN_GENES) {
    const [title, verb] = titles[plan];
    const hits = events.filter((e) => (e.type === 'adaptation' && e.detail?.plan === plan) || (e.type === 'novelty' && e.detail?.feature === noun)).sort((a, b) => a.simTick - b.simTick);
    const first = hits.find((e) => e.detail?.first === true) ?? hits[0];
    const card = el('div', `card ev-mile${first ? ' done' : ''}`);
    if (first) {
      const k = byId.get(Number(first.detail.species ?? first.refId));
      const now = kinds.filter((x) => alive(x) && x.plan.includes(plan)).length;
      const more = el('button', 'chip', k ? `See the ${k.name}` : '');
      if (k) more.addEventListener('click', () => goTo(k.id));
      card.append(
        k ? el('div', 'ev-portrait', portraitSvg(looks(k))) : '',
        el('div', '', el('div', 'eyebrow', title), el('b', '', first.title), el('p', 'note', `${day(first.simTick)}. ${now ? `${plural(now, 'living kind')} ${now === 1 ? verb.replace(/^have/, 'has').replace(/^are/, 'is').replace(/^(swim|fly|glow)$/, (v) => (v === 'fly' ? 'flies' : `${v}s`)) : verb} today.` : 'No living kind does so today.'}`), k ? more : null),
      );
    } else {
      const best = kinds.filter(alive).map((k) => ({ k, v: k.genes?.[gene] ?? 0 })).sort((a, b) => b.v - a.v)[0];
      const v = (best?.v ?? 0) / 2.55;
      const need = at / 2.55;
      const fill = el('i');
      fill.style.width = `${Math.min(100, (v / need) * 100)}%`;
      const track = el('div', 'ev-progress', fill);
      track.setAttribute('role', 'img');
      track.setAttribute('aria-label', `${v.toFixed(0)} of the ${need.toFixed(0)} needed`);
      card.append(
        el('div', '', el('div', 'eyebrow', title), el('b', '', 'Not yet'), el('p', 'note', v >= 0.5 ? `The ${best.k.name} are furthest along, with an average ${noun} gene of ${v.toFixed(0)} out of 100. ${v < need ? `It takes about ${need.toFixed(0)}${also ?? ''}.` : `That is past the ${need.toFixed(0)} it takes${also ?? ''}, but the simulation has not recorded the change.`}` : `No living kind has begun: every ${noun} gene is still at 0.`), track),
      );
    }
    cards.append(card);
  }

  // Other firsts, straight from the chronicle.
  const firsts: [string, (e: EventFile) => boolean][] = [
    ['The first new kind', (e) => e.type === 'speciation' || e.type === 'evolution'],
    ['The first cross between kinds', (e) => e.type === 'hybrid'],
    ['The first extinction', (e) => e.type === 'extinction'],
    ['The island began to grow', (e) => e.type === 'new_era' && e.detail?.continues === true],
    ['The first new islet', (e) => e.type === 'islet'],
    ['The first land bridge', (e) => e.type === 'land_bridge'],
    ['The first castaways', (e) => e.type === 'strangers'],
    ['The first meteorite', (e) => e.type === 'meteor'],
    ['The first tsunami', (e) => e.type === 'tsunami'],
    ['The first plague', (e) => e.type === 'plague'],
  ];
  const turns = el('ol', 'turns');
  for (const [title, test] of firsts) {
    const e = events.filter(test).sort((a, b) => a.simTick - b.simTick)[0];
    if (!e) continue;
    const k = e.refKind === 'species' ? byId.get(e.refId ?? -1) : undefined;
    const inner = [el('span', 'turn-icon', EVENT_ICONS[e.type] ?? '•'), el('span', 'turn-body', el('small', '', title), el('b', '', e.title), el('small', '', day(e.simTick)))];
    const b = k ? el('button', 'turn', ...inner) : el('div', 'turn still', ...inner);
    if (k) b.addEventListener('click', () => goTo(k.id));
    turns.append(el('li', '', b));
  }
  return section('Milestones', 'Bodies this island did not start with. Each is marked only when the simulation itself records a kind reaching it.', cards, turns.children.length ? turns : null);
}

function goTo(id: number): void {
  document.querySelector('.ev-tree')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  choose(id, true);
}

// ---------------------------------------------------------------- traits ---
const GROUPS: { name: string; genes: number[] }[] = [
  { name: 'Body', genes: [Gene.Size, Gene.Speed, Gene.Sense, Gene.Armor, Gene.Lifespan] },
  { name: 'Body plan', genes: [Gene.Swim, Gene.Wing, Gene.Neck, Gene.Tail, Gene.Crest] },
  { name: 'Novelties', genes: [Gene.Horn, Gene.Venom, Gene.Glow, Gene.Sail] },
  { name: 'Food and temper', genes: [Gene.Diet, Gene.Aggression, Gene.Caution, Gene.Social] },
  { name: 'Family', genes: [Gene.Fertility, Gene.Care, Gene.Choosiness] },
  { name: 'Coping', genes: [Gene.Thermal, Gene.Thrift, Gene.Learning, Gene.Mutability] },
];

/** Mean of each gene over every creature alive in a record (only the kinds let through), on a scale of 100. */
function meanGenes(r: DayRecord, only?: (id: number) => boolean): number[] | null {
  const sum = new Array<number>(GENE_NAMES.length).fill(0);
  let n = 0;
  for (const s of r.species) {
    if (s.pop <= 0 || !s.genes.length || (only && !only(s.id))) continue;
    n += s.pop;
    for (let g = 0; g < sum.length; g++) sum[g] += (s.genes[g] ?? 0) * s.pop;
  }
  return n ? sum.map((v) => v / n / 2.55) : null;
}

function yearTicks(rows: DayRecord[]): { x: number; label: string }[] {
  const out: { x: number; label: string }[] = [];
  const a = rows[0].tick / TICKS_PER_DAY;
  const b = rows[rows.length - 1].tick / TICKS_PER_DAY;
  const step = b - a > 220 ? DAYS_PER_YEAR : 10;
  for (let d = Math.ceil(a / step) * step; d <= b; d += step) out.push({ x: d * TICKS_PER_DAY, label: d % DAYS_PER_YEAR === 0 ? `Year ${d / DAYS_PER_YEAR + 1}` : `Day ${d % DAYS_PER_YEAR}` });
  return out;
}

function traitsSection(): HTMLElement {
  const body = el('div');
  const roots = kinds
    .filter((k) => !parentOf(k))
    .map((k) => ({ k, n: kinds.filter((x) => lineage.get(x.id) === k.id), pop: 0 }))
    .map((r) => ({ ...r, pop: r.n.reduce((a, x) => a + x.population, 0) }))
    .sort((a, b) => b.pop - a.pop || b.k.peak - a.k.peak);
  state.root ??= roots[0]?.k.id ?? null;

  const draw = () => {
    const groups = el('div', 'chips wrap');
    GROUPS.forEach((g, i) => {
      const b = el('button', `chip${i === state.group ? ' on' : ''}`, g.name);
      b.setAttribute('aria-pressed', String(i === state.group));
      b.addEventListener('click', () => {
        state.group = i;
        draw();
      });
      groups.append(b);
    });
    const mode = el('div', 'seg small');
    mode.setAttribute('role', 'group');
    mode.setAttribute('aria-label', 'What to plot');
    for (const [m, label] of [['change', 'Change'], ['level', 'Level']] as const) {
      const b = el('button', state.mode === m ? 'on' : '', label);
      b.setAttribute('aria-pressed', String(state.mode === m));
      b.addEventListener('click', () => {
        state.mode = m;
        draw();
      });
      mode.append(b);
    }
    const pick = el('select', 'select');
    pick.setAttribute('aria-label', 'Lineage');
    for (const r of roots) pick.append(new Option(`${r.k.name} lineage${r.pop ? '' : ' †'} (${plural(r.n.length, 'kind')})`, String(r.k.id), false, r.k.id === state.root));
    pick.addEventListener('change', () => {
      state.root = Number(pick.value);
      draw();
    });

    const linked: Chart[] = [];
    const chart = (only?: (id: number) => boolean): Kid => {
      const all = days.map((r) => ({ r, g: meanGenes(r, only) })).filter((x): x is { r: DayRecord; g: number[] } => x.g !== null);
      if (all.length < 2) return el('p', 'note ev-empty', 'There are not yet two recorded days with these animals alive to compare.');
      // Hundreds of points draw as well as thousands.
      const every = Math.max(1, Math.ceil(all.length / 900));
      const pts = all.filter((_, i) => i % every === 0 || i === all.length - 1);
      const base = pts[0].g;
      const change = state.mode === 'change';
      const own = pts.map((p) => p.r.tick);
      const c = timeChart({
        kind: 'lines',
        series: GROUPS[state.group].genes.map((g, k) => ({ name: GENE_NAMES[g], color: HUES[k], values: pts.map((p) => (change ? p.g[g] - base[g] : p.g[g])) })),
        fmt: (n) => (change ? `${n > 0.049 ? '+' : n < -0.049 ? '−' : ''}${Math.abs(n).toFixed(1)}` : n.toFixed(0)),
        x: own,
        ticks: yearTicks(pts.map((p) => p.r)),
        head: (i) => [dayLabel(own[i]), change ? `change since ${day(own[0])}` : 'average, 0–100'],
        rowLabel: (i) => dayLabel(own[i]),
        height: 230,
        zeroBased: false,
        focusable: true,
      });
      linked.push(c);
      return c.el;
    };
    const rootName = state.root === null ? '' : nameOf(state.root);
    body.replaceChildren(
      el('div', 'ev-tools', groups, mode, el('label', 'picker', el('span', 'label', 'Lineage'), pick)),
      el(
        'div',
        'pair',
        el('div', '', el('h3', '', 'The whole fauna'), chart()),
        el('div', '', el('h3', '', `The ${rootName} and everything descended from them`), state.root === null ? null : chart((id) => lineage.get(id) === state.root)),
      ),
      el('p', 'note ev-after', 'The averages count every creature alive, so a line moves both when a kind evolves and when one kind outgrows another. Swimming, wings and neck did not exist in the earliest records and are drawn there as 0.'),
    );
    const unread = chain.length - yearsRead;
    if (unread > 0) {
      const more = el('button', 'btn ghost fit', `Read ${Math.min(unread, YEARS_AT_ONCE)} earlier years`);
      more.addEventListener('click', async () => {
        more.disabled = true;
        more.textContent = 'Reading…';
        yearsRead += YEARS_AT_ONCE;
        await readDays();
        redrawTree();
        draw();
      });
      body.append(more);
    }
  };
  draw();
  return section('How traits have drifted', movers(), body);
}

/** One sentence on what has moved most, from the first recorded day to the last. */
function movers(): string {
  const a = days.length ? meanGenes(days[0]) : null;
  const b = days.length ? meanGenes(days[days.length - 1]) : null;
  if (!a || !b || days.length < 2) return 'Average genes of the living, each on a scale of 100.';
  const looksOnly: number[] = [Gene.Hue, Gene.Pattern];
  const top = GENE_NAMES.map((name, g) => ({ name, g, d: b[g] - a[g] })).filter((m) => !looksOnly.includes(m.g)).sort((x, y) => Math.abs(y.d) - Math.abs(x.d)).filter((m) => Math.abs(m.d) >= 1).slice(0, 3);
  if (!top.length) return `Since ${day(days[0].tick)} no average trait has moved by a whole point out of 100.`;
  return `Between ${day(days[0].tick)} and ${day(days[days.length - 1].tick)}, the average creature’s ${list(top.map((m) => `${m.name.toLowerCase()} has ${m.d > 0 ? 'risen' : 'fallen'} ${Math.abs(m.d).toFixed(0)}`))} points out of 100.`;
}

// ---------------------------------------------------------------- island ---
const FORM_NAMES: Record<string, string> = { uplift: 'Rising coast', delta: 'River delta', islet: 'Islet', lava: 'Lava shore' };
const FORM_ICONS: Record<string, string> = { uplift: '⛰', delta: '∴', islet: '🏝', lava: '🌋' };

function islandSection(): HTMLElement {
  const land = [...chain.slice(0, -yearsRead).map((y) => y.end), ...days].map((r) => ({ t: r.tick, n: r.land.cells }));
  const moved = land.some((p) => p.n !== land[0].n);
  const out: Kid[] = [];
  const newest = land[land.length - 1];
  if (geology) {
    const g = geology;
    const change = g.landCells - g.foundedLand;
    const islets = g.landforms.filter((f) => f.kind === 'islet' && f.risen);
    const joined = islets.filter((f) => f.joined).length;
    const rising = g.landforms.filter((f) => f.grown < 1);
    out.push(
      el(
        'div',
        'tiles',
        tile('Land now', `${int(g.landCells)} cells`, `on a map ${int(g.size)} cells across`),
        tile('Since it began to grow', `${change >= 0 ? '+' : '−'}${int(Math.abs(change))} cells`, `${change >= 0 ? '+' : '−'}${((Math.abs(change) / Math.max(1, g.foundedLand)) * 100).toFixed(1)}% on the founding ${int(g.foundedLand)}`),
        tile('Named islets', String(islets.length), islets.length ? `${list(islets.slice(-3).map((f) => f.name ?? 'unnamed'))}${joined ? `; ${joined} since joined to the island` : ''}` : 'none so far'),
        tile('Still rising', String(rising.length), rising.length ? 'places, on land or under the sea' : 'nowhere at present'),
      ),
    );
  } else if (newest) {
    out.push(el('div', 'tiles', tile('Land', `${int(newest.n)} cells`, moved ? '' : `unchanged on every one of ${int(land.length)} recorded days`)));
  }
  const began = events.find((e) => e.type === 'new_era' && e.detail?.continues === true);
  const born = Number(began?.detail.land ?? 0) - Number(began?.detail.previousLand ?? 0);
  if (began && born > 0) out.push(el('p', 'note ev-after', `When the map was widened on ${day(began.simTick)}, ${int(born)} cells of new coast had already risen. That step is the new map, not one day’s growth.`));
  const pins = events.filter((e) => ['islet', 'land_bridge', 'new_era', 'eruption'].includes(e.type)).map((e) => ({ x: e.simTick, icon: EVENT_ICONS[e.type], title: e.title }));
  if (moved && land.length > 1) {
    const every = Math.max(1, Math.ceil(land.length / 900));
    const pts = land.filter((_, i) => i % every === 0 || i === land.length - 1);
    out.push(
      el('h3', '', 'Land above the sea, in cells'),
      timeChart({ kind: 'lines', series: [{ name: 'Land', color: HUES[3], values: pts.map((p) => p.n) }], fmt: int, x: pts.map((p) => p.t), ticks: yearTicks(pts.map((p) => ({ tick: p.t }) as DayRecord)), head: (i) => [dayLabel(pts[i].t)], rowLabel: (i) => dayLabel(pts[i].t), height: 220, zeroBased: false, pins: pins.filter((p) => p.icon !== EVENT_ICONS.eruption || pins.length < 20) }).el,
    );
  }
  if (geology && geology.landforms.length) out.push(el('div', 'pair ev-land', landMap(geology), landList(geology)));
  else if (geology) out.push(el('p', 'note ev-empty', 'No new land has begun to rise yet.'));
  return section('The island itself', geology ? 'Sea floor rises, rivers build deltas, lava reaches the shore and islets come up offshore. New land means new places to live.' : land.length > 1 && !moved ? 'This island’s coastline has been the same since it was founded, so there is no growth to show.' : land.length ? null : 'No day has been recorded yet, so there is no growth to show.', ...out);
}

/** Landforms worth pointing out: whatever is still rising, and the named islets. Finished coast is simply coast. */
const notable = (g: Geology) => g.landforms.filter((f) => f.grown < 1 || f.kind === 'islet');

/** Where the land is changing, on the latest picture of the island. */
function landMap(g: Geology): HTMLElement {
  const box = el('div', 'ev-map');
  const pic = pictures.filter((p) => p.image).pop();
  if (pic?.image) {
    const img = el('img');
    img.src = DATA + pic.image;
    img.alt = `The island from above on ${pic.date}`;
    img.loading = 'lazy';
    box.append(img);
  }
  const root = svg('svg', { viewBox: `0 0 ${g.size} ${g.size}`, 'aria-hidden': 'true' });
  for (const f of notable(g)) {
    const c = svg('circle', { cx: f.x, cy: f.y, r: Math.max(f.r, g.size / 70), class: `form ${f.kind}` });
    const t = svg('title');
    t.textContent = `${f.name ?? FORM_NAMES[f.kind] ?? f.kind}: ${Math.round(f.grown * 100)}% risen`;
    c.append(t);
    root.append(c);
    if (f.name) {
      const label = svg('text', { x: f.x, y: f.y - Math.max(f.r, g.size / 70) - 8, class: 'formname', 'text-anchor': f.x > g.size * 0.85 ? 'end' : f.x < g.size * 0.15 ? 'start' : 'middle' });
      label.textContent = f.name;
      root.append(label);
    }
  }
  box.append(root);
  return el('div', '', el('h3', '', 'Where it is growing'), box, pic ? el('p', 'note ev-after', `Picture of ${pic.date}.`) : null);
}

function landList(g: Geology): HTMLElement {
  const rows = notable(g).sort((a, b) => Number(a.grown >= 1) - Number(b.grown >= 1) || b.grown - a.grown || b.bornTick - a.bornTick);
  const done = g.landforms.length - rows.length;
  const ul = el('ul', 'ev-forms');
  const add = (from: number, to: number) => {
    for (const f of rows.slice(from, to)) {
      const fill = el('i');
      fill.style.width = `${Math.round(Math.min(1, f.grown) * 100)}%`;
      ul.append(el('li', '', el('span', 'turn-icon', FORM_ICONS[f.kind] ?? '•'), el('div', '', el('b', '', f.name ?? FORM_NAMES[f.kind] ?? cap(f.kind)), el('small', '', `${f.name ? `${FORM_NAMES[f.kind] ?? cap(f.kind)} · ` : ''}began ${day(f.bornTick)}`)), el('div', 'ev-progress', fill), el('em', '', f.joined ? 'joined' : f.grown >= 1 ? 'risen' : `${Math.round(f.grown * 100)}%`)));
    }
  };
  add(0, 10);
  const wrap = el('div', '', el('h3', '', rows.length ? 'Rising now, and named islets' : 'Nothing is rising now'), rows.length ? ul : null);
  if (done) wrap.append(el('p', 'note', `${plural(done, 'more stretch', 'more stretches')} of coast ${done === 1 ? 'has' : 'have'} finished rising and ${done === 1 ? 'is' : 'are'} now ordinary land.`));
  if (rows.length > 10) {
    const more = el('button', 'chip', `Show the other ${rows.length - 10}`);
    more.addEventListener('click', () => {
      add(10, rows.length);
      more.remove();
    });
    wrap.append(more);
  }
  return wrap;
}

// ------------------------------------------------------------------ page ---
function section(title: string, note: string | null, ...body: Kid[]): HTMLElement {
  return el('section', 'card-section', el('h2', '', title), note ? el('p', 'note', note) : null, ...body);
}
function tile(label: string, value: string, sub = ''): HTMLElement {
  return el('div', 'tile', el('div', 'k', label), el('div', 'v', value), sub ? el('div', 'd', sub) : null);
}

function hero(): HTMLElement {
  const living = kinds.filter(alive);
  const castaways = kinds.filter((k) => k.origin === 'sea');
  const founders = kinds.filter((k) => !parentOf(k) && k.origin !== 'sea');
  const arose = kinds.length - founders.length - castaways.length;
  const deepest = Math.max(0, ...living.map((k) => ancestry(k).length - 1));
  const crosses = kinds.filter((k) => k.hybridOf).length;
  const newest = kinds[kinds.length - 1];
  const title = !living.length ? 'Every branch has ended' : arose ? `${plural(living.length, 'kind')} alive, from ${plural(founders.length, 'founder')}` : `${plural(living.length, 'founding kind')}, and no new one yet`;
  const gone = kinds.length - living.length;
  return el(
    'section',
    'ev-hero',
    el('div', 'eyebrow', 'Evolution'),
    el('h1', '', title),
    el(
      'p',
      'ev-lede',
      arose ? `${plural(arose, 'new kind has', 'new kinds have')} arisen on the island${gone ? ` and ${plural(gone, 'kind has', 'kinds have')} died out` : ''}. The newest are the ${newest.name}, who split off on ${day(newest.originTick)}.` : 'New kinds appear when a population drifts far enough from its founders, which takes several world years.',
    ),
    el(
      'div',
      'tiles',
      tile('Kinds so far', int(kinds.length), `${plural(founders.length, 'founder')}, ${int(arose)} arose since${castaways.length ? `, ${int(castaways.length)} washed ashore` : ''}`),
      tile('Alive today', int(living.length), `${int(living.reduce((a, k) => a + k.population, 0))} creatures`),
      tile('Longest line', plural(deepest, 'split'), 'between a founder and a living kind'),
      tile('Crosses', int(crosses), crosses ? 'kinds with two parent kinds' : 'no two kinds have founded a third'),
    ),
  );
}

function render(): void {
  const main = $('ev-main');
  main.replaceChildren(hero(), treeSection(), milestones(), traitsSection(), islandSection());
  redrawTree();
  const scroller = document.querySelector('.tree')!;
  scroller.scrollLeft = scroller.scrollWidth;
  if (state.kind === null && !phone.matches) state.kind = kinds.filter(alive).sort((a, b) => b.population - a.population)[0]?.id ?? null;
  choose(state.kind);
}

async function start(): Promise<void> {
  try {
    file = await getJson<SpeciesFile>('species.json');
  } catch {
    $('ev-loading').textContent = 'The family records could not be read. They are published with each run; try again shortly.';
    return;
  }
  $('ev-world-date').textContent = dayLabel(Math.max(1, file.tick));
  if (!file.species.length) {
    $('ev-loading').textContent = 'No kind of creature has lived here yet. The first appear with the next run.';
    return;
  }
  relate();
  [geology, events, index, pictures] = await Promise.all([
    getJson<Geology | null>('geology.json').catch(() => null),
    getJson<EventFile[]>('events.json').catch(() => [] as EventFile[]),
    getJson<Index>('history/index.json').catch(() => null),
    getJson<Picture[]>('days.json').catch(() => [] as Picture[]),
  ]);
  pictures.sort((a, b) => a.date.localeCompare(b.date));
  // An earlier island numbered its kinds from 1 too: keep only what has happened since the last fresh start.
  const restart = events.filter((e) => e.type === 'new_era' && e.detail?.continues !== true).reduce((a, e) => Math.max(a, e.id), 0);
  events = events.filter((e) => e.id >= restart);
  if (index) {
    $('ev-sync').textContent = `Last day recorded ${new Date(index.updatedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    const eras = islands(index.years).pop() ?? [];
    chain = index.years.filter((y) => eras.includes(y.era));
    await readDays();
  }
  state.filter = kinds.length > 40 ? 'living' : 'all';
  readHash();
  render();
  restoreScroll();
  watchWorld(DATA);
  window.addEventListener('hashchange', () => {
    const before = state.kind;
    readHash();
    if (state.kind !== before) choose(state.kind);
    else redrawTree();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && phone.matches && state.kind !== null) closeSheet();
  });
  phone.addEventListener('change', () => document.body.classList.toggle('ev-sheet-open', state.kind !== null && phone.matches));
}

showCurrentPage();
void start();
