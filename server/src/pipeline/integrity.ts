// Byte-level check of a library file against the checksums its uploader published (PAR2), in the background after Ready.
//
// Why: on 7 Dec 2026 a Percy Jackson episode stopped the Fire TV player at 22 minutes. The release on Usenet was intact (PAR2 and every
// article's CRC agreed); AltMount's segment cache had stored two segments as "first few KB + the whole article again" (nntppool v5.0.0
// attempt race, kipsilabs/altmount#1089) and served them on every read. Every check before this one (triage STAT, AltMount fast-fail,
// the Ready probe's ranged reads) looks at availability, not at the bytes, so none of them could see it.
//
// What it does, per file, once: find the release's NZB in AltMount's own store (no indexer request), fetch the PAR2 index (a few
// articles), read the file through the mount slice by slice (rate-capped, paused while a person waits on a Preparing screen) and
// compare each slice's MD5. A slice that differs is then fetched straight from Usenet (CRC-checked):
//   source  the articles themselves do not match PAR2: the release is damaged → healed (blocklist, delete, next release)
//   cache   the articles match PAR2 but the mount served other bytes: a cache layer is corrupt → audit + log (the file is fine)
//   unknown the articles could not be fetched → audit only
// INTEGRITY=off|dry|on (default on; dry never heals). INTEGRITY_NZB_DIR (AltMount's .nzbs, read-only), INTEGRITY_MBPS (read cap, 320),
// INTEGRITY_DELAY_SEC (after Ready, 20), INTEGRITY_MAX_GB (bigger files are skipped, 40).
import { open, readFile, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { envNumber, envOff } from '../envparse';
import type { LibFile } from './healer';
import type { ArticleSource } from '../usenet/nntp';
import type { Nzb, NzbFile } from '../usenet/nzb';
import { findNzbz, parseNzbz } from '../usenet/nzbz';
import { parsePar2, sliceMd5, type Par2File } from '../usenet/par2';
import type { AuditSink } from '../state';
import { decodeYenc } from '../usenet/yenc';

export interface IntegrityConfig {
  mode: 'off' | 'dry' | 'on';
  nzbDir: string;
  /** read cap through the mount, megabits per second */
  mbps: number;
  delayMs: number;
  maxBytes: number;
}

export function integrityConfigFromEnv(env: NodeJS.ProcessEnv = process.env): IntegrityConfig {
  const m = (env.INTEGRITY ?? 'on').toLowerCase();
  const nzbDir = (env.INTEGRITY_NZB_DIR ?? '/altmount-nzbs').trim();
  return {
    mode: envOff(m) || !nzbDir ? 'off' : m === 'dry' ? 'dry' : 'on',
    nzbDir,
    mbps: Math.max(8, envNumber(env.INTEGRITY_MBPS, 320)),
    delayMs: Math.max(0, envNumber(env.INTEGRITY_DELAY_SEC, 20)) * 1000,
    maxBytes: envNumber(env.INTEGRITY_MAX_GB, 40) * 1e9,
  };
}

export type IntegrityVerdict =
  | { verdict: 'ok'; slices: number; ms: number }
  | { verdict: 'bad'; where: 'source' | 'cache' | 'unknown'; badSlices: number[]; slices: number; ms: number; healed?: boolean }
  | { verdict: 'skip'; reason: string };

export interface IntegrityStore {
  kvAll(ns: string): { key: string; value: string; at: number }[];
  kvPut(ns: string, key: string, value: string, at?: number): void;
}

export interface IntegrityDeps {
  nntp: Pick<ArticleSource, 'body'> | null;
  /** the library path → the real file on the mount (Healer.localPath), null when it is not there */
  resolve: (path: string) => Promise<string | null>;
  heal?: (f: LibFile, reason: string) => Promise<unknown>;
  /** a person waits on a Preparing screen: reading pauses so it never competes with a request */
  busy?: () => boolean;
  /** somebody watches (catalog.anyStreaming): reading pauses too, so the check never takes mount or Usenet bandwidth from a play */
  streaming?: () => boolean;
  store?: IntegrityStore;
  audit?: AuditSink;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const NS = 'integrity';
/** articles of a PAR2 index we are willing to fetch (an index is 1-2 articles; a mislabelled recovery volume is not) */
const MAX_INDEX_ARTICLES = 12;
/** bad slices whose articles are fetched to tell source from cache damage */
const MAX_CLASSIFY_SLICES = 3;
/** how often a running check looks whether its file is still in the library */
const GONE_CHECK_MS = 5_000;

export class IntegrityVerifier {
  readonly counters = { ok: 0, bad: 0, skip: 0, source: 0, cache: 0, unknown: 0 };
  private queue: { f: LibFile; due: number }[] = [];
  private done = new Map<string, IntegrityVerdict>();
  private running = false;
  private stopped = false;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  last: { label: string; v: IntegrityVerdict; at: number } | null = null;

  constructor(readonly cfg: IntegrityConfig, private d: IntegrityDeps) {
    this.now = d.now ?? Date.now;
    this.sleep = d.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms).unref?.()));
    for (const r of d.store?.kvAll(NS) ?? []) {
      try {
        this.done.set(r.key, JSON.parse(r.value) as IntegrityVerdict);
      } catch { /* a bad row is just checked again */ }
    }
  }

  get enabled(): boolean {
    return this.cfg.mode !== 'off' && !!this.d.nntp;
  }

  private key(f: LibFile): string {
    return `${f.app}:${f.fileId}`;
  }

  /** queue a file (Ready just said yes to it); each file is checked once */
  schedule(f: LibFile): void {
    if (!this.enabled || this.stopped) return;
    const k = this.key(f);
    if (this.done.has(k) || this.queue.some((q) => this.key(q.f) === k)) return;
    this.queue.push({ f, due: this.now() + this.cfg.delayMs });
    void this.drain();
  }

  stop(): void {
    this.stopped = true;
    this.queue.length = 0;
  }

  status(): { enabled: boolean; mode: string; queued: number; running: boolean; counters: IntegrityVerifier['counters']; last: IntegrityVerifier['last'] } {
    return { enabled: this.enabled, mode: this.cfg.mode, queued: this.queue.length, running: this.running, counters: this.counters, last: this.last };
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length && !this.stopped) {
        const next = this.queue[0];
        const wait = next.due - this.now();
        if (wait > 0) await this.sleep(Math.min(wait, 5_000));
        if (next.due > this.now()) continue;
        this.queue.shift();
        const v = await this.verify(next.f);
        this.record(next.f, v);
      }
    } finally {
      this.running = false;
    }
  }

  private record(f: LibFile, v: IntegrityVerdict): void {
    this.counters[v.verdict]++;
    if (v.verdict === 'bad') this.counters[v.where]++;
    this.last = { label: f.label, v, at: this.now() };
    // a skip for a passing reason (no NZB yet, a busy provider) is not remembered: the next Ready of this file tries again
    if (v.verdict !== 'skip') {
      this.done.set(this.key(f), v);
      try {
        this.d.store?.kvPut(NS, this.key(f), JSON.stringify(v), this.now());
      } catch { /* best effort */ }
    }
    this.d.log?.('integrity: checked', { file: f.label, ...v, ...(v.verdict === 'bad' ? { badSlices: v.badSlices.slice(0, 10) } : {}) });
    if (v.verdict === 'bad') this.audit(`integrity.${v.where}`, f.label, false, { app: f.app, path: f.path, badSlices: v.badSlices.slice(0, 20), slices: v.slices, healed: v.healed ?? false });
  }

  private audit(action: string, target: string, ok: boolean, detail: Record<string, unknown>): void {
    try {
      this.d.audit?.add({ actor: 'integrity', actorName: 'Integrity check', action, target, ok, detail });
    } catch { /* best effort */ }
  }

  /** the whole check of one file (exported for tests and the admin route) */
  async verify(f: LibFile): Promise<IntegrityVerdict> {
    const t0 = this.now();
    const nntp = this.d.nntp;
    if (!nntp) return { verdict: 'skip', reason: 'no NNTP access' };
    const local = await this.d.resolve(f.path);
    if (!local) return { verdict: 'skip', reason: 'not on the mount' };
    let size: number;
    try {
      size = (await stat(local)).size;
    } catch {
      return { verdict: 'skip', reason: 'file gone' };
    }
    if (size > this.cfg.maxBytes) return { verdict: 'skip', reason: 'larger than INTEGRITY_MAX_GB' };
    const nzbPath = await findNzbz(this.cfg.nzbDir, basename(dirname(local)));
    if (!nzbPath) return { verdict: 'skip', reason: 'no NZB in the AltMount store' };
    let nzb: Nzb;
    try {
      nzb = parseNzbz(await readFile(nzbPath));
    } catch (e) {
      return { verdict: 'skip', reason: `NZB unreadable: ${String(e).slice(0, 60)}` };
    }
    const pf = await this.par2For(nzb, size);
    if ('skip' in pf) return { verdict: 'skip', reason: pf.skip };
    const { file: p2, sliceSize } = pf;
    const n = Math.ceil(size / sliceSize);
    if (p2.slices.length !== n) return { verdict: 'skip', reason: 'PAR2 slice list incomplete' };

    const bad: number[] = [];
    const fh = await open(local, 'r');
    const buf = Buffer.allocUnsafe(sliceSize);
    const bytesPerMs = (this.cfg.mbps * 1e6) / 8 / 1000;
    let readBytes = 0;
    let tRead = this.now();
    let tGone = this.now();
    try {
      for (let k = 0; k < n; k++) {
        if (this.stopped) return { verdict: 'skip', reason: 'stopped' };
        // 10 Dec: a title removed mid-check (row remove / janitor) was read to the end through the still-open handle, pulling the whole
        // 11.7 GB release into rclone's cache after it had left the library. Look again every few seconds and stop once it is gone.
        if (this.now() - tGone >= GONE_CHECK_MS) {
          tGone = this.now();
          if (!(await this.d.resolve(f.path).catch(() => null))) return { verdict: 'skip', reason: 'removed during the check' };
        }
        while (this.d.busy?.() || this.d.streaming?.()) {
          await this.sleep(2_000);
          tRead = this.now();
          readBytes = 0;
        }
        const want = Math.min(sliceSize, size - k * sliceSize);
        let got = 0;
        while (got < want) {
          const r = await fh.read(buf, got, want - got, k * sliceSize + got);
          if (!r.bytesRead) break;
          got += r.bytesRead;
        }
        if (got < want) return { verdict: 'skip', reason: `short read at slice ${k}` };
        if (!sliceMd5(buf.subarray(0, want), sliceSize).equals(p2.slices[k])) bad.push(k);
        readBytes += want;
        const ahead = readBytes / bytesPerMs - (this.now() - tRead);
        if (ahead > 5) await this.sleep(ahead);
      }
    } finally {
      await fh.close().catch(() => undefined);
    }
    const ms = this.now() - t0;
    if (!bad.length) return { verdict: 'ok', slices: n, ms };

    const where = await this.classify(nzb, size, sliceSize, p2, bad);
    const v: IntegrityVerdict = { verdict: 'bad', where, badSlices: bad, slices: n, ms };
    if (where === 'source' && this.cfg.mode === 'on' && this.d.heal) {
      try {
        await this.d.heal(f, `integrity: ${bad.length} of ${n} slices differ from the release's PAR2`);
        v.healed = true;
      } catch (e) {
        this.d.log?.('integrity: heal failed', { file: f.label, error: String(e).slice(0, 120) });
      }
    }
    return v;
  }

  /** the PAR2 description of the file this size, from the smallest PAR2 file of the release that yields one */
  private async par2For(nzb: Nzb, size: number): Promise<{ file: Par2File; sliceSize: number } | { skip: string }> {
    const cands = nzb.files.filter((x) => x.par2).sort((a, b) => a.segments.length - b.segments.length || a.bytes - b.bytes);
    if (!cands.length) return { skip: 'release has no PAR2' };
    for (const c of cands.slice(0, 2)) {
      if (c.segments.length > MAX_INDEX_ARTICLES) break;
      const parts: Buffer[] = [];
      let ok = true;
      for (const s of c.segments) {
        const r = await this.d.nntp!.body(s.id);
        if (r.state !== 'present' || !r.data) { ok = false; break; }
        const y = decodeYenc(r.data);
        if (!y.ok) { ok = false; break; }
        parts.push(y.data);
      }
      if (!ok) continue;
      const set = parsePar2(Buffer.concat(parts));
      const file = set?.files.find((x) => x.length === size);
      if (set && file) return { file, sliceSize: set.sliceSize };
    }
    return { skip: 'PAR2 index unavailable or does not describe this file' };
  }

  /** fetch the articles behind the first few bad slices straight from Usenet: do THEY match PAR2? */
  private async classify(nzb: Nzb, size: number, sliceSize: number, p2: Par2File, bad: number[]): Promise<'source' | 'cache' | 'unknown'> {
    const main = mainFile(nzb, size);
    if (!main) return 'unknown';
    const first = await this.article(main, 0);
    if (!first || first.begin !== 0) return 'unknown';
    const part = first.data.length;
    let sawSource = false;
    let sawCache = false;
    for (const k of bad.slice(0, MAX_CLASSIFY_SLICES)) {
      const from = k * sliceSize;
      const to = Math.min(size, from + sliceSize);
      const pieces: Buffer[] = [];
      for (let s = Math.floor(from / part); s * part < to; s++) {
        const a = s === 0 ? first : await this.article(main, s);
        if (!a || a.begin !== s * part) return 'unknown';
        pieces.push(a.data);
      }
      const all = Buffer.concat(pieces);
      const off = from - Math.floor(from / part) * part;
      if (sliceMd5(all.subarray(off, off + (to - from)), sliceSize).equals(p2.slices[k])) sawCache = true;
      else sawSource = true;
    }
    return sawSource ? 'source' : sawCache ? 'cache' : 'unknown';
  }

  /** segment index (0-based) of the main file, decoded and CRC-checked; null when it cannot be had */
  private async article(main: NzbFile, i: number): Promise<{ data: Buffer; begin?: number } | null> {
    const s = main.segments[i];
    if (!s) return null;
    const r = await this.d.nntp!.body(s.id);
    if (r.state !== 'present' || !r.data) return null;
    const y = decodeYenc(r.data);
    return y.ok ? { data: y.data, begin: y.begin } : null;
  }
}

/** the NZB file that is our file: the largest non-PAR2 file (a single-file release), when its encoded size is plausible for `size` */
function mainFile(nzb: Nzb, size: number): NzbFile | null {
  const m = nzb.files.filter((x) => x.main).sort((a, b) => b.bytes - a.bytes)[0];
  if (!m) return null;
  // yEnc adds 1-3 % (escapes, line ends, headers); an archive set would not come close to the file's size
  return !m.bytes || (m.bytes >= size && m.bytes <= size * 1.1) ? m : null;
}
