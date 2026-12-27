/**
 * The daily timeline: one picture of the island per real day, drawn by the
 * daily GitHub run, with a timelapse, a before/after divider and a map of what
 * changed. Reads only static files published next to the app.
 */
import './style.css';
import './pages.css';
import './timeline.css';
import { restoreScroll, watchWorld } from './live.ts';
import { DATA, islands, mapShift, showCurrentPage } from './records.ts';

interface Day {
  date: string;
  version: number;
  simTick: number;
  worldDate: string;
  population: number;
  species: number;
  vegCover: number;
  meanTemp: number;
  drought: boolean;
  fires: number;
  storms: number;
  births: number;
  deaths: number;
  /** Absent before era 2. */
  mutations?: number;
  hybrids?: number;
  era?: number;
  image: string | null;
  highlights: { title: string; significance: number; type: string }[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('tl-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
const range = $<HTMLInputElement>('tl-range');
const split = $<HTMLInputElement>('tl-split');

let days: Day[] = [];
let frames: number[] = []; // indices into days that have a picture
let pos = 0; // index into frames
let mode: 'day' | 'compare' | 'changes' = 'day';
let playing = 0;
const images = new Map<string, Promise<HTMLImageElement>>();

function load(src: string): Promise<HTMLImageElement> {
  let p = images.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Could not load ${src}`));
      img.src = `${DATA}${src}`;
    });
    images.set(src, p);
  }
  return p;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

function ago(ms: number): string {
  const m = Math.round((Date.now() - ms) / 60_000);
  if (m < 2) return 'just now';
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

// ----------------------------------------------------------------- drawing ---
/** Say so when the picture needs a word of explanation: a new era, or nothing to compare with. */
function note(cur: Day, inset: boolean): void {
  const i = days.indexOf(cur);
  const before = i > 0 ? days[i - 1] : null;
  const changed = before && eraOf(before) !== eraOf(cur);
  const parts: string[] = [];
  if (changed && sameIsland(before, cur)) parts.push(`Era ${eraOf(cur)} began: the same island, animals and calendar, on a larger map.`);
  else if (changed) parts.push(`Era ${eraOf(cur)} began: a new island, so nothing here follows from the day before.`);
  if (inset) parts.push('Drawn on the smaller map of its day; the plain sea around it was not part of the world yet.');
  if (mode !== 'day' && !before) parts.push('This is the first picture, so there is no earlier one to set beside it.');
  $('tl-note').textContent = parts.join(' ');
  $('tl-note').hidden = !parts.length;
}

function tag(text: string, side: 'left' | 'right'): void {
  ctx.save();
  ctx.font = `600 ${Math.round(canvas.width / 34)}px system-ui, sans-serif`;
  const w = ctx.measureText(text).width + 16;
  const x = side === 'left' ? 10 : canvas.width - w - 10;
  ctx.fillStyle = 'rgba(6,9,13,0.72)';
  ctx.fillRect(x, 10, w, canvas.width / 22);
  ctx.fillStyle = '#e9edf1';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 8, 10 + canvas.width / 44);
  ctx.restore();
}

/** Greenness of every pixel, lightly blurred so single creatures do not show as change. */
function greenness(img: HTMLImageElement | HTMLCanvasElement): Float32Array {
  const c = document.createElement('canvas');
  c.width = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  c.height = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  const g = c.getContext('2d')!;
  g.drawImage(img, 0, 0);
  const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
  const raw = new Float32Array(width * height);
  for (let i = 0; i < raw.length; i++) raw[i] = data[i * 4 + 1] - (data[i * 4] + data[i * 4 + 2]) / 2;
  const out = new Float32Array(raw.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          s += raw[yy * width + xx];
          n++;
        }
      }
      out[y * width + x] = s / n;
    }
  }
  return out;
}

/** The eras that share one unbroken history with this day's. */
let groups: number[][] = [];
const eraOf = (d: Day) => d.era ?? 1;
const groupOf = (d: Day) => groups.find((g) => g.includes(eraOf(d))) ?? [eraOf(d)];
const sameIsland = (a: Day, b: Day) => groupOf(a) === groupOf(b);

/**
 * A later era can carry the same island on over a larger map. Every picture of
 * that island is laid out on its largest map, so the land stays put from day to
 * day instead of jumping in size.
 */
const framed = new Map<HTMLImageElement, HTMLCanvasElement>();
async function frame(day: Day): Promise<{ pic: HTMLImageElement | HTMLCanvasElement; size: number; inset: boolean }> {
  const img = await load(day.image!);
  const last = days.filter((d) => d.image && sameIsland(d, day)).pop()!;
  const size = last === day ? img.naturalWidth : (await load(last.image!)).naturalWidth;
  if (img.naturalWidth >= size) return { pic: img, size: img.naturalWidth, inset: false };
  let c = framed.get(img);
  if (!c) {
    c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d')!;
    // The older map ends in open sea: carry its colour out to the edge.
    const o = Math.round(mapShift(img.naturalWidth, size));
    g.drawImage(img, 0, 0, 1, 1, 0, 0, size, size);
    g.drawImage(img, o, o);
    framed.set(img, c);
    // Large bitmaps add up on a phone: keep only the latest few.
    if (framed.size > 4) framed.delete(framed.keys().next().value!);
  }
  return { pic: c, size, inset: true };
}

let drawToken = 0;
async function draw(): Promise<void> {
  const token = ++drawToken;
  $('tl-empty').hidden = frames.length > 0;
  if (!frames.length) return;
  const cur = days[frames[pos]];
  const prev = pos > 0 && sameIsland(days[frames[pos - 1]], cur) ? days[frames[pos - 1]] : null;
  const now = await frame(cur);
  const before = prev && mode !== 'day' ? (await frame(prev)).pic : null;
  if (token !== drawToken) return;
  const img = now.pic;
  if (canvas.width !== now.size) canvas.width = canvas.height = now.size;
  note(cur, now.inset);
  split.hidden = mode !== 'compare' || !before;
  $('tl-legend').hidden = mode !== 'changes' || !before;

  if (mode === 'compare' && before) {
    const cut = Math.round((Number(split.value) / 1000) * canvas.width);
    ctx.drawImage(img, 0, 0);
    ctx.drawImage(before, 0, 0, cut, canvas.height, 0, 0, cut, canvas.height);
    ctx.fillStyle = '#e8b45a';
    ctx.fillRect(cut - 1, 0, 2, canvas.height);
    tag(fmtDate(prev!.date), 'left');
    tag(fmtDate(cur.date), 'right');
    return;
  }
  if (mode === 'changes' && before) {
    const a = greenness(before);
    const b = greenness(img);
    ctx.drawImage(img, 0, 0);
    const out = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const d = out.data;
    for (let i = 0; i < a.length; i++) {
      const o = i * 4;
      const grey = (d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11) * 0.55;
      const delta = b[i] - a[i];
      const t = Math.min(1, Math.max(0, (Math.abs(delta) - 3) / 18));
      const [r, g, bl] = delta > 0 ? [125, 255, 154] : [255, 122, 77];
      d[o] = grey + (r - grey) * t;
      d[o + 1] = grey + (g - grey) * t;
      d[o + 2] = grey + (bl - grey) * t;
    }
    ctx.putImageData(out, 0, 0);
    tag(`${fmtDate(prev!.date)} → ${fmtDate(cur.date)}`, 'left');
    return;
  }
  ctx.drawImage(img, 0, 0);
}

// -------------------------------------------------------------- side panel ---
function card(label: string, value: string, delta: number | null, fmt: (n: number) => string): HTMLElement {
  const c = el('div', 'tl-card');
  c.append(el('div', 'k', label), el('div', 'v', value));
  if (delta !== null) {
    const d = el('div', `d ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`, `${delta > 0 ? '+' : delta < 0 ? '−' : '±'}${fmt(Math.abs(delta))} vs day before`);
    c.append(d);
  }
  return c;
}

function renderSide(): void {
  const di = frames.length ? frames[pos] : days.length - 1;
  const cur = days[di];
  if (!cur) return;
  const prev = di > 0 && sameIsland(days[di - 1], cur) ? days[di - 1] : null;
  const int = (n: number) => Math.round(n).toLocaleString();
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  $('tl-cards').replaceChildren(
    card('Creatures', int(cur.population), prev ? cur.population - prev.population : null, int),
    card('Species alive', int(cur.species), prev ? cur.species - prev.species : null, int),
    card('Plant cover', pct(cur.vegCover), prev ? cur.vegCover - prev.vegCover : null, pct),
    card('Births', int(cur.births), null, int),
    card('Deaths', int(cur.deaths), null, int),
    ...(cur.mutations != null ? [card('Mutations', int(cur.mutations), null, int)] : []),
    ...(cur.hybrids != null ? [card('Hybrid births', int(cur.hybrids), null, int)] : []),
    card('Mean temp', `${cur.meanTemp.toFixed(1)} °C`, prev ? cur.meanTemp - prev.meanTemp : null, (n) => `${n.toFixed(1)}°`),
  );
  $('tl-date').textContent = fmtDate(cur.date);
  $('tl-wdate').textContent = `· ${cur.era && cur.era > 1 ? `Era ${cur.era} · ` : ''}${cur.worldDate}${cur.drought ? ' · drought' : ''}${cur.fires ? ` · ${cur.fires} fire${cur.fires > 1 ? 's' : ''}` : ''}`;
  const list = $('tl-highlights');
  list.replaceChildren();
  if (!cur.highlights.length) list.append(Object.assign(el('li', 'none'), { textContent: 'A quiet day on the island.' }));
  for (const h of cur.highlights) {
    const li = el('li');
    li.append(el('span', `sig s${h.significance}`), el('span', '', h.title));
    list.append(li);
  }
  renderCharts(di);
}

const SERIES: { key: keyof Day; label: string; colour: string; fmt: (n: number) => string }[] = [
  { key: 'population', label: 'Creatures', colour: '#e8b45a', fmt: (n) => Math.round(n).toLocaleString() },
  { key: 'vegCover', label: 'Plant cover', colour: '#6fcf8e', fmt: (n) => `${(n * 100).toFixed(1)}%` },
  { key: 'species', label: 'Species alive', colour: '#8fb8ff', fmt: (n) => String(n) },
  { key: 'meanTemp', label: 'Mean temperature', colour: '#ef8b6b', fmt: (n) => `${n.toFixed(1)} °C` },
];

function renderCharts(selected: number): void {
  const box = $('tl-charts');
  box.replaceChildren();
  const NS = 'http://www.w3.org/2000/svg';
  for (const s of SERIES) {
    const vals = days.map((d) => Number(d[s.key]));
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    const span = hi - lo || 1;
    const W = 300;
    const X = (i: number) => (days.length > 1 ? (i / (days.length - 1)) * W : W / 2);
    const Y = (v: number) => 58 - ((v - lo) / span) * 50;
    const wrap = el('div', 'tl-chart');
    const k = el('div', 'k');
    k.append(el('span', '', s.label), el('b', '', s.fmt(vals[selected])));
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} 64`);
    svg.setAttribute('preserveAspectRatio', 'none');
    const area = document.createElementNS(NS, 'path');
    const line = vals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
    area.setAttribute('d', `${line} L${X(vals.length - 1)},64 L${X(0)},64 Z`);
    area.setAttribute('fill', s.colour);
    area.setAttribute('opacity', '0.14');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', line);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', s.colour);
    path.setAttribute('stroke-width', '2');
    path.setAttribute('vector-effect', 'non-scaling-stroke');
    const cursor = document.createElementNS(NS, 'line');
    cursor.setAttribute('x1', String(X(selected)));
    cursor.setAttribute('x2', String(X(selected)));
    cursor.setAttribute('y1', '0');
    cursor.setAttribute('y2', '64');
    cursor.setAttribute('stroke', '#e9edf1');
    cursor.setAttribute('stroke-opacity', '0.5');
    cursor.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(area, path, cursor);
    svg.addEventListener('click', (ev) => {
      const r = svg.getBoundingClientRect();
      const di = Math.round(((ev.clientX - r.left) / r.width) * (days.length - 1));
      // Jump to the nearest day that has a picture.
      let best = 0;
      frames.forEach((f, k2) => {
        if (Math.abs(f - di) < Math.abs(frames[best] - di)) best = k2;
      });
      go(best);
    });
    wrap.append(k, svg);
    box.append(wrap);
  }
}

// ---------------------------------------------------------------- controls ---
function go(p: number): void {
  if (!frames.length) return;
  pos = Math.max(0, Math.min(frames.length - 1, p));
  range.value = String(pos);
  renderSide();
  void draw();
  // Warm the cache for the neighbours, so scrubbing and playback stay smooth.
  for (const k of [pos - 1, pos + 1, pos + 2]) if (frames[k] !== undefined) void load(days[frames[k]].image!).catch(() => {});
}

function setPlaying(on: boolean): void {
  window.clearInterval(playing);
  playing = 0;
  $('tl-play').textContent = on ? '❚❚' : '▶';
  if (!on) return;
  if (pos >= frames.length - 1) go(0);
  playing = window.setInterval(() => {
    if (pos >= frames.length - 1) return setPlaying(false);
    go(pos + 1);
  }, 450);
}

function wire(): void {
  range.addEventListener('input', () => go(Number(range.value)));
  split.addEventListener('input', () => void draw());
  $('tl-prev').addEventListener('click', () => go(pos - 1));
  $('tl-next').addEventListener('click', () => go(pos + 1));
  $('tl-play').addEventListener('click', () => setPlaying(!playing));
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tl-modes button')) {
    b.addEventListener('click', () => {
      mode = b.dataset.mode as typeof mode;
      for (const o of document.querySelectorAll('.tl-modes button')) o.classList.toggle('on', o === b);
      void draw();
    });
  }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(pos - 1);
    else if (e.key === 'ArrowRight') go(pos + 1);
    else if (e.key === ' ') {
      e.preventDefault();
      setPlaying(!playing);
    }
  });
}

async function boot(): Promise<void> {
  wire();
  try {
    const [d, head] = await Promise.all([
      fetch(`${DATA}days.json`, { cache: 'no-cache' }).then((r) => (r.ok ? (r.json() as Promise<Day[]>) : [])),
      fetch(`${DATA}head.json`, { cache: 'no-cache' }).then((r) => (r.ok ? (r.json() as Promise<{ lastRunAt: number }>) : null)),
    ]);
    days = d;
    groups = islands(days.map((x) => ({ era: eraOf(x), first: x.simTick, last: x.simTick })));
    frames = days.flatMap((day, i) => (day.image ? [i] : []));
    range.max = String(Math.max(0, frames.length - 1));
    const last = days[days.length - 1];
    $('tl-world-date').textContent = last ? last.worldDate : 'The world has not begun yet';
    $('tl-sync').textContent = head ? `Last synced ${ago(head.lastRunAt)} · ${days.length} day${days.length === 1 ? '' : 's'} recorded` : '';
    go(frames.length - 1);
    restoreScroll();
    watchWorld(DATA);
    if (!frames.length) {
      $('tl-empty').hidden = false;
      renderSide();
    }
  } catch (e) {
    $('tl-empty').hidden = false;
    $('tl-empty').textContent = `The timeline could not be loaded: ${(e as Error).message}`;
  }
}

showCurrentPage();
void boot();
