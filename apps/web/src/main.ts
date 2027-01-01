import './style.css';
import {
  BIOMES,
  DAYS_PER_YEAR,
  GENES,
  Gene,
  ReplayRecorder,
  blockOf,
  TICKS_PER_DAY,
  TICKS_PER_REAL_HOUR,
  computeStats,
  createWorld,
  describeCell,
  describeFx,
  lavaGlow,
  dietWord,
  formatWorldDate,
  speciesStats,
  step,
  worldDate,
  type Spell,
  type SpeciesStats,
  type World,
} from '@genesis/engine';
import { ApiError, STATIC, api, type EventRow, type Head, type StatRow } from './api.ts';
import { LOOKS, type Playing } from './coats.ts';
import type { Playback } from './creatures.ts';
import { warmModels } from './creature-models.ts';
import { HABITAT_COLOURS, LayerPanel } from './layers.ts';
import { coatColour, portraitSvg } from './portrait.ts';
import { EVENT_ICONS, planGenes } from './records.ts';
import { Tracker, h, planNote, slotOf, type Child } from './tracker.ts';
import { makeScene } from './loader.ts';
import type { Quality, SceneData } from './scene-data.ts';
import { primeSurface } from './textures.ts';
import { Viewer } from './viewer.ts';

// ---------------------------------------------------------------- helpers ---
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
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

/** A first guess at what the device can draw; how it actually fares decides the rest (see pace.ts). */
function firstTier(): Quality {
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 4;
  if (matchMedia('(pointer: coarse)').matches || innerWidth < 760) return cores <= 4 || memory <= 3 ? 'low' : 'medium';
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const card = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  if (/swiftshader|llvmpipe|software|basic render/i.test(card)) return 'low';
  return /nvidia|geforce|rtx|radeon (rx|pro)|apple m\d/i.test(card) ? 'high' : 'medium';
}

// ------------------------------------------------------------------ state ---
const isMobile = matchMedia('(pointer: coarse)').matches || innerWidth < 760;
const TIERS: readonly Quality[] = ['low', 'medium', 'high'];
/** What the visitor chose; on 'auto' the page finds out for itself what the device can do. */
let wanted = (['auto', ...TIERS] as const).find((q) => q === store.get('quality')) ?? 'auto';
let quality: Quality = wanted === 'auto' ? TIERS.find((q) => q === store.get('tier')) ?? firstTier() : wanted;
let daylight = store.get('daylight') === '1';
let viewer: Viewer | null = null;
let world: World | null = null;
let head: Head | null = null;
let preview = false;
let replay: Playing | null = null;
let playback: Playback | null = null;
let observing = false;
/** How many times its ordinary pace the recording runs at. */
let speed = [0.25, 0.5, 2, 4].find((v) => String(v) === store.get('speed')) ?? 1;
let lifeFocus: number | null = null;
let memberCursor = 0;
let activeTab = 'world';
/** What the row of chips last showed, so it is rebuilt only when something changes. */
let nowKey = '';
let nowOpen = '';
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
  // The offline shell is only built for the root-hosted app; the static GitHub Pages build refreshes daily and skips it.
  if (!STATIC && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('/sw.js').catch(() => {});
  if (STATIC) $('menu-btn').hidden = false;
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
    if (!STATIC) {
      const s = await api.status();
      if (!s.claimed) return showClaim();
      if (!s.authed) return showLogin();
    }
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
      // The world has no observer after all (never claimed, or the login was reset):
      // offer to claim it rather than asking for a passphrase that cannot exist.
      if (mode === 'login' && e instanceof ApiError && e.status === 404) return showClaim();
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
  if (first) loading('Forming the planet…');
  // While others prepare the land, the page itself has time to build the animals' bodies.
  const coming = api.loadWorld(hd, quality);
  coming.catch(() => {}); // dealt with below, once the bodies are built
  if (first) await warmModels(quality === 'low').catch(() => {});
  const { world: w, scene } = await coming;
  head = hd;
  replay = null;
  playback = null;
  await showWorld(w, scene);
  // The recording of the latest run arrives separately, and plays while the rest of it is still coming.
  void api
    .loadReplay(
      hd,
      (r) => {
        if (head !== hd) return;
        replay = r;
        viewer?.setReplay(r);
        renderHud();
      },
      () => head === hd && viewer?.moreReplay(),
    )
    .catch(() => {})
    .then(() => {
      if (head !== hd) return;
      // With the picture up, get what the panels will want, unless every byte counts.
      if (!isMobile && !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData) api.prefetch(hd);
      void refreshJournalBadge();
      void showAway();
    });
  window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => void poll(), 5 * 60_000);
}

async function poll(): Promise<void> {
  // Only poll once a world is actually on screen. Before that there is no session,
  // so every world endpoint answers 401 — which must not be mistaken for a lapsed login.
  if (document.hidden || preview || !head) return;
  try {
    await loadLiveWorld(false);
    renderHud();
  } catch (e) {
    // The session really has lapsed: start again, on whichever screen fits the world's state.
    if (e instanceof ApiError && e.status === 401) {
      head = null;
      void connect();
    }
  }
}

async function startPreview(seed = Math.floor(Math.random() * 2 ** 31), size = isMobile ? 192 : 256): Promise<void> {
  preview = true;
  loading('Forming a preview planet…');
  await nextFrame();
  const w = createWorld(seed, size);
  step(w, TICKS_PER_REAL_HOUR * 2 + 90);
  const recorder = new ReplayRecorder();
  step(w, 240, recorder.capture);
  $('banner').textContent = 'Preview world — generated on this device. It is not your persistent world and nothing here is saved.';
  $('banner').hidden = false;
  replay = recorder.recording();
  await showWorld(w, await makeScene(w, quality));
  viewer?.setReplay(replay);
  renderHud();
}

/** Fetch what is missing before a panel can speak of the whole world, or of one animal. Worlds that came whole have it all. */
const detail = async (): Promise<boolean> => (world && head && !preview ? api.detail(head, world) : true);
const animal = async (slot: number): Promise<boolean> => (world && head && !preview ? api.animal(head, world, slot) : true);

async function showWorld(w: World, scene: SceneData): Promise<void> {
  // Whoever was being watched may have died, or moved to another place in memory, by the new checkpoint.
  const watched = tracker.id;
  const following = tracker.following;
  world = w;
  primeSurface(scene.surface);
  const first = !viewer;
  if (!viewer) {
    viewer = new Viewer($<HTMLCanvasElement>('view'), quality);
    viewer.setDaylight(daylight);
    viewer.setSpeed(speed);
    viewer.onPick = ({ x, y }) => void showCell(x, y);
    viewer.onPickOrganism = (slot, live) => void showOrganism(slot, live);
    viewer.onPlayback = (p) => {
      playback = p;
      tracker.tick();
      renderObserved();
      renderHud();
    };
    viewer.pace.onSpent = () => {
      // Everything has been given up and it is still too slow: simpler pictures altogether, now and next time.
      const down = TIERS[TIERS.indexOf(quality) - 1];
      if (wanted === 'auto' && down) void setTier(down);
    };
  }
  const shown = new Promise<void>((r) => (viewer!.onReady = r));
  viewer.setWorld(w, scene);
  layers.refresh();
  if (watched) {
    const there = await detail().then(() => slotOf(w, watched), () => -1);
    if (world !== w) return;
    if (there >= 0 && (await animal(there).catch(() => false))) tracker.show(there, following);
    else {
      if (observing) setObserving(false);
      tracker.close();
    }
  }
  if (first) await shown;
  $('hud').hidden = false;
  $('map-tools').hidden = false;
  $('tabs').hidden = false;
  renderHud();
  hideGate();
  if (activeTab !== 'world') openTab(activeTab);
}

/** Draw at another quality, once its scene has been prepared off the page's own thread. */
let turning = false;
async function setTier(q: Quality): Promise<void> {
  if (!viewer || !world || turning || q === viewer.tier) return;
  turning = true;
  try {
    quality = q;
    if (wanted === 'auto') store.set('tier', q);
    const w = world;
    const scene = await makeScene(w, q);
    if (world === w) {
      viewer.setQuality(q, scene);
      layers.refresh();
    }
  } finally {
    turning = false;
  }
}

function renderHud(): void {
  if (!world) return;
  const playing = !!replay && !!playback && !playback.atEnd;
  const shown = worldDate(playing ? Math.floor(playback!.tick) : world.tick);
  $('world-date').textContent = `Year ${shown.year}, Day ${shown.day} · ${String(shown.hour).padStart(2, '0')}:${String(shown.minute).padStart(2, '0')}`;
  const bits: string[] = [];
  if (replay && playback) {
    const hours = Math.round((playback.endTick - playback.startTick) / 6);
    bits.push(playing ? `replaying the last ${hours} world-hours` : 'now');
  }
  $('play-btn').hidden = !replay;
  $('play-btn').textContent = viewer?.playing ? '❚❚' : '▶';
  $('speed').hidden = !replay;
  if (world.life.alive) bits.push(`${world.life.alive.toLocaleString()} creatures`);
  if (preview) bits.push('preview');
  else if (head) bits.push(`advanced ${ago(head.lastRunAt ?? head.createdAt)}`);
  if (world.drought.active) bits.push('drought');
  if (world.storms.length) bits.push(`${world.storms.length} storm${world.storms.length > 1 ? 's' : ''}`);
  if (world.fires.length) bits.push(`${world.fires.length} wildfire${world.fires.length > 1 ? 's' : ''}`);
  $('world-sub').textContent = bits.join(' · ');
  $('daylight-btn').setAttribute('aria-pressed', String(daylight));
  renderNow(playing ? playback!.tick : world.tick);
}

// ---------------------------------------------------------- happening now ---
interface Happening {
  key: string;
  icon: string;
  name: string;
  fact: string;
  /** Where to look, and how wide it is; nothing for what is everywhere at once. */
  at?: () => { x: number; y: number };
  reach?: number;
  /** The animal it is about, if it is about one. */
  slot?: number;
}

const SPELLS: Record<Spell['kind'], { name: (s: Spell) => string; fact: string | ((s: Spell) => string); local: boolean }> = {
  hurricane: { name: (s) => `Hurricane ${s.name}`, fact: 'Fells trees and drenches the land as it crosses. The eye is calm.', local: true },
  blizzard: { name: () => 'Blizzard', fact: 'Driven snow, and far colder than the season.', local: true },
  heatwave: { name: () => 'Heatwave', fact: 'Far hotter than the season, and the ground is drying out.', local: true },
  deluge: { name: () => 'Floods', fact: 'Low ground beside the rivers is under water.', local: true },
  thunder: { name: () => 'Dry lightning', fact: 'Little rain, many bolts: dry plants can catch fire.', local: true },
  plague: { name: (s) => `${s.name} plague`, fact: 'Kills one kind and its close relatives. The mist marks where it began.', local: true },
  blight: { name: () => 'Blight', fact: 'Plants here wither a little more each day.', local: true },
  bloom: { name: () => 'Great bloom', fact: 'Plants grow fast here and the soil is getting richer.', local: true },
  swarm: { name: () => 'Locusts', fact: 'They strip the plants wherever they settle, then move on.', local: true },
  redtide: { name: () => 'Red tide', fact: 'Poisonous water: anything swimming here may die.', local: true },
  radiance: { name: () => 'Strange lights', fact: 'Freak births are many times more common everywhere while they last.', local: false },
  frenzy: { name: () => 'Blood frenzy', fact: 'Animals here are attacking whoever stands beside them.', local: true },
  exodus: { name: () => 'Great trek', fact: 'A whole kind is walking to new country.', local: true },
  anomaly: { name: (s) => `The ${s.name}`, fact: (s) => `Nobody can explain it: ${describeFx(s.fx ?? {})}.`, local: true },
  winter: { name: () => 'Impact winter', fact: 'Dust dims the sun everywhere: colder, and plants are dying back.', local: false },
};

function happenings(w: World, tick: number): Happening[] {
  const out: Happening[] = [];
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  const running = w.spells.filter((s) => s.startTick <= tick && tick < s.endTick).sort((a, b) => Number(b.kind === 'winter') - Number(a.kind === 'winter') || b.power - a.power);
  for (const s of running) {
    const kind = SPELLS[s.kind];
    const left = Math.max(1, Math.round((s.endTick - tick) / TICKS_PER_DAY));
    const crater = kind.local ? undefined : w.scars.filter((c) => c.kind === 'crater' && Math.abs(c.tick - s.startTick) <= TICKS_PER_DAY).pop();
    out.push({
      key: `s${s.id}`,
      icon: s.kind === 'winter' ? EVENT_ICONS.meteor : EVENT_ICONS[s.kind],
      name: kind.name(s),
      fact: `${typeof kind.fact === 'string' ? kind.fact : kind.fact(s)} ${s.killed ? `${s.killed.toLocaleString()} dead so far. ` : ''}About ${days(left)} left.`,
      at: kind.local ? () => viewer!.spellAt(s) : crater && (() => crater),
      reach: kind.local ? s.r : crater?.r,
    });
  }
  const star = w.legend;
  if (star) {
    const kind = w.species.find((sp) => sp.id === star.species)?.name;
    out.push({ key: `l${star.id}`, icon: EVENT_ICONS.legend, name: star.name, fact: `${star.name} of the ${kind}: named as ${star.deed}. Followed until it dies.`, at: () => star, reach: 14, slot: slotOf(w, star.id) });
  }
  const mood = w.climate.unrest ?? 1;
  if (mood > 1.5) out.push({ key: 'mood', icon: EVENT_ICONS.unrest, name: mood > 2.4 ? 'Age of upheaval' : 'Restless times', fact: `Upheavals of every kind are about ${mood.toFixed(1)} times as likely as usual. Nobody knows how long it lasts.` });
  const c = w.climate.offset;
  if (Math.abs(c) >= 1.5) {
    const cold = c < 0;
    const deep = Math.abs(c) >= 3.5;
    const to = w.climate.target;
    const trend = Math.abs(to - c) < 0.3 ? 'It is holding steady for now.' : `It is still ${to < c ? 'cooling' : 'warming'}.`;
    out.push({ key: `c${c.toFixed(1)}`, icon: cold ? '🧊' : '☀️', name: `${deep ? (cold ? 'Ice age' : 'Hothouse age') : cold ? 'Cool age' : 'Warm age'} ${cold ? '−' : '+'}${Math.abs(c).toFixed(0)}°`, fact: `The island is ${Math.abs(c).toFixed(1)} °C ${cold ? 'colder' : 'warmer'} than when it was founded. ${trend}` });
  }
  if (lavaGlow(w) > 0) out.push({ key: 'lava', icon: EVENT_ICONS.eruption, name: 'Fresh lava', fact: 'The volcano has erupted and its lava has not cooled yet.', at: () => w.stat.volcano, reach: w.stat.volcano.r });
  return out;
}

function renderNow(tick: number): void {
  const list = happenings(world!, tick);
  const key = list.map((x) => x.key + (x.key === nowOpen ? '*' : '')).join();
  if (key === nowKey) return;
  nowKey = key;
  const box = $('now');
  const scrolled = box.scrollLeft;
  box.replaceChildren(
    ...list.map((x) => {
      const b = h('button', { type: 'button', class: x.key === nowOpen ? 'on' : '' }, h('span', { 'aria-hidden': 'true' }, x.icon), x.name);
      b.addEventListener('click', () => showHappening(x));
      return b;
    }),
  );
  box.hidden = list.length === 0;
  box.scrollLeft = scrolled;
}

function showHappening(x: Happening): void {
  if (x.slot !== undefined && world && slotOf(world, world.legend?.id ?? 0) === x.slot) {
    openTab('world');
    return void showOrganism(x.slot, true, true);
  }
  openTab('world');
  tracker.close();
  viewer?.clearMarker();
  const at = x.at?.();
  if (at) viewer?.focus(at.x, at.y, true, x.reach);
  const close = h('button', { class: 'icon-btn', 'aria-label': 'Close' }, '✕');
  close.addEventListener('click', () => {
    $('cell').hidden = true;
    nowOpen = '';
    renderHud();
  });
  showInCell(h('div', { class: 'cell-top' }, h('div', { class: 'cell-text' }, h('div', { class: 'cell-title' }, `${x.icon} ${x.name}`), h('div', { class: 'cell-fact' }, x.fact)), close));
  nowOpen = x.key;
  renderHud();
}

/** The one card at the bottom of the view; whatever was there before makes way. */
function showInCell(...content: Node[]): void {
  tracker.close(false);
  layers.fold();
  $('away').hidden = true;
  nowOpen = '';
  $('cell').replaceChildren(...content);
  $('cell').hidden = false;
}

// -------------------------------------------------------- while you were away ---
/** Kinds of event that change the island rather than tally it: these win a place on the card first. */
const UPHEAVAL = new Set(['eruption', 'meteor', 'earthquake', 'tsunami', 'hurricane', 'blizzard', 'heatwave', 'deluge', 'thunder', 'plague', 'blight', 'bloom', 'climate_shift', 'strangers', 'novelty', 'freak', 'swarm', 'redtide', 'radiance', 'frenzy', 'exodus', 'legend', 'unrest', 'anomaly', 'omen', 'fissure', 'new_land', 'wildfire', 'extinction', 'adaptation', 'islet', 'land_bridge']);
const awayWeight = (e: EventRow) => e.significance * 10 + (UPHEAVAL.has(e.type) ? 5 : e.type === 'population_decline' ? 0 : 3);

/** The biggest recorded events since the last visit; on a first visit, since the update before this one. */
async function showAway(): Promise<void> {
  if (preview || !world) return;
  try {
    const [{ events }, newest] = await Promise.all([api.events({ limit: 500, minSig: 4 }), api.events({ limit: 1 })]);
    const seen = Number(store.get('awaySeen') ?? store.get('lastSeenEvent') ?? 0);
    let fresh = events.filter((e) => e.id > seen);
    if (!seen) {
      const { runs } = await api.runs();
      const last = runs.filter((r) => r.ticks).sort((a, b) => b.startedAt - a.startedAt)[0];
      const since = world.tick - (last?.ticks ?? 0);
      fresh = events.filter((e) => e.simTick > since);
    }
    if (newest.events[0]) store.set('awaySeen', String(newest.events[0].id));
    // No more than two of a kind, so one busy sort of news cannot fill the card.
    const kinds = new Map<string, number>();
    const picked: EventRow[] = [];
    for (const e of fresh.sort((a, b) => awayWeight(b) - awayWeight(a) || b.id - a.id)) {
      const n = kinds.get(e.type) ?? 0;
      if (n >= 2) continue;
      kinds.set(e.type, n + 1);
      if (picked.push(e) === (innerHeight < 700 ? 3 : 5)) break;
    }
    if (!picked.length || !$('cell').hidden) return;
    picked.sort((a, b) => b.simTick - a.simTick || b.id - a.id);
    const box = $('away');
    const close = h('button', { class: 'icon-btn', 'aria-label': 'Dismiss' }, '✕');
    close.addEventListener('click', () => (box.hidden = true));
    box.replaceChildren(
      h('div', { class: 'away-head' }, h('h2', { id: 'away-title' }, seen ? 'While you were away' : 'In the latest update'), close),
      ...picked.map((e) => {
        const open = eventAction(e);
        const row = h(open ? 'button' : 'div', { class: 'away-row' }, h('span', { 'aria-hidden': 'true' }, EVENT_ICONS[e.type] ?? '•'), h('b', { title: e.title }, e.title), open && h('i', { 'aria-hidden': 'true' }, '›'));
        if (open)
          row.addEventListener('click', () => {
            box.hidden = true;
            open();
          });
        return row;
      }),
    );
    box.hidden = false;
  } catch {
    /* the card is a courtesy; the journal has everything */
  }
}

// ------------------------------------------------------------- inspector ---
async function showCell(x: number, y: number): Promise<void> {
  if (!world) return;
  const w = world;
  if (w.pieces && !w.pieces.detail) {
    showInCell(h('div', { class: 'cell-sub' }, 'Reading the ground…'));
    const card = $('cell').firstChild;
    await detail().catch(() => false);
    if (world !== w || $('cell').firstChild !== card || $('cell').hidden) return; // something else was tapped meanwhile
  }
  const c = describeCell(world, x, y);
  const kv = (label: string, value: string) => h('div', { class: 'kv' }, h('b', {}, value), h('span', {}, label));
  const close = h('button', { class: 'icon-btn', 'aria-label': 'Close' }, '✕');
  close.addEventListener('click', () => {
    $('cell').hidden = true;
    viewer?.clearMarker();
  });
  const land = c.water === 'land';
  showInCell(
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
}

/** Open the dossier of the creature that was tapped. */
async function showOrganism(slot: number, live: boolean, follow = false): Promise<void> {
  if (!world) return;
  const w = world;
  if (live) {
    let told = true;
    if (w.pieces && !w.pieces.blocks.has(blockOf(slot))) {
      viewer?.selectOrganism(slot, follow);
      showInCell(h('div', { class: 'cell-sub' }, 'Reading its life…'));
      const card = $('cell').firstChild;
      told = await animal(slot).catch(() => false);
      if (world !== w || $('cell').firstChild !== card || $('cell').hidden) return; // something else was tapped meanwhile
    }
    if (told && w.life.id[slot]) {
      clearCards();
      tracker.show(slot, follow);
      return;
    }
    if (!told) {
      showInCell(h('div', { class: 'cell-sub' }, 'Its records could not be fetched. Check your connection and tap it again.'));
      return;
    }
  }
  const close = h('button', { class: 'icon-btn', 'aria-label': 'Close' }, '✕');
  close.addEventListener('click', () => {
    $('cell').hidden = true;
    viewer?.clearMarker();
  });
  tracker.close();
  viewer?.selectOrganism(slot, false);
  showInCell(
    h('div', { class: 'cell-top' }, h('div', {}, h('div', { class: 'cell-title' }, 'A creature that did not survive'), h('div', { class: 'cell-sub' }, 'It died before the end of this recording, so the live world holds no record of it.')), close),
  );
}

/** Put away whatever else stands at the bottom of the view. */
function clearCards(): void {
  $('cell').hidden = true;
  $('away').hidden = true;
  layers.fold();
  if (nowOpen) {
    nowOpen = '';
    renderHud();
  }
}

/** Genes of any living animal: its own once its page is here, or those that show, from the recording. */
function genesAt(slot: number): number[] {
  const L = world!.life;
  if (!world!.pieces || world!.pieces.blocks.has(blockOf(slot))) return Array.from(L.genome.subarray(slot * GENES, (slot + 1) * GENES));
  const out = new Array<number>(GENES).fill(0);
  const seen = viewer?.genesOf(slot);
  const order = [Gene.Size, Gene.Hue, Gene.Pattern, Gene.Build, Gene.Diet, -1, Gene.Armor, Gene.Tail, Gene.Crest, Gene.Swim, Gene.Wing, Gene.Neck, Gene.Horn, Gene.Venom, Gene.Glow, Gene.Sail];
  if (seen) for (let k = 0; k < LOOKS; k++) if (order[k] >= 0) out[order[k]] = seen[k];
  return out;
}

const tracker = new Tracker($('dossier'), {
  world: () => world,
  act: (slot) => viewer?.actOf(slot) ?? -1,
  records: async () => (head && world && !preview ? api.records(head, world) : false),
  ready: animal,
  genes: genesAt,
  select: (slot, follow) => viewer?.selectOrganism(slot, follow),
  visit: (x, y) => viewer?.visit(x, y),
  marks: (places, ties) => viewer?.showMind(places, ties),
  openKind: (id) => {
    lifeFocus = id;
    openTab('life');
  },
  observe: () => setObserving(true),
  closed: () => viewer?.clearMarker(),
});

const layers = new LayerPanel(
  $('layers'),
  () => world,
  (choice) => {
    $('layers-btn').setAttribute('aria-pressed', String(!!choice));
    return viewer?.setLayer(choice) ?? null;
  },
  () => {
    $('cell').hidden = true;
    $('away').hidden = true;
    tracker.close();
  },
  detail,
);

/** Watch one animal with everything else out of the way. The camera goes along; the world takes no notice. */
function setObserving(on: boolean): void {
  if (on && tracker.slot < 0) return;
  observing = on;
  document.body.classList.toggle('observing', on);
  $('observe').hidden = !on;
  viewer?.setQuiet(on);
  if (on) {
    tracker.following = true;
    renderObserved();
    $('observe-exit').focus({ preventScroll: true });
  } else if (tracker.slot >= 0) tracker.show(tracker.slot, true);
  reframe();
}

function renderObserved(): void {
  if (!observing) return;
  const [name, act] = [tracker.name, tracker.activity()];
  if ($('observe-name').textContent !== name) $('observe-name').textContent = name;
  if ($('observe-act').textContent !== act) $('observe-act').textContent = act;
}

/** Centre the view in the part of the screen no panel covers. */
function reframe(): void {
  const box = [$('dossier'), $('layers')].find((e) => !e.hidden && !e.classList.contains('folded'));
  if (!box || observing) return void viewer?.setInset(0, 0);
  const r = box.getBoundingClientRect();
  // Beside the world on a wide screen, under it on a phone.
  if (r.left > innerWidth * 0.3) viewer?.setInset(0, innerWidth - r.left);
  else if (innerWidth >= 900) viewer?.setInset(0, -r.right);
  else viewer?.setInset(Math.min(innerHeight * 0.62, innerHeight - r.top), 0);
}

// ------------------------------------------------------------------ life ---
function skillChip(label: string, v: number): HTMLElement {
  const bar = h('i', {});
  bar.style.width = `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`;
  return h('span', { class: 'chip skill' }, `${label} `, h('b', {}, `${Math.round(v * 100)}%`), h('span', { class: 'chip-bar' }, bar));
}

/** Where a kind came from: its ancestor, or the two kinds it was crossed from. */
function lineage(sp: SpeciesStats, all: SpeciesStats[]): HTMLElement | null {
  const name = (id: number) => all.find((x) => x.id === id)?.name ?? `kind #${id}`;
  if (sp.hybridOf) return h('div', { class: 'lineage hybrid' }, '⨯ Hybrid of ', h('b', {}, name(sp.hybridOf[0])), ' and ', h('b', {}, name(sp.hybridOf[1])));
  if (sp.parent !== null) return h('div', { class: 'lineage' }, '↳ Descended from ', h('b', {}, name(sp.parent)));
  return h('div', { class: 'lineage founder' }, '◆ One of the founding kinds');
}

function sparkline(values: number[], colour: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 300 40');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.height = '38px';
  const hi = Math.max(1, ...values);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', values.map((v, i) => `${i === 0 ? 'M' : 'L'}${((i / Math.max(1, values.length - 1)) * 300).toFixed(1)},${(37 - (v / hi) * 33).toFixed(1)}`).join(' '));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', colour);
  path.setAttribute('stroke-width', '2');
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(path);
  return svg;
}

async function renderLife(body: HTMLElement): Promise<void> {
  if (!world) return;
  const w = world;
  try {
    await detail();
  } catch (e) {
    body.replaceChildren(h('div', { class: 'empty' }, (e as Error).message));
    return;
  }
  if (world !== w || activeTab !== 'life') return;
  const all = speciesStats(w);
  if (all.length === 0) {
    body.replaceChildren(h('p', {}, 'No life yet. Creatures appear with the next cloud run.'));
    return;
  }
  const living = all.filter((s) => s.population > 0).sort((a, b) => b.population - a.population);
  const gone = all.filter((s) => s.population === 0);
  const out: Child[] = [
    STATIC && !preview ? h('a', { class: 'tree-link', href: 'evolution.html' }, h('span', { 'aria-hidden': 'true' }, '🧬'), h('span', {}, h('b', {}, 'Tree of life'), h('small', {}, `All ${all.length} kinds so far, and how each one changed`)), h('span', { class: 'go', 'aria-hidden': 'true' }, '›')) : null,
    h('p', {}, `${w.life.alive.toLocaleString()} creatures of ${living.length} ${living.length === 1 ? 'kind' : 'kinds'}. Every one is an individual; numbers change only through births, deaths and the rare castaway.`),
  ];
  const cards = new Map<number, HTMLElement>();
  const PLAN_LABELS: Record<number, string> = { [Gene.Swim]: 'Swimming', [Gene.Wing]: 'Wings', [Gene.Neck]: 'Neck' };
  const trait = (label: string, gene: number, sp: SpeciesStats) => {
    const fill = h('b', {});
    fill.style.width = `${Math.round((sp.genes[gene] / 255) * 100)}%`;
    return h('div', { class: 'trait' }, h('span', {}, label), h('i', {}, fill));
  };
  for (const sp of living) {
    const info = w.species.find((x) => x.id === sp.id)!;
    const litter = 1 + Math.round((sp.genes[Gene.Fertility] / 255) * 5);
    const show = h('button', { class: 'mini' }, 'Show me one');
    show.addEventListener('click', () => {
      const slot = viewer?.findMember(sp.id, memberCursor++) ?? -1;
      if (slot < 0) return;
      openTab('world');
      void showOrganism(slot, true, true);
    });
    const where = h('button', { class: 'mini' }, 'Where they live');
    where.addEventListener('click', () => {
      openTab('world');
      viewer?.focus(sp.x, sp.y);
    });
    const trend = h('div', {});
    const census = h('div', { class: 'species-note' });
    const card = h(
      'div',
      { class: 'species' },
      h(
        'div',
        { class: 'species-head' },
        h('span', { class: 'species-pic' }, portraitSvg(sp.genes)),
        h('div', {}, h('div', { class: 'species-name' }, sp.name), h('div', { class: 'species-kind' }, sp.kind)),
        h('div', { class: 'species-pop' }, h('b', {}, sp.population.toLocaleString()), h('span', {}, `${sp.juveniles.toLocaleString()} young`)),
      ),
      h('div', { class: 'species-note' }, `Eats ${dietWord(sp.genes[Gene.Diet]).toLowerCase()} · litters of up to ${litter} · generation ${sp.maxGeneration} · first recorded ${formatWorldDate(info.originTick).split(' (')[0]}`),
      lineage(sp, all),
      planNote(sp.genes) ? h('div', { class: 'lineage plan' }, planNote(sp.genes)) : null,
      h('div', { class: 'traits' }, trait('Size', Gene.Size, sp), trait('Speed', Gene.Speed, sp), trait('Senses', Gene.Sense, sp), trait('Fertility', Gene.Fertility, sp), trait('Parental care', Gene.Care, sp), trait('Sociality', Gene.Social, sp), trait('Armour', Gene.Armor, sp), trait('Tail', Gene.Tail, sp), trait('Crest', Gene.Crest, sp), trait('Learning', Gene.Learning, sp), trait('Choosiness', Gene.Choosiness, sp), trait('Mutability', Gene.Mutability, sp), ...planGenes(sp.genes).map((g) => trait(PLAN_LABELS[g], g, sp))),
      h(
        'div',
        { class: 'skills' },
        skillChip('Foraging', sp.forageSkill),
        sp.genes[Gene.Diet] > 90 ? skillChip('Hunting', sp.huntSkill) : null,
        h('span', { class: 'chip' }, `Drift ${sp.drift.toFixed(1)}`, h('small', {}, ' from founders')),
      ),
      trend,
      census,
      h('div', { class: 'species-actions' }, show, where, STATIC && !preview ? h('a', { class: 'mini', href: `evolution.html#kind=${sp.id}` }, 'Family tree') : null),
    );
    card.dataset.trend = String(sp.id);
    cards.set(sp.id, card);
    out.push(card);
    (card as HTMLElement & { _trend?: HTMLElement; _census?: HTMLElement })._trend = trend;
    (card as HTMLElement & { _census?: HTMLElement })._census = census;
  }
  if (gone.length) {
    out.push(h('h3', {}, `Extinct · ${gone.length}`));
    // The newest losses; the rest are on the tree of life (and any kind the journal points to is always shown).
    const died = (sp: SpeciesStats) => w.species.find((x) => x.id === sp.id)?.extinctTick ?? 0;
    const recent = gone.sort((a, b) => died(b) - died(a)).filter((sp, k) => k < 12 || sp.id === lifeFocus);
    for (const sp of recent) {
      const info = w.species.find((x) => x.id === sp.id)!;
      const years = info.extinctTick != null ? ((info.extinctTick - info.originTick) / (TICKS_PER_DAY * DAYS_PER_YEAR)).toFixed(1) : '?';
      const card = h(
        'div',
        { class: 'species extinct' },
        h('div', { class: 'species-head' }, h('span', { class: 'species-pic' }, portraitSvg(sp.genes)), h('div', {}, h('div', { class: 'species-name' }, sp.name), h('div', { class: 'species-kind' }, sp.kind)), h('div', { class: 'species-pop' }, h('b', {}, '0'), h('span', {}, `peak ${info.peak.toLocaleString()}`))),
        h('div', { class: 'species-note' }, info.extinctTick != null ? `Died out on ${formatWorldDate(info.extinctTick).split(' (')[0]} after ${years} years.` : 'No living members.'),
      );
      cards.set(sp.id, card);
      out.push(card);
    }
    if (recent.length < gone.length) out.push(h('p', {}, `And ${gone.length - recent.length} more that died out earlier.`));
  }
  body.replaceChildren(...(out.filter(Boolean) as Node[]));
  if (lifeFocus != null) {
    cards.get(lifeFocus)?.scrollIntoView({ block: 'start' });
    lifeFocus = null;
  }
  if (preview) return;
  // History from the recorded statistics of past runs.
  try {
    const { stats } = await api.stats(96);
    const rows: StatRow[] = stats.slice().reverse();
    for (const sp of living) {
      const card = cards.get(sp.id) as (HTMLElement & { _trend?: HTMLElement; _census?: HTMLElement }) | undefined;
      if (!card) continue;
      const series = rows.map((r) => r.data.species?.find((x) => x.id === sp.id)?.population).filter((v): v is number => v != null);
      if (series.length >= 3) card._trend?.append(sparkline(series, coatColour(sp.genes)));
      const latest = stats[0]?.data.census;
      if (latest && card._census) {
        const born = latest.births[String(sp.id)] ?? 0;
        const deaths = Object.entries(latest.deaths[String(sp.id)] ?? {});
        const died = deaths.reduce((a, [, n]) => a + n, 0);
        card._census.textContent = `In the latest run: ${born} born, ${died} died${died ? ` (${deaths.sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} ${c}`).join(', ')})` : ''}.`;
      }
    }
  } catch {
    /* history is optional */
  }
}

// ------------------------------------------------------------------ tabs ---
function wireChrome(): void {
  $('tabs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('button[data-tab]') as HTMLElement | null;
    if (b) openTab(b.dataset.tab!);
  });
  wireMenu();
  $('sheet-close').addEventListener('click', () => openTab('world'));
  $('daylight-btn').addEventListener('click', () => setDaylight(!daylight));
  $('play-btn').addEventListener('click', () => {
    viewer?.setPaused(viewer.playing);
    renderHud();
  });
  const pace = $<HTMLSelectElement>('speed');
  pace.value = String(speed);
  pace.addEventListener('change', () => {
    speed = Number(pace.value);
    store.set('speed', pace.value);
    viewer?.setSpeed(speed);
  });
  $('layers-btn').addEventListener('click', () => {
    if (activeTab !== 'world') openTab('world');
    layers.toggle();
  });
  $('above-btn').addEventListener('click', () => {
    if (activeTab !== 'world') openTab('world');
    tracker.following = false;
    viewer?.overview();
  });
  $('observe-exit').addEventListener('click', () => setObserving(false));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (observing) setObserving(false);
    else tracker.close();
  });
  const watch = new ResizeObserver(reframe);
  for (const id of ['dossier', 'layers']) watch.observe($(id));
  addEventListener('resize', reframe);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void poll();
  });
}

/** The other pages live behind one button, so the header fits the narrowest phones. */
function wireMenu(): void {
  const button = $('menu-btn');
  const menu = $('page-menu');
  const set = (open: boolean) => {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => {
    set(menu.hidden);
    if (!menu.hidden) menu.querySelector('a')?.focus({ preventScroll: true });
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target as Node) && !button.contains(e.target as Node)) set(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || menu.hidden) return;
    set(false);
    button.focus();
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
  $('away').hidden = true;
  tracker.close();
  layers.fold();
  nowOpen = '';
  renderHud();
  sheet.hidden = false;
  const body = $('sheet-body');
  body.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
  if (tab === 'life') {
    $('sheet-title').textContent = 'Life';
    void renderLife(body);
  } else if (tab === 'journal') {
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
let journalMinSig = 3;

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

/** What tapping an event does: open the kind it is about, or fly to where it happened. */
function eventAction(e: EventRow): (() => void) | null {
  if (e.refKind === 'species' && e.refId != null)
    return () => {
      lifeFocus = e.refId;
      openTab('life');
    };
  if (e.x == null || e.y == null) return null;
  return () => {
    openTab('world');
    viewer?.focus(e.x!, e.y!);
    void showCell(e.x!, e.y!);
  };
}

/** What brought an event about, as the engine recorded it. */
function causes(e: EventRow): HTMLElement[] {
  const list = Array.isArray(e.detail?.causes) ? (e.detail.causes as unknown[]).filter((c): c is string => typeof c === 'string' && c !== '') : [];
  return list.map((c, k) => h('div', { class: 'event-why' }, k === 0 ? h('b', {}, 'Why: ') : null, c));
}

function eventRow(e: EventRow): HTMLElement {
  const located = e.x != null && e.y != null;
  const aboutSpecies = e.refKind === 'species' && e.refId != null;
  const row = h(
    located || aboutSpecies ? 'button' : 'div',
    { class: 'event' },
    h('span', { class: `sig s${e.significance}` }),
    h('span', { class: 'event-icon', 'aria-hidden': 'true' }, EVENT_ICONS[e.type] ?? '•'),
    h('div', {}, h('div', { class: 'event-title' }, e.title), ...causes(e), h('div', { class: 'event-meta' }, `${formatWorldDate(e.simTick)} · ${fmtReal(e.realTime)}`)),
    (located || aboutSpecies) && h('span', { class: 'event-go' }, aboutSpecies ? 'Species ›' : 'View ›'),
  );
  const open = eventAction(e);
  if (open) row.addEventListener('click', open);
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
    for (const [label, sig] of [['All', 1], ['Big', 3], ['World-changing', 5]] as const) {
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
/** How the island has grown since its terrain began to move, and what grows in the shallows. */
function growthRows(w: World, row: (label: string, value: string, sub?: string) => HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  const geo = w.geo;
  if (geo) {
    const change = geo.landCells - geo.foundedLand;
    out.push(row('Growth so far', change === 0 ? 'None yet' : `${change > 0 ? '+' : '−'}${Math.abs(change).toLocaleString()}`, `cells, ${((Math.abs(change) / Math.max(1, geo.foundedLand)) * 100).toFixed(1)}% ${change < 0 ? 'less' : 'more'} than the ${geo.foundedLand.toLocaleString()} it was founded with`));
    const islets = geo.forms.filter((f) => f.kind === 'islet' && f.risen && !f.joined);
    const names = islets.map((f) => f.name).filter(Boolean) as string[];
    out.push(row('Islets offshore', islets.length ? String(islets.length) : 'None yet', names.length ? names.slice(-6).join(', ') : undefined));
    const rising = geo.forms.filter((f) => f.grown < 1).length;
    out.push(row('Land still rising', rising ? `${rising} ${rising === 1 ? 'place' : 'places'}` : 'Nowhere at present'));
  }
  const shallow = w.stat.shallow;
  let planted = 0;
  for (let k = 0; k < shallow.length; k++) if (w.vegetation[shallow[k]] > 0) planted++;
  if (planted > 0) out.push(row('Sea plants', `${((planted / shallow.length) * 100).toFixed(1)}% of the shallows`, `${planted.toLocaleString()} cells of shallow sea`));
  return out;
}

async function renderEnvironment(body: HTMLElement): Promise<void> {
  if (!world) return;
  const w0 = world;
  try {
    await detail();
  } catch (e) {
    body.replaceChildren(h('div', { class: 'empty' }, (e as Error).message));
    return;
  }
  if (world !== w0 || activeTab !== 'environment') return;
  const s = computeStats(world);
  const d = worldDate(world.tick);
  const total = world.size * world.size;
  const row = (label: string, value: string, sub?: string) => h('div', { class: 'row' }, h('div', {}, label, sub ? h('small', {}, sub) : null), h('b', {}, value));
  const out: Child[] = [
    h('h3', {}, 'Climate now'),
    row('Season', `${d.season}, day ${d.day} of year ${d.year}`),
    row('Mean land temperature', `${s.meanTemp.toFixed(1)} °C`, 'daily average across all land'),
    row('Long climate', Math.abs(world.climate.offset) < 0.05 ? 'As at the founding' : `${world.climate.offset < 0 ? '−' : '+'}${Math.abs(world.climate.offset).toFixed(1)} °C`, 'against the climate the island was founded with'),
    row('Rainfall regime', s.drought ? 'Drought' : 'Normal'),
    row('Storms in progress', String(s.activeStorms)),
    row('Wildfires burning', s.activeFires ? `${s.activeFires} (${s.burningCells.toLocaleString()} cells)` : 'None'),
    h('h3', {}, 'The island'),
    row('Size', `${s.landCells.toLocaleString()} cells`, `of a map ${world.size.toLocaleString()} × ${world.size.toLocaleString()} cells`),
    ...growthRows(world, row),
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
    fill.style.background = HABITAT_COLOURS[name] ?? '#888';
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
  for (const q of ['auto', ...TIERS] as const) {
    const b = h('button', { class: q === wanted ? 'on' : '' }, q[0].toUpperCase() + q.slice(1));
    b.addEventListener('click', () => {
      wanted = q;
      store.set('quality', q);
      void setTier(q === 'auto' ? firstTier() : q);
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
    h('div', { class: 'row' }, h('div', {}, 'Quality', h('small', {}, 'Auto keeps the picture moving smoothly on this device')), seg),
    h('div', { class: 'row' }, h('div', {}, 'Daylight view', h('small', {}, 'Light the world as at midday instead of its real time of day')), sw),
    h('h3', {}, 'Simulation'),
    h(
      'p',
      {},
      STATIC
        ? 'The world advances about every three hours on GitHub, at a rate of ten world years per real day, whether or not anyone is watching. Nothing outside GitHub is involved.'
        : 'The world advances in the cloud about once an hour, at a rate of one world year per real day, whether or not this app is open.',
    ),
  ];
  if (preview) {
    out.push(h('p', {}, 'This is a preview world generated on this device.'), btn('Connect to my world', () => (location.href = import.meta.env.BASE_URL)));
  } else {
    if (head) {
      out.push(
        h('div', { class: 'row' }, h('div', {}, 'Last advanced', h('small', {}, fmtReal(head.lastRunAt ?? head.createdAt))), h('b', {}, ago(head.lastRunAt ?? head.createdAt))),
        h('div', { class: 'row' }, h('div', {}, 'World version'), h('b', {}, String(head.version))),
        h('div', { class: 'row' }, h('div', {}, 'This island began', h('small', {}, `the map is now ${world?.size ?? head.size} × ${world?.size ?? head.size} cells`)), h('b', {}, fmtReal(head.genesisAt))),
      );
    }
    const runsBox = h('div', {});
    const signOut = btn('Sign out', async () => {
      await api.logout().catch(() => {});
      location.reload();
    }, true);
    if (STATIC) out.push(h('h3', {}, 'Recent runs'), runsBox, h('h3', {}, 'More about the island'), h('div', { class: 'link-stack' }, h('a', { class: 'btn ghost', href: 'evolution.html' }, 'See the tree of life'), h('a', { class: 'btn ghost', href: 'history.html' }, 'Explore the day-by-day history'), h('a', { class: 'btn ghost', href: 'timeline.html' }, 'Open the daily pictures'), h('a', { class: 'btn ghost', href: 'story.html' }, 'Read the chronicle')));
    else out.push(h('h3', {}, 'Recent cloud runs'), runsBox, h('h3', {}, 'Account'), signOut);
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
  const grows = !!world?.geo;
  out.push(
    h('h3', {}, 'About'),
    h(
      'p',
      {},
      `GENESIS · an evolving island. Creatures mutate, interbreed, learn from experience and from each other, and split into new kinds; ${grows ? 'some lineages can take to the water, the air or the treetops. A volcano, rivers and rising sea floor reshape the land, and the island grows.' : 'a volcano reshapes the land.'} Everything you see comes from the simulation's own records.`,
    ),
  );
  body.replaceChildren(...(out.filter(Boolean) as Node[]));
}

/** For looking under the bonnet from the browser's console. */
(window as unknown as { genesis: unknown }).genesis = { get viewer() { return viewer; }, get world() { return world; }, refresh: poll };

void boot();
