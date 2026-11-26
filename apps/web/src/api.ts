/** Talks to the GENESIS API. The passphrase itself never leaves this device. */
import { decodeReplay, decodeSnapshot, type Replay, type StaticWorld, type World } from '@genesis/engine';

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

export const api = {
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
    return decodeSnapshot(await fetchBlob(head.version, 0, head.chunkCount, head.sha256), stat);
  },

  /** Download the recording of the latest run, if there is one. */
  async loadReplay(head: Head): Promise<Replay | null> {
    if (!head.replay || head.replay.frames === 0) return null;
    return decodeReplay(await fetchBlob(head.version, head.replay.firstChunk, head.replay.chunkCount, head.replay.sha256));
  },
};
