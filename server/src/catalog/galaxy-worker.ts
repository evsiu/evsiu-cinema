// Builds the galaxy off the main thread (server/dist/galaxy-worker.mjs): the layout alone is minutes of CPU for 128k titles.
import { parentPort, workerData } from 'node:worker_threads';
import { buildInline } from './galaxy';
import type { GTitle } from '../../../shared/galaxy/types';

const d = workerData as { titles: GTitle[]; names: [number, string][]; prevBin?: Uint8Array; now: number };
try {
  let last = 0;
  const res = buildInline(d.titles, new Map(d.names), d.prevBin, d.now, (done, total) => {
    if (Date.now() - last > 1000 || done === total) {
      last = Date.now();
      parentPort?.postMessage({ tick: [done, total] });
    }
  });
  parentPort?.postMessage({ done: res }, [res.bin.buffer as ArrayBuffer, res.links.buffer as ArrayBuffer]);
} catch (e) {
  parentPort?.postMessage({ error: e instanceof Error ? e.message : String(e) });
}
