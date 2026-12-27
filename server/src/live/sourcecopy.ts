// The last good answer of each channel list the lineup is built from. The lineup is rebuilt once a day, so one failed download used to cost a
// whole day: on 27 Dec 2026 Free-TV's list answered 503 for a moment and about 180 channels were gone until the next sweep.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';

/** a copy older than this is not used: the source is gone for good, and its channels with it */
export const COPY_MAX_AGE_MS = 14 * 24 * 3600_000;
/** pauses before the second and third try (the sweep runs in the background, nobody waits for it) */
export const RETRY_WAITS_MS = [5_000, 30_000];

/** `read`, tried again after each of `waits` when it fails */
export async function withRetry<T>(read: () => Promise<T>, waits: readonly number[]): Promise<T> {
  for (const ms of waits) {
    try { return await read(); } catch { await new Promise((r) => setTimeout(r, ms)); }
  }
  return read();
}

export class SourceCopies {
  constructor(private dir: string, private waits: readonly number[], private log: (m: string) => void, private now: () => number = Date.now) {}
  private file(name: string): string { return join(this.dir, 'sources', `${createHash('sha1').update(name).digest('hex').slice(0, 16)}.json.gz`); }
  private async load<T>(name: string): Promise<{ at: number; rows: T[] } | undefined> {
    try {
      const c = JSON.parse((await promisify(gunzip)(await readFile(this.file(name)))).toString('utf8')) as { at: number; rows: T[] };
      return Array.isArray(c.rows) && c.rows.length && this.now() - c.at < COPY_MAX_AGE_MS ? c : undefined;
    } catch { return undefined; }
  }
  private async save<T>(name: string, rows: T[]): Promise<void> {
    try {
      await mkdir(join(this.dir, 'sources'), { recursive: true });
      const f = this.file(name);
      await writeFile(`${f}.tmp`, await promisify(gzip)(JSON.stringify({ at: this.now(), rows })));
      await rename(`${f}.tmp`, f); // (a restart half way through a write must not cost the copy)
    } catch { /* best effort */ }
  }
  /**
   * What `read` answers, or its last good answer when it fails on every try. An empty list, or one that lost more than half of its rows since
   * the last good one, counts as a failure too (a list cut short). Throws when there is no usable copy either.
   */
  async rows<T>(name: string, read: () => Promise<T[]>): Promise<T[]> {
    const kept = await this.load<T>(name);
    try {
      const rows = await withRetry(async () => {
        const r = await read();
        if (!r.length || (kept && r.length < kept.rows.length / 2)) throw new Error(`only ${r.length} rows${kept ? `, ${kept.rows.length} last time` : ''}`);
        return r;
      }, this.waits);
      await this.save(name, rows);
      return rows;
    } catch (e) {
      if (!kept) throw e;
      this.log(`iptv: ${name}: ${(e as Error).message}; using its list of ${new Date(kept.at).toISOString()} (${kept.rows.length} rows)`);
      return kept.rows;
    }
  }
}
