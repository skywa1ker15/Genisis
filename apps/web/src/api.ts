/** Talks to the GENESIS API. The passphrase itself never leaves this device. */
import { attachBlock, attachDetail, attachLedger, blockOf, decodeReplay, decodeSnapshot, recordingOf, type World } from '@genesis/engine';
import type { Playing } from './coats.ts';
import { gunzip } from './jobs.ts';
import { makeScene, openReplay, openWorld } from './loader.ts';
import type { Quality, SceneData } from './scene-data.ts';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', ...init });
  } catch {
    throw new ApiError(0, 'Cannot reach the world right now. Check your connection.');
  }
  if (res.status === 204) return undefined as T;
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
  return data as T;
}

const post = <T>(path: string, body: unknown) => call<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const hex = (b: ArrayBuffer | Uint8Array) => Array.from(b instanceof Uint8Array ? b : new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((h) => parseInt(h, 16)));

export const PBKDF2_ITERATIONS = 310_000;

/** Stretch the passphrase on-device; only this derived key is ever sent. */
export async function deriveKey(passphrase: string, saltHex: string, iterations: number): Promise<string> {
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations }, material, 256);
  return hex(bits);
}

export interface Status {
  claimed: boolean;
  authed: boolean;
  serverTime: number;
  world: { version: number; simTick: number; size: number | null; genesisAt: number | null; lastRunAt: number | null } | null;
}
export interface Head {
  version: number;
  simTick: number;
  createdAt: number;
  chunkCount: number;
  gzBytes: number;
  sha256: string;
  seed: number;
  size: number;
  genesisAt: number;
  lastRunAt: number;
  replay: { startTick: number; endTick: number; frames: number; gzBytes: number; chunkCount: number; sha256: string; firstChunk: number } | null;
  /** Files fetched only when somebody asks for what is in them (see view.ts in the engine). */
  pieces?: { detail: { gzBytes: number; sha256: string }; ledger: { gzBytes: number; sha256: string }; blocks: number };
}
export interface EventRow {
  id: number;
  simTick: number;
  realTime: number;
  type: string;
  significance: number;
  title: string;
  detail: Record<string, unknown>;
  x: number | null;
  y: number | null;
  refKind: string | null;
  refId: number | null;
}
export interface StatRow {
  version: number;
  simTick: number;
  realTime: number;
  data: {
    vegCover: number;
    meanBiomass: number;
    meanMoisture: number;
    meanTemp: number;
    biomes: Record<string, number>;
    population?: number;
    species?: { id: number; name: string; population: number }[];
    census?: { births: Record<string, number>; deaths: Record<string, Record<string, number>>; kills: number };
  };
}
export interface RunRow {
  startedAt: number;
  finishedAt: number | null;
  status: string;
  trigger: string | null;
  version: number | null;
  ticks: number | null;
  simMs: number | null;
  missedRuns: number;
  note: string | null;
}

/** Fetch a chunked, gzipped, hash-verified blob from the checkpoint store. */
async function fetchBlob(version: number, first: number, count: number, sha256: string): Promise<Uint8Array> {
  const parts = await Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const res = await fetch(`/api/world/chunk?v=${version}&i=${first + i}&h=${sha256.slice(0, 16)}`, { credentials: 'same-origin' });
      if (!res.ok) throw new ApiError(res.status, 'Could not download the world');
      return res.text();
    }),
  );
  const bin = atob(parts.join(''));
  const gz = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) gz[i] = bin.charCodeAt(i);
  if (hex(await crypto.subtle.digest('SHA-256', gz)) !== sha256) throw new ApiError(0, 'The downloaded world failed its integrity check');
  return new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/**
 * Static mode (the GitHub Pages build): the world is published as plain files
 * next to the app, refreshed by the daily run. There is no login and nothing to post.
 */
export const STATIC = import.meta.env.VITE_GENESIS_STATIC === '1';
const DATA = `${import.meta.env.BASE_URL}data/`;

async function staticJson<T>(name: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${DATA}${name}`, { cache: 'no-cache' });
  } catch {
    throw new ApiError(0, 'Cannot reach the world right now. Check your connection.');
  }
  if (!res.ok) throw new ApiError(res.status, res.status === 404 ? 'The world has not been published yet.' : `Request failed (${res.status})`);
  return (await res.json()) as T;
}

/** What a small script in the page already asked for while the app itself was still loading (see vite.config.ts). */
const early = (globalThis as { genesisEarly?: { head: Promise<Head>; view: Promise<ArrayBuffer> } | null }).genesisEarly;
let earlyHead = early?.head;

/** A published file, still packed. Its address changes with its contents, so the browser may keep it for good. */
async function packed(name: string, sha256?: string, version?: number): Promise<ArrayBuffer> {
  const res = await fetch(`${DATA}${name}?${sha256 ? `h=${sha256.slice(0, 16)}` : `v=${version}`}`);
  if (!res.ok) throw new ApiError(res.status, 'Could not download the world');
  const gz = await res.arrayBuffer();
  await verify(gz, sha256);
  return gz;
}
async function verify(gz: ArrayBuffer, sha256?: string): Promise<void> {
  if (sha256 && hex(await crypto.subtle.digest('SHA-256', gz)) !== sha256) throw new ApiError(0, 'The downloaded world failed its integrity check');
}

/** What has been asked for so far for a world that comes in pieces. */
const asked = new WeakMap<World, Map<string, Promise<boolean>>>();
function once(world: World, key: string, get: () => Promise<boolean>): Promise<boolean> {
  let mine = asked.get(world);
  if (!mine) asked.set(world, (mine = new Map()));
  let p = mine.get(key);
  if (!p) {
    p = get();
    mine.set(key, p);
    p.catch(() => mine.delete(key)); // a failed download may be tried again
  }
  return p;
}
/** The detail file of a version, fetched ahead of need. */
let ahead: { version: number; file: Promise<ArrayBuffer> } | null = null;

let staticEvents: Promise<EventRow[]> | null = null;
const staticApi = {
  async status(): Promise<Status> {
    const hd = await staticJson<Head>('head.json');
    return { claimed: true, authed: true, serverTime: Date.now(), world: { version: hd.version, simTick: hd.simTick, size: hd.size, genesisAt: hd.genesisAt, lastRunAt: hd.lastRunAt } };
  },
  head: () => {
    staticEvents = null;
    const first = earlyHead;
    earlyHead = undefined;
    return first ? first.catch(() => staticJson<Head>('head.json')) : staticJson<Head>('head.json');
  },
  async events(q: { limit?: number; before?: number; minSig?: number } = {}): Promise<{ events: EventRow[] }> {
    staticEvents ??= staticJson<EventRow[]>('events.json');
    const all = await staticEvents; // newest first
    const out = all.filter((e) => (q.minSig == null || e.significance >= q.minSig) && (q.before == null || e.id < q.before));
    return { events: out.slice(0, q.limit ?? 50) };
  },
  async stats(limit = 168): Promise<{ stats: StatRow[] }> {
    const all = await staticJson<StatRow[]>('stats.json'); // oldest first on disk
    return { stats: all.slice(-limit).reverse() }; // newest first, like the server API
  },
  runs: () => staticJson<RunRow[]>('runs.json').then((runs) => ({ runs: runs.slice(0, 12) })),
};

const liveApi = {
  status: () => call<Status>('/api/status'),
  async claim(passphrase: string): Promise<void> {
    const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
    const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS);
    await post('/api/auth/claim', { salt, key, iterations: PBKDF2_ITERATIONS });
  },
  async login(passphrase: string): Promise<void> {
    const p = await call<{ salt: string; iterations: number }>('/api/auth/params');
    await post('/api/auth/login', { key: await deriveKey(passphrase, p.salt, p.iterations) });
  },
  logout: () => post<void>('/api/auth/logout', {}),
  head: () => call<Head>('/api/world/head'),
  events: (q: { limit?: number; before?: number; minSig?: number } = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v != null) p.set(k, String(v));
    return call<{ events: EventRow[] }>(`/api/events?${p}`);
  },
  stats: (limit = 168) => call<{ stats: StatRow[] }>(`/api/stats?limit=${limit}`),
  runs: () => call<{ runs: RunRow[] }>('/api/runs?limit=12'),

  /** Download the live checkpoint and prepare everything it takes to draw it. */
  async loadWorld(head: Head, quality: Quality): Promise<{ world: World; scene: SceneData }> {
    if (STATIC && head.pieces) {
      let file: ArrayBuffer;
      try {
        file = (await early!.view).slice(0);
        await verify(file, head.sha256);
      } catch {
        file = await packed('view.bin.gz', head.sha256);
      }
      return openWorld(file, quality);
    }
    const world = decodeSnapshot(await fetchBlob(head.version, 0, head.chunkCount, head.sha256));
    return { world, scene: await makeScene(world, quality) };
  },

  /** Download the recording of the latest run, if there is one: `begin` is called as soon as it can be shown, `more` as the rest comes in. */
  async loadReplay(head: Head, begin: (r: Playing) => void, more: () => void): Promise<void> {
    if (!head.replay || head.replay.frames === 0) return;
    if (STATIC) return openReplay(new URL(`${DATA}replay.bin.gz?h=${head.replay.sha256.slice(0, 16)}`, location.href).href, begin, more);
    begin(recordingOf(decodeReplay(await fetchBlob(head.version, head.replay.firstChunk, head.replay.chunkCount, head.replay.sha256))));
  },

  /** Get the detail file ready, so that the first thing asked for comes at once. */
  prefetch(head: Head): void {
    if (STATIC && head.pieces && ahead?.version !== head.version) {
      ahead = { version: head.version, file: packed('detail.bin.gz', head.pieces.detail.sha256) };
      ahead.file.catch(() => (ahead = null));
    }
  },

  /** Exact fields and the roll of every animal. */
  detail(head: Head, world: World): Promise<boolean> {
    if (!world.pieces || world.pieces.detail || !head.pieces) return Promise.resolve(true);
    return once(world, 'detail', async () => {
      this.prefetch(head);
      const file = ahead!.file;
      const ok = attachDetail(world, await gunzip(await file));
      ahead = null;
      return ok;
    });
  },

  /** Everything about one animal (and its neighbours in memory). */
  async animal(head: Head, world: World, slot: number): Promise<boolean> {
    if (!(await this.detail(head, world))) return false;
    if (!world.pieces || world.pieces.blocks.has(blockOf(slot))) return true;
    const k = blockOf(slot);
    return once(world, `block${k}`, async () => attachBlock(world, await gunzip(await packed(`life/${k}.bin.gz`, undefined, head.version))));
  },

  /** The family records. False if none were published for this very checkpoint. */
  async records(head: Head, world: World): Promise<boolean> {
    if (!world.pieces || !head.pieces) return false;
    return once(world, 'ledger', async () => attachLedger(world, await gunzip(await packed('ledger.bin.gz', head.pieces!.ledger.sha256))));
  },
};

export const api: typeof liveApi = STATIC ? { ...liveApi, ...staticApi } : liveApi;
