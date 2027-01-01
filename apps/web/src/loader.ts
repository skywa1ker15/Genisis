/** The page's side of scene.worker.ts: hands it work and takes back what it made. */
import { reviveView, type World } from '@genesis/engine';
import { type Job, type ReplayBit, openReplay as replayHere, openWorld as openHere } from './jobs.ts';
import type { GroundData } from './ground-maps.ts';
import { sceneData, type Quality, type SceneData } from './scene-data.ts';
import type { Playing } from './coats.ts';

interface Reply {
  done?: unknown;
  bit?: ReplayBit;
  failed?: string;
}

/** Run one job in a worker of its own, which is let go afterwards with all the memory it used. */
function run<T>(job: Job, move: Transferable[], onBit?: (bit: ReplayBit) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./scene.worker.ts', import.meta.url), { type: 'module' });
    const end = () => w.terminate();
    w.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data.bit) return onBit?.(data.bit);
      end();
      if (data.failed) reject(new Error(data.failed));
      else resolve(data.done as T);
    };
    w.onerror = (e) => {
      e.preventDefault();
      end();
      reject(new NoWorker());
    };
    w.postMessage(job, move);
  });
}
/** The worker itself would not start: the page has to do the work. */
class NoWorker extends Error {}
const orHere = async <T>(there: () => Promise<T>, here: () => T | Promise<T>): Promise<T> => {
  try {
    return await there();
  } catch (e) {
    if (e instanceof NoWorker || typeof Worker === 'undefined') return here();
    throw e;
  }
};

/** Two workers share the work: one paints the ground while the other lays out the land and its plants. */
async function both(from: { file?: ArrayBuffer; world?: World }, quality: Quality): Promise<{ world: World | null; scene: SceneData }> {
  const [land, ground] = await Promise.all([
    run<{ world: World | null; scene: Omit<SceneData, 'ground'> }>({ do: 'land', ...from, quality }, []),
    run<GroundData>({ do: 'ground', ...from, quality }, []),
  ]);
  return { world: land.world, scene: { ...land.scene, ground } };
}

/** Unpack a downloaded view of the world and prepare everything it takes to draw it. */
export async function openWorld(file: ArrayBuffer, quality: Quality): Promise<{ world: World; scene: SceneData }> {
  const out = await orHere(
    () => both({ file }, quality) as Promise<{ world: World; scene: SceneData }>,
    () => openHere(file, quality),
  );
  reviveView(out.world);
  return out;
}

/** Prepare a world that is already here, for another quality. Its fields are copied, not taken. */
export function makeScene(world: World, quality: Quality): Promise<SceneData> {
  const fields = { ...world, life: null, ledger: null, cache: null, rng: null, events: [], species: [], digest: undefined, watch: undefined, customs: undefined, census: null } as unknown as World;
  return orHere(
    async () => (await both({ world: fields }, quality)).scene,
    () => sceneData(world, quality),
  );
}

/** Play a recording as it downloads: `begin` once there is something to show, `more` for each frame after that. */
export async function openReplay(url: string, begin: (r: Playing) => void, more: () => void): Promise<void> {
  let rec: Playing | null = null;
  const take = (bit: ReplayBit) => {
    if (bit.start) rec = { ...bit.start, frames: [], tints: [] };
    if (!rec || !bit.frame || !bit.tints) return;
    rec.frames.push(bit.frame);
    rec.tints!.push(bit.tints);
    if (rec.frames.length === 1) begin(rec);
    else more();
  };
  await orHere(
    () => run<unknown>({ do: 'replay', url }, [], take),
    () => replayHere(url, take),
  );
}
