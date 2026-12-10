// Uploading a video to the ads folder in parts (server/src/ads/library.ts): small parts get through the Cloudflare tunnel's request cap,
// a part that fails is sent again (a lost answer is caught by asking the server where the upload is), and the whole upload can be
// cancelled. Pure over its transport (`UploadDoors`), so it is unit-tested without a server.
import type { AdJob } from '../../../shared/types';

export const PART_BYTES = 16 * 1024 * 1024;
const TRIES = 4;

export interface UploadDoors {
  begin(name: string, bytes: number): Promise<AdJob>;
  part(job: string, offset: number, blob: Blob): Promise<AdJob>;
  done(job: string): Promise<AdJob>;
  /** where the server says the upload is (after a part whose answer was lost); undefined = the upload is gone */
  where(job: string): Promise<number | undefined>;
  cancel(job: string): Promise<void>;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(new DOMException('Aborted', 'AbortError')); }, { once: true });
});

export async function uploadInParts(file: Blob, name: string, d: UploadDoors, onProgress?: (frac: number) => void, signal?: AbortSignal, partBytes = PART_BYTES, backoffMs = 600): Promise<AdJob> {
  const total = file.size;
  const job = await d.begin(name, total);
  let offset = 0;
  onProgress?.(0);
  try {
    while (offset < total) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const end = Math.min(total, offset + partBytes);
      let tries = 0;
      for (;;) {
        try {
          const j = await d.part(job.id, offset, file.slice(offset, end));
          offset = j.received;
          break;
        } catch (e) {
          if ((e as Error).name === 'AbortError' || signal?.aborted) throw e;
          // a refusal (too big, not a video, not allowed) is final; a conflict, a timeout or a busy server is worth another go
          const st = (e as { status?: number }).status;
          if (st && st >= 400 && st < 500 && st !== 408 && st !== 409 && st !== 429) throw e;
          // the server may have the part already (its answer was lost), or only some of it: carry on from where it really is
          const at = await d.where(job.id).catch(() => null);
          if (at === undefined) throw new Error('The upload stopped on the server');
          if (typeof at === 'number' && at !== offset) { offset = at; break; }
          if (++tries >= TRIES) throw e;
          await sleep(backoffMs * 2 ** tries, signal);
        }
      }
      onProgress?.(total ? offset / total : 1);
    }
    return await d.done(job.id);
  } catch (e) {
    void d.cancel(job.id).catch(() => undefined);
    throw e;
  }
}
