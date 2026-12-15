// The last loaded Live guide (Jellyfin's programme list) kept on disk per profile, so a restart (deploy, auto-update) answers the
// first guide at once from it while the new one loads, instead of waiting 13-20 s+ on Jellyfin's heaviest query (15 Dec 2026:
// a restart at 15:29Z left the Live page on "Bad Gateway"). Only the fields a guide cell is built from are kept (no synopses:
// those come from the running query), gzipped; written once per half-hour window, atomically (temp file + rename).
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';

const gz = promisify(gzip);
const gunz = promisify(gunzip);

export interface GuideCopy { start: number; end: number; items: BaseItemDto[] }
export interface GuideDiskCopy {
  read(uid: string): Promise<GuideCopy | null>;
  write(uid: string, v: GuideCopy): Promise<void>;
}

/** what programFrom / the guide build read (livetv.ts); everything else (synopsis, images, people...) stays out */
const KEEP = ['Id', 'ChannelId', 'Name', 'StartDate', 'EndDate', 'Genres', 'EpisodeTitle', 'ParentIndexNumber', 'IndexNumber', 'IsSports', 'IsNews', 'IsKids', 'IsMovie', 'IsPremiere', 'IsSeries', 'IsRepeat', 'SeriesId', 'TimerId', 'SeriesTimerId'] as const;
const VERSION = 1;

export function trimProgram(p: BaseItemDto): BaseItemDto {
  const o: Record<string, unknown> = {};
  for (const k of KEEP) { const v = p[k]; if (v !== undefined && v !== null && v !== false) o[k] = v; }
  return o as BaseItemDto;
}

export function guideDiskCopy(dir: string, now: () => number = Date.now): GuideDiskCopy {
  const file = (uid: string) => join(dir, `live-guide-${createHash('sha256').update(uid).digest('hex').slice(0, 16)}.json.gz`);
  let made: Promise<unknown> | null = null;
  return {
    async read(uid) {
      const raw = await readFile(file(uid)).catch(() => null);
      if (!raw) return null;
      const v = JSON.parse((await gunz(raw)).toString('utf8')) as Partial<GuideCopy> & { v?: number };
      if (v.v !== VERSION || typeof v.start !== 'number' || typeof v.end !== 'number' || !Array.isArray(v.items)) return null;
      // a copy that no longer reaches past now is no help
      if (v.end <= now()) return null;
      return { start: v.start, end: v.end, items: v.items };
    },
    async write(uid, v) {
      made ??= mkdir(dir, { recursive: true });
      await made;
      const body = await gz(Buffer.from(JSON.stringify({ v: VERSION, start: v.start, end: v.end, items: v.items.map(trimProgram) })));
      const f = file(uid);
      const tmp = `${f}.${process.pid}.tmp`;
      await writeFile(tmp, body);
      await rename(tmp, f);
    },
  };
}
