/** Talks to the GENESIS API. The passphrase itself never leaves this device. */
import { attachAnnals, decodeReplay, decodeSnapshot, type Replay, type StaticWorld, type World } from '@genesis/engine';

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
  /** The life records and family ledger, published beside the world as annals.bin.gz (absent from older checkpoints). */
  annals?: { gzBytes: number; sha256: string } | null;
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

async function staticBlob(name: string, sha256: string): Promise<Uint8Array> {
  const res = await fetch(`${DATA}${name}?h=${sha256.slice(0, 16)}`);
  if (!res.ok) throw new ApiError(res.status, 'Could not download the world');
  const gz = new Uint8Array(await res.arrayBuffer());
  if (hex(await crypto.subtle.digest('SHA-256', gz)) !== sha256) throw new ApiError(0, 'The downloaded world failed its integrity check');
  return new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

/** The life records of a checkpoint: a file of their own, since most visits never need them. Null if none were published. */
async function staticAnnals(head: Head): Promise<Uint8Array | null> {
  if (head.annals) return staticBlob('annals.bin.gz', head.annals.sha256);
  const res = await fetch(`${DATA}annals.bin.gz?v=${head.version}`);
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  // A server may have unpacked it already, or answered with a page of its own.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes[4] === 0x7b ? bytes : null;
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

let staticEvents: Promise<EventRow[]> | null = null;
const staticApi = {
  async status(): Promise<Status> {
    const hd = await staticJson<Head>('head.json');
    return { claimed: true, authed: true, serverTime: Date.now(), world: { version: hd.version, simTick: hd.simTick, size: hd.size, genesisAt: hd.genesisAt, lastRunAt: hd.lastRunAt } };
  },
  head: () => {
    staticEvents = null;
    return staticJson<Head>('head.json');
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

  /** Download, verify, decompress and decode the live checkpoint. */
  async loadWorld(head: Head, stat?: StaticWorld): Promise<World> {
    const bytes = STATIC ? await staticBlob('world.gns.gz', head.sha256) : await fetchBlob(head.version, 0, head.chunkCount, head.sha256);
    return decodeSnapshot(bytes, stat);
  },

  /** Download the recording of the latest run, if there is one. */
  async loadReplay(head: Head): Promise<Replay | null> {
    if (!head.replay || head.replay.frames === 0) return null;
    const bytes = STATIC ? await staticBlob('replay.bin.gz', head.replay.sha256) : await fetchBlob(head.version, head.replay.firstChunk, head.replay.chunkCount, head.replay.sha256);
    return decodeReplay(bytes);
  },

  /** Give a world its life records and family ledger. False if none were published for this very checkpoint. */
  async loadAnnals(head: Head, world: World): Promise<boolean> {
    if (!STATIC) return false;
    const bytes = await staticAnnals(head);
    return !!bytes && attachAnnals(world, bytes);
  },
};

export const api: typeof liveApi = STATIC ? { ...liveApi, ...staticApi } : liveApi;
