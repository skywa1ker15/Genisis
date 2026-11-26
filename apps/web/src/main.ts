import './style.css';
import {
  BIOMES,
  TICKS_PER_REAL_HOUR,
  computeStats,
  createWorld,
  describeCell,
  formatWorldDate,
  step,
  worldDate,
  type StaticWorld,
  type World,
} from '@genesis/engine';
import { ApiError, api, type EventRow, type Head } from './api.ts';
import { Viewer, type Quality } from './viewer.ts';

// ---------------------------------------------------------------- helpers ---
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`genesis.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(`genesis.${key}`, value);
    } catch {
      /* private mode: settings simply do not persist */
    }
  },
};
function ago(ms: number): string {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 48) return `${hrs} h ago`;
  return `${Math.round(hrs / 24)} days ago`;
}
const fmtReal = (ms: number) => new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const pct = (v: number) => `${Math.round((v / 255) * 100)}%`;

// ------------------------------------------------------------------ state ---
const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 760;
let quality = (store.get('quality') as Quality | null) ?? (isMobile ? 'medium' : 'high');
let daylight = store.get('daylight') === '1';
let viewer: Viewer | null = null;
let world: World | null = null;
let stat: StaticWorld | undefined;
let head: Head | null = null;
let preview = false;
let activeTab = 'world';
let pollTimer = 0;

const gate = $('gate');
const gateCard = $('gate-card');

function showGate(content: Child[], seeThrough = false): void {
  gateCard.replaceChildren(h('div', { class: 'gate-brand' }, 'GENESIS'), ...content.filter(Boolean) as Node[]);
  gate.classList.toggle('see-through', seeThrough);
  gate.hidden = false;
}
const loading = (msg: string, seeThrough = false) => showGate([h('div', { class: 'spinner' }), h('p', { class: 'gate-msg' }, msg)], seeThrough);
const hideGate = () => (gate.hidden = true);
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

// ------------------------------------------------------------------- boot ---
async function boot(): Promise<void> {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('/sw.js').catch(() => {});
  wireChrome();
  const params = new URLSearchParams(location.search);
  if (params.has('daylight')) daylight = true;
  if (params.has('tab')) activeTab = params.get('tab')!;
  if (params.has('preview')) return startPreview(Number(params.get('seed')) || undefined, Number(params.get('size')) || undefined);
  await connect();
}

async function connect(): Promise<void> {
  loading('Waking the world…');
  try {
    const s = await api.status();
    if (!s.claimed) return showClaim();
    if (!s.authed) return showLogin();
    await loadLiveWorld(true);
  } catch (e) {
    showOffline(e as Error);
  }
}

function showOffline(e: Error): void {
  const signedOut = e instanceof ApiError && e.status === 401;
  if (signedOut) return showLogin();
  showGate([
    h('h1', {}, 'The world is out of reach'),
    h('p', { class: 'gate-msg' }, `${e.message} Your world keeps running in the cloud either way.`),
    h('div', { class: 'gate-actions' }, btn('Try again', () => void connect()), btn('Open an offline preview world', () => void startPreview(), true)),
  ]);
}

function btn(label: string, onClick: () => void, ghost = false): HTMLButtonElement {
  const b = h('button', { class: ghost ? 'btn ghost' : 'btn', type: 'button' }, label);
  b.addEventListener('click', onClick);
  return b;
}

function passphraseForm(mode: 'claim' | 'login'): void {
  const err = h('div', { class: 'form-error', role: 'alert' });
  const p1 = h('input', { type: 'password', autocomplete: mode === 'claim' ? 'new-password' : 'current-password', required: '', minlength: '10', id: 'pass1' });
  const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: '', minlength: '10', id: 'pass2' });
  const submit = h('button', { class: 'btn', type: 'submit' }, mode === 'claim' ? 'Become the observer' : 'Enter');
  const form = h(
    'form',
    {},
    h('label', { for: 'pass1' }, mode === 'claim' ? 'Choose a passphrase (10+ characters)' : 'Passphrase', p1),
    mode === 'claim' && h('label', { for: 'pass2' }, 'Repeat it', p2),
    err,
    submit,
  );
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    if (mode === 'claim' && p1.value !== p2.value) return void (err.textContent = 'The two passphrases do not match.');
    if (p1.value.length < 10) return void (err.textContent = 'Use at least 10 characters.');
    submit.disabled = true;
    submit.textContent = 'Securing…';
    try {
      if (mode === 'claim') await api.claim(p1.value);
      else await api.login(p1.value);
      await loadLiveWorld(true);
    } catch (e) {
      err.textContent = (e as Error).message;
      submit.disabled = false;
      submit.textContent = mode === 'claim' ? 'Become the observer' : 'Enter';
    }
  });
  showGate([
    h('h1', {}, mode === 'claim' ? 'This world has no observer yet' : 'Welcome back, observer'),
    h(
      'p',
      { class: 'gate-msg' },
      mode === 'claim'
        ? 'Set the passphrase that will protect your world. It is stretched on this device and never sent or stored as typed — so it cannot be recovered if you forget it.'
        : 'Enter your passphrase to see how the world has changed.',
    ),
    form,
  ]);
  p1.focus();
}
const showClaim = () => passphraseForm('claim');
const showLogin = () => passphraseForm('login');

async function loadLiveWorld(first: boolean): Promise<void> {
  if (first) loading('Reading the latest checkpoint…');
  const hd = await api.head();
  if (!hd.version) {
    showGate([
      h('h1', {}, 'The world has not begun yet'),
      h('p', { class: 'gate-msg' }, 'The first cloud simulation run will create it. This page will pick it up automatically.'),
      h('div', { class: 'gate-actions' }, btn('Check again', () => void connect())),
    ]);
    window.setTimeout(() => void connect(), 60_000);
    return;
  }
  if (head && hd.version === head.version && hd.sha256 === head.sha256) return;
  if (first) {
    loading('Forming the planet…');
    await nextFrame();
  }
  const w = await api.loadWorld(hd, stat);
  head = hd;
  showWorld(w);
  void refreshJournalBadge();
  window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => void poll(), 5 * 60_000);
}

async function poll(): Promise<void> {
  if (document.hidden || preview) return;
  try {
    await loadLiveWorld(false);
    renderHud();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) showLogin();
  }
}

async function startPreview(seed = Math.floor(Math.random() * 2 ** 31), size = isMobile ? 192 : 256): Promise<void> {
  preview = true;
  loading('Forming a preview planet…');
  await nextFrame();
  const w = createWorld(seed, size);
  step(w, TICKS_PER_REAL_HOUR * 3 + 330);
  $('banner').textContent = 'Preview world — generated on this device. It is not your persistent world and nothing here is saved.';
  $('banner').hidden = false;
  showWorld(w);
}

function showWorld(w: World): void {
  world = w;
  stat = w.stat;
  if (!viewer) {
    viewer = new Viewer($<HTMLCanvasElement>('view'), quality);
    viewer.setDaylight(daylight);
    viewer.onPick = ({ x, y }) => showCell(x, y);
  }
  viewer.setWorld(w);
  $('hud').hidden = false;
  $('tabs').hidden = false;
  renderHud();
  hideGate();
  if (activeTab !== 'world') openTab(activeTab);
}

function renderHud(): void {
  if (!world) return;
  $('world-date').textContent = formatWorldDate(world.tick);
  const bits: string[] = [];
  if (preview) bits.push('preview');
  else if (head) bits.push(`advanced ${ago(head.lastRunAt ?? head.createdAt)}`);
  if (world.drought.active) bits.push('drought');
  if (world.storms.length) bits.push(`${world.storms.length} storm${world.storms.length > 1 ? 's' : ''}`);
  if (world.fires.length) bits.push(`${world.fires.length} wildfire${world.fires.length > 1 ? 's' : ''}`);
  $('world-sub').textContent = bits.join(' · ');
  $('daylight-btn').setAttribute('aria-pressed', String(daylight));
}

// ------------------------------------------------------------- inspector ---
function showCell(x: number, y: number): void {
  if (!world) return;
  const c = describeCell(world, x, y);
  const kv = (label: string, value: string) => h('div', { class: 'kv' }, h('b', {}, value), h('span', {}, label));
  const close = h('button', { class: 'icon-btn', 'aria-label': 'Close' }, '✕');
  close.addEventListener('click', () => {
    $('cell').hidden = true;
    viewer?.clearMarker();
  });
  const land = c.water === 'land';
  $('cell').replaceChildren(
    h('div', { class: 'cell-top' }, h('div', {}, h('div', { class: 'cell-title' }, c.burning ? `${c.biome} — burning` : c.biome), h('div', { class: 'cell-sub' }, `The ${c.region} · cell ${c.x}, ${c.y}`)), close),
    h(
      'div',
      { class: 'grid' },
      kv('Elevation', `${c.elevationM} m`),
      kv('Temperature', `${c.temperatureC} °C`),
      kv('Moisture', pct(c.moisture)),
      land && kv('Vegetation', pct(c.vegetation)),
      land && kv('Soil', pct(c.soil)),
      land && kv('Capacity', pct(c.capacity)),
    ),
  );
  $('cell').hidden = false;
}

// ------------------------------------------------------------------ tabs ---
function wireChrome(): void {
  $('tabs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button[data-tab]') as HTMLElement | null;
    if (b) openTab(b.dataset.tab!);
  });
  $('sheet-close').addEventListener('click', () => openTab('world'));
  $('daylight-btn').addEventListener('click', () => setDaylight(!daylight));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void poll();
  });
}

function setDaylight(on: boolean): void {
  daylight = on;
  store.set('daylight', on ? '1' : '0');
  viewer?.setDaylight(on);
  renderHud();
}

function openTab(tab: string): void {
  activeTab = tab;
  for (const b of Array.from($('tabs').querySelectorAll('button'))) b.classList.toggle('active', (b as HTMLElement).dataset.tab === tab);
  const sheet = $('sheet');
  viewer?.invalidate();
  if (tab === 'world') {
    sheet.hidden = true;
    return;
  }
  $('cell').hidden = true;
  sheet.hidden = false;
  const body = $('sheet-body');
  body.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
  if (tab === 'journal') {
    $('sheet-title').textContent = "Observer's Journal";
    void renderJournal(body);
  } else if (tab === 'environment') {
    $('sheet-title').textContent = 'Environment';
    void renderEnvironment(body);
  } else {
    $('sheet-title').textContent = 'Settings';
    void renderSettings(body);
  }
}

// --------------------------------------------------------------- journal ---
let journalMinSig = 1;

async function refreshJournalBadge(): Promise<void> {
  if (preview) return;
  try {
    const seen = Number(store.get('lastSeenEvent') ?? 0);
    const { events } = await api.events({ limit: 100 });
    const fresh = events.filter((e) => e.id > seen).length;
    const badge = $('journal-badge');
    badge.hidden = fresh === 0 || seen === 0;
    badge.textContent = fresh >= 100 ? '99+' : String(fresh);
  } catch {
    /* badge is best-effort */
  }
}

function eventRow(e: EventRow): HTMLElement {
  const located = e.x != null && e.y != null;
  const row = h(
    located ? 'button' : 'div',
    { class: 'event' },
    h('span', { class: `sig s${e.significance}` }),
    h('div', {}, h('div', { class: 'event-title' }, e.title), h('div', { class: 'event-meta' }, `${formatWorldDate(e.simTick)} · ${fmtReal(e.realTime)}`)),
    located && h('span', { class: 'event-go' }, 'View ›'),
  );
  if (located) {
    row.addEventListener('click', () => {
      openTab('world');
      viewer?.focus(e.x!, e.y!);
      showCell(e.x!, e.y!);
    });
  }
  return row;
}

async function renderJournal(body: HTMLElement): Promise<void> {
  if (preview) {
    body.replaceChildren(h('p', {}, 'The journal records real events from your persistent world. A preview world has no history.'));
    return;
  }
  try {
    const seen = Number(store.get('lastSeenEvent') ?? 0);
    const { events } = await api.events({ limit: 60, minSig: journalMinSig });
    const chips = h('div', { class: 'chips' });
    for (const [label, sig] of [['Everything', 1], ['Notable', 2], ['Major', 3]] as const) {
      const c = h('button', { class: `chip${journalMinSig === sig ? ' on' : ''}` }, label);
      c.addEventListener('click', () => {
        journalMinSig = sig;
        void renderJournal(body);
      });
      chips.append(c);
    }
    const fresh = events.filter((e) => e.id > seen);
    const older = events.filter((e) => e.id <= seen);
    const out: Child[] = [h('p', {}, 'Everything here was recorded by the simulation as it happened. Nothing is invented for the report.'), chips];
    if (events.length === 0) out.push(h('div', { class: 'empty' }, 'Nothing recorded at this level yet.'));
    if (fresh.length && seen > 0) out.push(h('h3', {}, `Since your last visit · ${fresh.length}`), ...fresh.map(eventRow));
    const rest = seen > 0 ? older : events;
    if (rest.length) out.push(h('h3', {}, seen > 0 && fresh.length ? 'Earlier' : 'Chronicle'), ...rest.map(eventRow));
    if (events.length === 60) {
      const more = h('button', { class: 'more' }, 'Load earlier events');
      let before = events[events.length - 1].id;
      more.addEventListener('click', async () => {
        more.textContent = 'Loading…';
        const next = await api.events({ limit: 60, minSig: journalMinSig, before });
        for (const e of next.events) more.before(eventRow(e));
        if (next.events.length < 60) more.remove();
        else {
          before = next.events[next.events.length - 1].id;
          more.textContent = 'Load earlier events';
        }
      });
      out.push(more);
    }
    body.replaceChildren(...(out.filter(Boolean) as Node[]));
    const all = await api.events({ limit: 1 });
    if (all.events[0]) store.set('lastSeenEvent', String(all.events[0].id));
    $('journal-badge').hidden = true;
  } catch (e) {
    body.replaceChildren(h('div', { class: 'empty' }, (e as Error).message));
  }
}

// ----------------------------------------------------------- environment ---
const BIOME_COLOR: Record<string, string> = {
  Ocean: '#2a6a9a', Lake: '#4a90bd', River: '#5aa2cc', Beach: '#d8c594', Desert: '#c9ad72', Scrubland: '#9c9a62', Grassland: '#7da44a',
  Forest: '#2e6a2c', Taiga: '#2f5a44', Rainforest: '#1f7a33', Wetland: '#55784e', Tundra: '#8c8f72', 'Bare rock': '#7c7770', 'Snow and ice': '#e6ecef',
};

async function renderEnvironment(body: HTMLElement): Promise<void> {
  if (!world) return;
  const s = computeStats(world);
  const d = worldDate(world.tick);
  const total = world.size * world.size;
  const row = (label: string, value: string, sub?: string) => h('div', { class: 'row' }, h('div', {}, label, sub ? h('small', {}, sub) : null), h('b', {}, value));
  const out: Child[] = [
    h('h3', {}, 'Climate now'),
    row('Season', `${d.season}, day ${d.day} of year ${d.year}`),
    row('Mean land temperature', `${s.meanTemp.toFixed(1)} °C`, 'daily average across all land'),
    row('Rainfall regime', s.drought ? 'Drought' : 'Normal'),
    row('Storms in progress', String(s.activeStorms)),
    row('Wildfires burning', s.activeFires ? `${s.activeFires} (${s.burningCells.toLocaleString()} cells)` : 'None'),
    h('h3', {}, 'Land'),
    row('Vegetated land', `${(s.vegCover * 100).toFixed(1)}%`, 'land carrying meaningful plant cover'),
    row('Mean soil moisture', pct(s.meanMoisture)),
    row('Mean soil quality', pct(s.meanSoil)),
    h('h3', {}, 'Biomes'),
  ];
  for (const name of [...BIOMES].sort((a, b) => s.biomes[b] - s.biomes[a])) {
    const share = s.biomes[name] / total;
    if (share < 0.0005) continue;
    const fill = h('div', { class: 'bar-fill' });
    fill.style.width = `${Math.max(1.5, share * 100 * 2.2)}%`;
    fill.style.background = BIOME_COLOR[name] ?? '#888';
    out.push(h('div', { class: 'bar' }, h('span', {}, name), h('div', { class: 'bar-track' }, fill), h('em', {}, `${(share * 100).toFixed(1)}%`)));
  }
  body.replaceChildren(...(out.filter(Boolean) as Node[]));
  if (preview) return;
  try {
    const { stats } = await api.stats(168);
    if (stats.length >= 2) {
      const pts = stats.slice().reverse();
      const vals = pts.map((p) => p.data.vegCover);
      const lo = Math.min(...vals);
      const hi = Math.max(...vals);
      const span = Math.max(0.01, hi - lo);
      const path = vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / (vals.length - 1)) * 300).toFixed(1)},${(56 - ((v - lo) / span) * 48).toFixed(1)}`).join(' ');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 300 60');
      svg.setAttribute('class', 'spark');
      svg.setAttribute('preserveAspectRatio', 'none');
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', path);
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', '#7da44a');
      p.setAttribute('stroke-width', '2');
      p.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(p);
      body.append(
        h('h3', {}, 'Vegetated land over time'),
        svg,
        h('p', {}, `${(lo * 100).toFixed(1)}% – ${(hi * 100).toFixed(1)}% across the last ${pts.length} recorded runs (${fmtReal(pts[0].realTime)} → ${fmtReal(pts[pts.length - 1].realTime)}).`),
      );
    }
  } catch {
    /* trend is optional */
  }
}

// -------------------------------------------------------------- settings ---
async function renderSettings(body: HTMLElement): Promise<void> {
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Graphics quality' });
  for (const q of ['low', 'medium', 'high'] as const) {
    const b = h('button', { class: q === quality ? 'on' : '' }, q[0].toUpperCase() + q.slice(1));
    b.addEventListener('click', () => {
      quality = q;
      store.set('quality', q);
      viewer?.setQuality(q);
      void renderSettings(body);
    });
    seg.append(b);
  }
  const sw = h('button', { class: 'switch', role: 'switch', 'aria-checked': String(daylight), 'aria-label': 'Daylight view' });
  sw.addEventListener('click', () => {
    setDaylight(!daylight);
    sw.setAttribute('aria-checked', String(daylight));
  });
  const out: Child[] = [
    h('h3', {}, 'Graphics'),
    h('div', { class: 'row' }, h('div', {}, 'Quality', h('small', {}, 'Low is easiest on older phones and batteries')), seg),
    h('div', { class: 'row' }, h('div', {}, 'Daylight view', h('small', {}, 'Light the world as at midday instead of its real time of day')), sw),
    h('h3', {}, 'Simulation'),
    h('p', {}, 'The world advances in the cloud about once an hour, at a rate of one world year per real day, whether or not this app is open.'),
  ];
  if (preview) {
    out.push(h('p', {}, 'This is a preview world generated on this device.'), btn('Connect to my world', () => (location.href = '/')));
  } else {
    if (head) {
      out.push(
        h('div', { class: 'row' }, h('div', {}, 'Last advanced', h('small', {}, fmtReal(head.lastRunAt ?? head.createdAt))), h('b', {}, ago(head.lastRunAt ?? head.createdAt))),
        h('div', { class: 'row' }, h('div', {}, 'World version'), h('b', {}, String(head.version))),
        h('div', { class: 'row' }, h('div', {}, 'World began', h('small', {}, `${world?.size ?? head.size} × ${world?.size ?? head.size} cells`)), h('b', {}, fmtReal(head.genesisAt))),
      );
    }
    const runsBox = h('div', {});
    const signOut = btn('Sign out', async () => {
      await api.logout().catch(() => {});
      location.reload();
    }, true);
    out.push(h('h3', {}, 'Recent cloud runs'), runsBox, h('h3', {}, 'Account'), signOut);
    api
      .runs()
      .then(({ runs }) => {
        if (!runs.length) return void runsBox.append(h('div', { class: 'empty' }, 'No runs recorded yet.'));
        for (const r of runs) {
          const cls = r.status === 'committed' || r.status === 'genesis' ? 'ok' : r.status === 'failed' ? 'bad' : 'warn';
          const detail = r.status === 'committed' ? `${r.ticks} ticks in ${((r.simMs ?? 0) / 1000).toFixed(1)} s${r.missedRuns ? ` · caught up ${r.missedRuns} missed` : ''}` : r.note ?? '';
          runsBox.append(h('div', { class: 'row' }, h('div', {}, fmtReal(r.startedAt), h('small', {}, detail)), h('span', { class: `pill ${cls}` }, r.status)));
        }
      })
      .catch(() => runsBox.append(h('div', { class: 'empty' }, 'Run history is unavailable right now.')));
  }
  out.push(h('h3', {}, 'About'), h('p', {}, 'GENESIS · phase 1: the living planet. Creatures, evolution and civilisation arrive in later phases.'));
  body.replaceChildren(...(out.filter(Boolean) as Node[]));
}

void boot();
