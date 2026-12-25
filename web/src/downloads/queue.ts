// What still has to be saved on this device: a season is saved one episode after another, and a title that is not on the server yet is
// fetched there first. The list lives in localStorage, so it survives a reload, a crash or a closed app, and every waiting item can be
// cancelled (its fetch on the server is called off too). One tab works through it at a time; the others see the same list.
// No browser globals in the class: unit tested in tests/unit/downloads-queue.test.ts.
import type { DownloadQuality } from '../../../shared/downloads';
import type { CinemaSource, TitleSummary } from '../../../shared/types';
import { failureKind, OutOfSpaceError, type DownloadEngine } from './engine';

export interface QueueItem {
  key: string;
  /** enough of the title to ask the server for it again after a restart */
  title: Pick<TitleSummary, 'id' | 'title' | 'kind' | 'availability'>;
  episodeId?: string;
  /** "S2 E4" for an episode */
  label?: string;
  quality: DownloadQuality;
  keepDays?: number;
  afterPlayHours?: number;
  poster?: string;
  /** not on the server yet: fetched there first */
  fetch?: boolean;
  /** who asked: only while this profile is signed in is it worked on */
  profile?: string;
}

export type QueuePhase = 'waiting' | 'preparing' | 'starting';
export type Outcome = { kind: 'done' | 'paused' | 'cancelled' } | { kind: 'failed'; message: string; space?: boolean };

export interface QueueDeps {
  engine: DownloadEngine;
  source: Pick<CinemaSource, 'prepare' | 'cancelPrepare'>;
  store: { load(): QueueItem[]; save(l: QueueItem[]): void };
  deviceId: string;
  deviceName: string;
  profileId?(): string | undefined;
  /** run as the only tab working on the list (waits for its turn) */
  exclusive?(f: () => Promise<void>): Promise<void>;
  /** waits after a try with no connection (ms) */
  waitMs?: number[];
}

export const queueKey = (titleId: string, episodeId?: string): string => `${titleId}|${episodeId ?? ''}`;

interface Prep {
  done: Promise<void>;
  settled: boolean;
  cancel(): void;
}

export class DownloadQueue {
  private subs = new Set<() => void>();
  private outcomes = new Map<string, Outcome>();
  private preps = new Map<string, Prep>();
  private active: { key: string; ac: AbortController; done: Promise<void> } | null = null;
  private pumping: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  constructor(private d: QueueDeps) {}

  subscribe(f: () => void): () => void {
    this.subs.add(f);
    return () => void this.subs.delete(f);
  }
  private emit(): void {
    for (const f of [...this.subs]) f();
  }
  items(): QueueItem[] {
    return this.d.store.load();
  }
  phases(): Map<string, QueuePhase> {
    return new Map(this.items().map((i) => {
      const p = this.preps.get(i.key);
      return [i.key, p && !p.settled ? 'preparing' : this.active?.key === i.key ? 'starting' : 'waiting'];
    }));
  }

  /** put these at the end and get going; resolves when every one of them is saved, failed or cancelled */
  async add(items: QueueItem[]): Promise<Outcome[]> {
    const have = this.items();
    const fresh = items.filter((i) => !have.some((h) => h.key === i.key));
    for (const i of items) this.outcomes.delete(i.key);
    this.d.store.save([...have, ...fresh]);
    this.emit();
    void this.pump();
    const keys = new Set(items.map((i) => i.key));
    const busy = () => this.items().some((i) => keys.has(i.key));
    if (busy()) await new Promise<void>((res) => {
      const off = this.subscribe(() => !busy() && (off(), res()));
    });
    // (one that another tab finished has no outcome here)
    return items.map((i) => this.outcomes.get(i.key) ?? { kind: 'paused' });
  }

  /** take these off the list: a fetch on the server is called off, a copy that has started is deleted */
  async cancel(keys: string[]): Promise<void> {
    const out = new Set(keys);
    for (const k of keys) if (this.items().some((i) => i.key === k)) this.outcomes.set(k, { kind: 'cancelled' });
    const was = this.active && out.has(this.active.key) ? this.active : null;
    this.d.store.save(this.items().filter((i) => !out.has(i.key)));
    this.changed();
    await was?.done;
  }

  /** the list changed (here, or in another tab): what is no longer on it stops */
  changed(): void {
    const on = new Set(this.items().map((i) => i.key));
    for (const [k, p] of this.preps) if (!on.has(k)) this.preps.delete(k), p.cancel();
    if (this.active && !on.has(this.active.key)) this.active.ac.abort();
    this.emit();
  }

  /** there may be a connection again: don't sit out the wait */
  poke(): void {
    this.wake?.();
  }

  private finish(i: QueueItem, o: Outcome): void {
    if (!this.outcomes.has(i.key)) this.outcomes.set(i.key, o);
    this.preps.delete(i.key);
    this.d.store.save(this.items().filter((x) => x.key !== i.key));
    this.emit();
  }

  private next(after?: string): QueueItem | undefined {
    const me = this.d.profileId?.();
    const l = this.items().filter((i) => !i.profile || !me || i.profile === me);
    return after === undefined ? l[0] : l[l.findIndex((i) => i.key === after) + 1];
  }

  /** the normal on-demand path, up to "it can be played" */
  private prepare(i: QueueItem): Promise<void> {
    if (!i.fetch) return Promise.resolve();
    const hit = this.preps.get(i.key);
    if (hit) return hit.done;
    const title = i.title as TitleSummary;
    let stop: (() => void) | undefined;
    let end: ((e: Error) => void) | undefined;
    const p: Prep = {
      settled: false,
      done: Promise.resolve(),
      cancel: () => {
        if (p.settled) return;
        end?.(Object.assign(new Error('cancelled'), { name: 'AbortError' }));
        void this.d.source.cancelPrepare?.(title, { episodeId: i.episodeId }).catch(() => undefined);
      },
    };
    p.done = new Promise<void>((res, rej) => {
      const settle = (f: () => void) => {
        if (p.settled) return;
        p.settled = true;
        stop?.();
        f();
        this.emit();
      };
      end = (e) => settle(() => rej(e));
      stop = this.d.source.prepare(title, (ev) => {
        if (ev.step === 'ready') settle(res);
        else if (ev.step === 'failed') settle(() => rej(new Error(ev.message || 'Couldn’t find a copy to download')));
      }, { episodeId: i.episodeId });
      if (p.settled) stop();
    });
    p.done.catch(() => undefined);
    this.preps.set(i.key, p);
    this.emit();
    return p.done;
  }

  pump(): Promise<void> {
    if (this.pumping) return this.pumping;
    const run = () => this.loop();
    this.pumping = (this.d.exclusive ? this.d.exclusive(run) : run()).then(() => true, () => false).then((ok) => {
      this.pumping = null;
      // something was added between the last look and now. Never straight after a failure: a page that is being closed is refused the lock at
      // once, so asking again span for ever and held up the page that was opening (24 Dec 2026). The keeper looks again by itself
      if (ok && this.next()) return this.pump();
    });
    return this.pumping;
  }

  private async loop(): Promise<void> {
    // a copy that stopped half-way comes first: never two downloads at once
    await this.d.engine.autoResume();
    const waits = this.d.waitMs ?? [5000, 15_000, 30_000, 60_000];
    let tries = 0;
    for (let i = this.next(); i; i = this.next()) {
      const ac = new AbortController();
      const work = this.one(i, ac);
      this.active = { key: i.key, ac, done: work.then(() => undefined, () => undefined) };
      this.emit();
      const wait = await work;
      this.active = null;
      if (!wait) {
        tries = 0;
        continue;
      }
      await new Promise<void>((res) => {
        const t = setTimeout(res, waits[Math.min(tries++, waits.length - 1)]);
        this.wake = () => (clearTimeout(t), res());
      });
      this.wake = null;
    }
  }

  /** one item; true = there was no connection, try it again */
  private async one(i: QueueItem, ac: AbortController): Promise<boolean> {
    try {
      // it has a copy here already (the app closed while it was being saved: that one carries on by itself)
      const mine = (await this.d.engine.list()).find((l) => l.rec.titleId === i.title.id && (l.rec.episodeId ?? '') === (i.episodeId ?? ''));
      if (mine && mine.status !== 'error') return this.finish(i, { kind: mine.status === 'done' ? 'done' : 'paused' }), false;
      if (mine) await this.d.engine.remove(mine.rec.id);
      await this.prepare(i);
      if (ac.signal.aborted) return this.finish(i, { kind: 'cancelled' }), false;
      // the next one is fetched on the server while this one is saved
      const n = this.next(i.key);
      if (n) void this.prepare(n);
      const l = await this.d.engine.start({ titleId: i.title.id, episodeId: i.episodeId, quality: i.quality, deviceId: this.d.deviceId, deviceName: this.d.deviceName, kind: i.title.kind, poster: i.poster, keepDays: i.keepDays, afterPlayHours: i.afterPlayHours }, ac.signal);
      this.finish(i, l.status === 'done' ? { kind: 'done' } : l.status === 'error' ? { kind: 'failed', message: l.error ?? 'Download failed' } : { kind: 'paused' });
    } catch (e) {
      if (ac.signal.aborted || (e as Error).name === 'AbortError') this.finish(i, { kind: 'cancelled' });
      else if (e instanceof OutOfSpaceError) this.stopTitle(i, { kind: 'failed', message: e.message, space: true });
      else if ((e as { code?: string }).code === 'download_limit') this.stopTitle(i, { kind: 'failed', message: (e as Error).message });
      else if (failureKind(e) === 'retry') return true;
      else this.finish(i, { kind: 'failed', message: (e as Error).message || 'Couldn’t download that' });
    }
    return false;
  }

  /** the rest of this season would meet the same end: it goes off the list, and whatever was being fetched for it is called off */
  private stopTitle(i: QueueItem, o: Outcome): void {
    for (const x of this.items()) if (x.title.id === i.title.id && x.key !== i.key) this.outcomes.set(x.key, { kind: 'cancelled' });
    this.finish(i, o);
    this.d.store.save(this.items().filter((x) => x.title.id !== i.title.id));
    this.changed();
  }
}
