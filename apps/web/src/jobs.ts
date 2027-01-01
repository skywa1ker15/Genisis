/** The work scene.worker.ts does, kept apart so that the page can do it itself where there are no workers. */
import { ReplayReader, decodeView, type RecordedFrame, type Recording, type World } from '@genesis/engine';
import { tintsOf, type Tints } from './coats.ts';
import { sceneData, type Quality, type SceneData } from './scene-data.ts';

/** A world comes either as its downloaded file or, already unpacked, as its fields. */
export type Job = { do: 'land' | 'ground'; file?: ArrayBuffer; world?: World; quality: Quality } | { do: 'replay'; url: string };

/** A piece of a recording as it arrives: first what it is, then its frames one by one. */
export interface ReplayBit {
  start?: Omit<Recording, 'frames'>;
  frame?: RecordedFrame;
  tints?: Tints;
}

export const gunzip = async (gz: ArrayBuffer): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());

export async function openWorld(file: ArrayBuffer, quality: Quality): Promise<{ world: World; scene: SceneData }> {
  const world = decodeView(await gunzip(file));
  return { world, scene: sceneData(world, quality) };
}

export async function openReplay(url: string, give: (bit: ReplayBit) => void): Promise<void> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error('Could not download the recording');
  const from = res.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const reader = new ReplayReader();
  let begun = false;
  const pass = (frames: RecordedFrame[]) => {
    const r = reader.recording;
    if (!r) return;
    if (!begun) {
      begun = true;
      give({ start: { scale: r.scale, interval: r.interval, slots: r.slots, ticks: r.ticks } });
    }
    for (const frame of frames) give({ frame, tints: tintsOf(frame.looks) });
  };
  for (;;) {
    const { done, value } = await from.read();
    if (done) break;
    pass(reader.push(value));
  }
  pass(reader.end());
}
