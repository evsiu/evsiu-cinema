// The healer's sweep probe, asked of the Usenet provider instead of read through the mount.
//
// Why (9 Dec 2026, Spider-Verse "loading forever" on every device): a 16 KB read through the rclone mount is not 16 KB. rclone
// (--vfs-cache-mode full, --vfs-read-chunk-size 32M, --buffer-size 64M, --vfs-read-ahead 256M) opens a 32 MB+ download for every
// probed spot and keeps it running after the probe has its bytes. A sweep of 18 files x up to 14 spots put ~190 of those on
// AltMount's Usenet connections at once; a play started 16 s later timed out behind them ("all providers exhausted"), and the
// downloads also filled the VFS cache with bytes nobody watches.
//
// What a takedown sweep needs to know is whether the articles still exist. The release's NZB is in AltMount's own store (no indexer
// request); a STAT per sampled article is a few bytes on the BFF's own tiny pool (NNTP_HEAL_CONNS, default 2), never AltMount's.
//   430 / 423 (gone)      → counted; enough of them = dead (same as a read error before)
//   connection / timeout  → nothing is judged (a busy or unreachable provider is not a takedown)
//   no NZB / no NNTP      → null: the caller decides (the healer falls back to a mount read only when nobody is watching)
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { ArticleSource } from '../usenet/nntp';
import type { Nzb, NzbFile } from '../usenet/nzb';
import { findNzbz, parseNzbz } from '../usenet/nzbz';
import type { ProbeResult } from './healer';

const VIDEO_RX = /\.(mkv|mp4|avi|ts|m4v|mov|wmv|mpe?g)$/i;

export interface ArticleProbeDeps {
  nzbDir: string;
  src: Pick<ArticleSource, 'statMany'>;
  /** STAT pass cap per file (ms) */
  maxMs?: number;
  now?: () => number;
  /** NZB lookup override (tests); default: AltMount's .nzbz store by the file's release folder */
  loadNzb?: (local: string) => Promise<Nzb | null>;
}

/** evenly spread indices over [0, n): always the first and the last */
export function spread(n: number, points: number): number[] {
  if (n <= 0) return [];
  const k = Math.max(1, Math.min(points, n));
  if (k === 1) return [0];
  const out = new Set<number>();
  for (let i = 0; i < k; i++) out.add(Math.round(((n - 1) * i) / (k - 1)));
  return [...out];
}

/** the NZB file that holds this mount file: same name, else the biggest main video file */
export function fileFor(nzb: Nzb, local: string): NzbFile | null {
  const name = basename(local).toLowerCase();
  const mains = nzb.files.filter((f) => f.main && f.segments.length);
  const same = mains.find((f) => f.name.toLowerCase() === name || name.endsWith(f.name.toLowerCase()) || f.name.toLowerCase().endsWith(name));
  if (same) return same;
  const vids = mains.filter((f) => VIDEO_RX.test(f.name));
  const pool = vids.length ? vids : mains;
  return pool.reduce<NzbFile | null>((a, f) => (!a || f.bytes > a.bytes ? f : a), null);
}

/** missing articles that make a file dead: 1 of up to 4 samples, else 10 % of them (one lost article in 14 is a gap PAR2/AltMount covers) */
export function deadThreshold(sampled: number): number {
  return sampled <= 4 ? 1 : Math.max(2, Math.ceil(sampled * 0.1));
}

export class ArticleProbe {
  private nzbs = new Map<string, { mtime: number; nzb: Nzb }>();
  private now: () => number;

  constructor(private d: ArticleProbeDeps) {
    this.now = d.now ?? Date.now;
  }

  private async nzbFor(local: string): Promise<Nzb | null> {
    if (this.d.loadNzb) return this.d.loadNzb(local);
    const p = await findNzbz(this.d.nzbDir, basename(dirname(local))).catch(() => null);
    if (!p) return null;
    try {
      const mtime = (await stat(p)).mtimeMs;
      const hit = this.nzbs.get(p);
      if (hit && hit.mtime === mtime) return hit.nzb;
      const nzb = parseNzbz(await readFile(p));
      if (this.nzbs.size > 200) this.nzbs.clear();
      this.nzbs.set(p, { mtime, nzb });
      return nzb;
    } catch {
      return null;
    }
  }

  /** null = cannot tell from the articles (no NZB for this file) */
  async probe(local: string, points: number): Promise<ProbeResult | null> {
    const nzb = await this.nzbFor(local);
    if (!nzb) return null;
    const f = fileFor(nzb, local);
    if (!f) return null;
    const segs = [...f.segments].sort((a, b) => a.number - b.number);
    const ids = spread(segs.length, points).map((i) => segs[i]!.id);
    let res;
    try {
      res = await this.d.src.statMany(ids, { deadline: this.now() + (this.d.maxMs ?? 20_000) });
    } catch (e) {
      return { ok: true, reason: `articles not checked: ${String(e).slice(0, 80)}` };
    }
    const missing = res.filter((r) => r.state === 'missing').length;
    const answered = res.filter((r) => r.state !== 'error').length;
    if (missing >= deadThreshold(ids.length)) return { ok: false, reason: `${missing} of ${ids.length} sampled articles gone from Usenet` };
    // a provider that did not answer is not a takedown: nothing is judged, the next sweep asks again
    if (!answered) return { ok: true, reason: 'articles not checked: provider did not answer' };
    return { ok: true };
  }
}
