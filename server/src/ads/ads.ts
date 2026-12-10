// Your own ads: every .mp4/.m4v/.webm in the ads folder (ADS_DIR, default <CACHE_DIR>/ads). The folder is read on each listing, so
// dropping a file in is enough. Files are served with Range support to the signed-in session only; ids are a hash of the file name,
// so a request can never name a path.
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface AdFile { id: string; name: string; bytes: number }
export const AD_EXT = /\.(mp4|m4v|webm|mov)$/i;
const EXT = AD_EXT;
export const idOf = (name: string): string => createHash('sha1').update(name).digest('hex').slice(0, 12);

export function listAds(dir: string): AdFile[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && EXT.test(e.name) && !e.name.startsWith('.'))
      .map((e) => ({ id: idOf(e.name), name: e.name.replace(EXT, ''), bytes: statSync(join(dir, e.name)).size }))
      .filter((a) => a.bytes > 0)
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function adPath(dir: string, id: string): { path: string; bytes: number; type: string } | null {
  if (!/^[0-9a-f]{12}$/.test(id)) return null;
  try {
    const e = readdirSync(dir, { withFileTypes: true }).find((x) => x.isFile() && EXT.test(x.name) && idOf(x.name) === id);
    if (!e) return null;
    const path = join(dir, e.name);
    return { path, bytes: statSync(path).size, type: /\.webm$/i.test(e.name) ? 'video/webm' : /\.mov$/i.test(e.name) ? 'video/quicktime' : 'video/mp4' };
  } catch {
    return null;
  }
}

/** parse a single-range header against a file size: undefined = no/odd range (send it all), null = unsatisfiable */
export function parseRange(h: string | undefined, size: number): { start: number; end: number } | undefined | null {
  const m = h ? /^bytes=(\d*)-(\d*)$/.exec(h) : null;
  if (!m || (!m[1] && !m[2])) return undefined;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

export const openAd = createReadStream;
