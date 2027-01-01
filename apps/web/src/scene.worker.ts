/** Loading and preparing the world, off the page's own thread. */
import type { Job } from './jobs.ts';
import { decodeView } from '@genesis/engine';
import { gunzip, openReplay } from './jobs.ts';
import { buffersIn, groundPart, landPart } from './scene-data.ts';

const post = (self as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage.bind(self);

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    if (job.do === 'replay') {
      await openReplay(job.url, (bit) => post({ bit }, []));
      post({ done: true }, []);
    } else {
      const world = job.file ? decodeView(await gunzip(job.file)) : job.world!;
      const out = job.do === 'ground' ? groundPart(world, job.quality) : { world: job.file ? world : null, scene: landPart(world, job.quality) };
      post({ done: out }, buffersIn(out));
    }
  } catch (e) {
    post({ failed: (e as Error).message || 'The world could not be read' }, []);
  }
};
