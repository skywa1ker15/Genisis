/**
 * Time charts shared by the Chronicle and the History pages: stacked areas,
 * lines and stacked bars over a run of records, each with a legend, a
 * crosshair, one tooltip listing every series and the figures as a table.
 * Plain SVG, no library.
 */
export type Kid = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k) e.append(k);
  return e;
}
const SVG = 'http://www.w3.org/2000/svg';
export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export const SURFACE = '#10161e';
/** Categorical colours, assigned in this fixed order (validated for the dark surface). */
export const HUES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
export const OTHER = '#6b7785';

// One tooltip for the whole page.
let tip: HTMLElement | null = null;
export function showTip(x: number, y: number, build: (box: HTMLElement) => void): void {
  if (!tip) {
    tip = document.getElementById('st-tip') ?? document.body.appendChild(el('div', 'st-tip'));
    tip.classList.add('st-tip');
  }
  tip.replaceChildren();
  build(tip);
  tip.hidden = false;
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, x + 16))}px`;
  tip.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, y - h - 12))}px`;
}
export const hideTip = () => {
  if (tip) tip.hidden = true;
};

export interface Series {
  name: string;
  color: string;
  values: number[];
}
export interface Pin {
  x: number;
  icon: string;
  title: string;
}
export interface ChartSpec {
  kind: 'lines' | 'stack' | 'bars';
  series: Series[];
  fmt: (n: number) => string;
  /** Where each record sits along the axis (time, or a day number). */
  x: number[];
  /** Candidate axis labels; the chart keeps as many as fit. */
  ticks: { x: number; label: string }[];
  /** Tooltip heading for a record: a title and an optional second line. */
  head: (i: number) => [string, string?];
  /** First column of the table of figures. */
  rowLabel: (i: number) => string;
  tableHead?: string;
  height?: number;
  /** Runs of records to shade (e.g. droughts), as [first, last] indexes. */
  bands?: [number, number][];
  pins?: Pin[];
  /** Let the reader pick one series out by tapping its legend entry. */
  focusable?: boolean;
  zeroBased?: boolean;
  /** The series are shares that always add up to one. */
  whole?: boolean;
  /** The pointer moved to a record, or a record was clicked. */
  onHover?: (i: number) => void;
  onPick?: (i: number) => void;
}
export interface Chart {
  el: HTMLElement;
  /** Move the crosshair to a record. */
  mark: (i: number) => void;
}

/** Where pins would pile up, the rarer sort keeps its place and speaks for its neighbours too. */
function roomFor(pins: Pin[], xOf: (t: number) => number): Pin[] {
  const often = (p: Pin) => pins.filter((q) => q.icon === p.icon).length;
  const kept: Pin[] = [];
  for (const p of pins.map((q) => ({ q, n: often(q) })).sort((a, b) => a.n - b.n).map((a) => a.q)) {
    const near = kept.find((k) => Math.abs(xOf(k.x) - xOf(p.x)) < 13);
    if (!near) kept.push({ ...p });
    else if (near.title.split('\n').length < 6) near.title += `\n${p.title}`;
  }
  return kept;
}

/** Three to six round values between two limits, for grid lines people can read. */
function roundSteps(lo: number, hi: number): number[] {
  const rough = (hi - lo) / 4;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = (unit >= 10 || unit < 1 ? [1, 2, 2.5, 5, 10] : [1, 2, 5, 10]).map((k) => k * unit).find((k) => k >= rough) ?? 10 * unit;
  const out: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-6; k++) out.push(k * step || 0); // never minus zero
  return out;
}

export function timeChart(spec: ChartSpec): Chart {
  const wrap = el('div', 'st-chart');
  const legend = el('div', 'st-legend');
  const plot = el('div', 'st-plot');
  wrap.append(legend, plot);
  if (spec.onPick) plot.classList.add('pick');
  let focus = -1;
  let at = spec.x.length - 1;
  const n = spec.x.length;
  const H = spec.height ?? 240;
  const x0 = spec.x[0];
  const x1 = Math.max(x0 + 1e-9, spec.x[n - 1]);
  const stacked = spec.kind !== 'lines';
  const totals = spec.x.map((_, i) => spec.series.reduce((a, s) => a + s.values[i], 0));
  const hi = Math.max(1e-9, ...(stacked ? totals : spec.series.flatMap((s) => s.values)));
  const loRaw = stacked || spec.zeroBased !== false ? 0 : Math.min(...spec.series.flatMap((s) => s.values));
  const pad = spec.whole ? 0 : (hi - loRaw) * 0.08 || 1;
  const lo = loRaw === 0 ? 0 : loRaw - pad;
  const top = spec.whole ? 1 : hi + pad;
  let cross: SVGLineElement | null = null;
  let dots: SVGCircleElement[] = [];
  let xOf: (t: number) => number = () => 0;
  let yOf: (v: number) => number = () => 0;

  const drawLegend = () => {
    legend.replaceChildren();
    if (spec.series.length < 2) return;
    spec.series.forEach((s, k) => {
      const sw = el('i', spec.kind === 'lines' ? 'line' : 'box');
      sw.style.background = s.color;
      const b = el(spec.focusable ? 'button' : 'span', `st-key${focus >= 0 && focus !== k ? ' dim' : ''}`, sw, s.name);
      if (spec.focusable) {
        (b as HTMLButtonElement).title = 'Show only this one';
        b.addEventListener('click', () => {
          focus = focus === k ? -1 : k;
          drawLegend();
          draw();
        });
      }
      legend.append(b);
    });
  };

  const draw = () => {
    if (!plot.isConnected) return; // a chart that has since been replaced
    const W = Math.max(280, plot.clientWidth);
    const m = { l: 48, r: 14, t: spec.pins?.length ? 26 : 10, b: 24 };
    const iw = W - m.l - m.r;
    const ih = H - m.t - m.b;
    xOf = (t) => m.l + (n > 1 ? (t - x0) / (x1 - x0) : 0.5) * iw;
    yOf = (v) => m.t + ih - ((v - lo) / (top - lo)) * ih;
    const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
    root.append(svg('line', { x1: m.l, x2: W - m.r, y1: yOf(lo), y2: yOf(lo), class: 'axis' }));
    let said = '';
    for (const v of roundSteps(lo, top)) {
      const y = yOf(v);
      if (spec.fmt(v) === said) continue; // small ranges can round to the same words
      said = spec.fmt(v);
      if (v !== lo) root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: 'grid' }));
      const t = svg('text', { x: m.l - 8, y: y + 4, class: 'tick', 'text-anchor': 'end' });
      t.textContent = spec.fmt(v);
      root.append(t);
    }
    // Where values fall either side of nothing, show where nothing is.
    if (lo < 0 && top > 0) root.append(svg('line', { x1: m.l, x2: W - m.r, y1: yOf(0), y2: yOf(0), class: 'axis' }));
    const inRange = spec.ticks.filter((t) => t.x >= x0 && t.x <= x1);
    const every = Math.max(1, Math.ceil(inRange.length / Math.max(2, Math.floor(iw / 76))));
    inRange.forEach((t, k) => {
      if (k % every) return;
      const x = xOf(t.x);
      const lab = svg('text', { x, y: H - 6, class: 'tick', 'text-anchor': 'middle' });
      lab.textContent = t.label;
      root.append(svg('line', { x1: x, x2: x, y1: m.t + ih, y2: m.t + ih + 4, class: 'axis' }), lab);
    });
    for (const [a, b] of spec.bands ?? []) {
      const bx0 = xOf(spec.x[a]);
      const bx1 = xOf(spec.x[b]);
      root.append(svg('rect', { x: bx0, y: m.t, width: Math.max(3, bx1 - bx0), height: ih, class: 'band' }));
    }
    const shown = (k: number) => (focus < 0 || focus === k ? 1 : 0.16);
    const px = spec.x.map((t) => xOf(t).toFixed(1));
    if (spec.kind === 'stack') {
      const base = spec.x.map(() => 0);
      spec.series.forEach((s, k) => {
        const up = px.map((x, i) => `${x},${yOf(base[i] + s.values[i]).toFixed(1)}`);
        const down = px.map((x, i) => `${x},${yOf(base[i]).toFixed(1)}`).reverse();
        root.append(svg('polygon', { points: [...up, ...down].join(' '), fill: s.color, stroke: SURFACE, 'stroke-width': n > 160 ? 0.6 : 1.5, 'stroke-linejoin': 'round', opacity: shown(k) }));
        s.values.forEach((v, i) => (base[i] += v));
      });
    } else if (spec.kind === 'bars') {
      const gaps = spec.x.slice(1).map((t, i) => xOf(t) - xOf(spec.x[i]));
      const bw = Math.max(4, Math.min(26, (gaps.length ? Math.min(...gaps) : 26) - 2));
      spec.x.forEach((t, i) => {
        let acc = 0;
        spec.series.forEach((s, k) => {
          const v = s.values[i];
          if (v <= 0) return;
          const y1 = yOf(acc + v);
          const hgt = Math.max(0, yOf(acc) - y1 - 2);
          if (hgt > 0) root.append(svg('rect', { x: xOf(t) - bw / 2, y: y1 + 1, width: bw, height: hgt, rx: Math.min(3, hgt / 2), fill: s.color, opacity: shown(k) }));
          acc += v;
        });
      });
    } else {
      spec.series.forEach((s, k) => {
        const d = px.map((x, i) => `${i ? 'L' : 'M'}${x},${yOf(s.values[i]).toFixed(1)}`).join(' ');
        root.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', opacity: shown(k) }));
      });
    }
    for (const p of roomFor((spec.pins ?? []).filter((q) => q.x >= x0 && q.x <= x1), xOf)) {
      const x = xOf(p.x);
      root.append(svg('line', { x1: x, x2: x, y1: 20, y2: m.t + ih, class: 'pinline' }));
      const g = svg('text', { x, y: 15, class: 'pin', 'text-anchor': 'middle' });
      g.textContent = p.icon;
      const title = svg('title');
      title.textContent = p.title;
      g.append(title);
      root.append(g);
    }
    cross = svg('line', { y1: m.t, y2: m.t + ih, class: 'cross' });
    root.append(cross);
    dots = spec.kind === 'lines' ? spec.series.map((s) => svg('circle', { r: 4.5, fill: s.color, stroke: SURFACE, 'stroke-width': 2 })) : [];
    root.append(...dots);
    plot.replaceChildren(root);
    mark(at);
  };

  const mark = (i: number) => {
    at = Math.max(0, Math.min(n - 1, i));
    if (!cross) return;
    const x = xOf(spec.x[at]);
    cross.setAttribute('x1', String(x));
    cross.setAttribute('x2', String(x));
    dots.forEach((d, k) => {
      d.setAttribute('cx', String(x));
      d.setAttribute('cy', String(yOf(spec.series[k].values[at])));
    });
  };

  const nearest = (clientX: number) => {
    const x = clientX - plot.getBoundingClientRect().left;
    let best = 0;
    let bd = Infinity;
    spec.x.forEach((t, i) => {
      const d = Math.abs(xOf(t) - x);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    return best;
  };
  plot.addEventListener('pointermove', (e) => {
    const i = nearest(e.clientX);
    if (spec.onHover) spec.onHover(i);
    else mark(i);
    showTip(e.clientX, e.clientY, (box) => {
      const [title, sub] = spec.head(i);
      box.append(el('div', 'st-tip-head', title));
      if (sub) box.append(el('div', 'st-tip-sub', sub));
      const order = spec.series.map((s) => s).filter((s) => s.values[i] > 0 || spec.kind === 'lines');
      if (stacked) order.reverse();
      for (const s of order.slice(0, 10)) {
        const key = el('i', '');
        key.style.background = s.color;
        box.append(el('div', 'st-tip-row', key, el('b', '', spec.fmt(s.values[i])), el('span', '', s.name)));
      }
      if (stacked && spec.series.length > 1) box.append(el('div', 'st-tip-row total', el('i', ''), el('b', '', spec.fmt(totals[i])), el('span', '', 'in all')));
      if (spec.onPick) box.append(el('div', 'st-tip-sub', 'Click to open this day'));
    });
  });
  plot.addEventListener('pointerleave', hideTip);
  if (spec.onPick) plot.addEventListener('click', (e) => spec.onPick!(nearest(e.clientX)));

  // The same figures as a table, for anyone who would rather read than hover.
  const details = el('details', 'st-table');
  details.append(el('summary', '', 'Show the figures'));
  details.addEventListener('toggle', () => {
    if (details.querySelector('table')) return;
    const table = el('table');
    table.append(el('tr', '', el('th', '', spec.tableHead ?? 'World date'), ...spec.series.map((s) => el('th', '', s.name))));
    spec.x.forEach((_, i) => table.append(el('tr', '', el('td', '', spec.rowLabel(i)), ...spec.series.map((s) => el('td', '', spec.fmt(s.values[i]))))));
    details.append(el('div', 'st-table-scroll', table));
  });
  wrap.append(details);

  drawLegend();
  new ResizeObserver(() => draw()).observe(plot);
  return { el: wrap, mark };
}
