// Next-row poster prefetch on D-pad focus moves. When focus lands on a card, the first few pictures of the row that comes next in the
// direction the user is moving (Down: the row below, Up: the row above) are fetched at the lowest priority (3), so by the time the
// press arrives the posters are in the HTTP cache. Rows that are already mounted are left alone (their own cards load through the
// same queue); this is for the rows still showing placeholders.
//
// Bounded and polite:
//  - queue priority 3: starts only when a slot is free after everything on screen / just ahead, so the TV cap (6 parallel) is never exceeded
//    and nothing starts while the queue is held for a fast scroll (the scroll gate);
//  - at most `maxUrls` pictures per focus move (TV 4, others 8) and only when fewer than `backlog` requests are already waiting;
//  - the plan for a row is made once (`planned`), a newer focus move cancels pictures of the previous plan that have not started;
//  - a picture already prefetched is not asked for again (bounded memory of URLs).
import type { LoadQueue } from './loadQueue';

export interface RowReg {
  /** the row's picture URLs in card order (raw, unsized) */
  urls(): string[];
  /** true while the row's cards are mounted (they load their own pictures) */
  mounted(): boolean;
}
const regs = new WeakMap<Element, RowReg>();
export function registerRow(el: Element, reg: RowReg): () => void {
  regs.set(el, reg);
  return () => { if (regs.get(el) === reg) regs.delete(el); };
}

/** the neighbouring row element (a sibling carrying data-row-id) in a vertical direction */
export function neighbourRow(row: Element, dir: 1 | -1): Element | null {
  for (let n = dir > 0 ? row.nextElementSibling : row.previousElementSibling; n; n = dir > 0 ? n.nextElementSibling : n.previousElementSibling) {
    if (n.hasAttribute('data-row-id')) return n;
  }
  return null;
}

export interface PrefetchDeps {
  queue: Pick<LoadQueue, 'request' | 'queued'>;
  /** pictures per focus move */ maxUrls: number;
  /** no new prefetch while this many requests wait already */ backlog: number;
  /** start downloading `url`; call `done` when finished or failed */ load(url: string, done: () => void): void;
  /** the scroll gate: true while the page is being flung past */ fast(): boolean;
  /** raw URL -> the sized URL the card itself will ask for (so the cache entry is the one that gets used) */ size(url: string, row: Element): string;
}

export class RowPrefetcher {
  private planned = '';
  private pending: { free: () => void; started: boolean }[] = [];
  private seen = new Set<string>();
  constructor(private d: PrefetchDeps) {}

  /** a card inside `from` (any element of its row) just got focus while moving `dir` (1 = down, -1 = up) */
  focusMoved(from: Element, dir: 1 | -1): number {
    if (this.d.fast()) return 0;
    const row = from.closest('[data-row-id]');
    if (!row) return 0;
    const target = neighbourRow(row, dir);
    const reg = target ? regs.get(target) : undefined;
    if (!target || !reg || reg.mounted()) return 0;
    const id = (target.getAttribute('data-row-id') ?? '') + ':' + dir;
    if (id === this.planned) return 0;
    this.cancel();
    if (this.d.queue.queued >= this.d.backlog) return 0; // plan again on the next move
    this.planned = id;
    const urls: string[] = [];
    for (const u of reg.urls()) {
      if (urls.length >= this.d.maxUrls) break;
      if (!u || !u.includes('/api/img?')) continue; // procedural art is drawn locally: nothing to download
      const s = this.d.size(u, target);
      if (this.seen.has(s)) continue;
      urls.push(s);
    }
    urls.forEach((s, i) => {
      const p: { free: () => void; started: boolean } = { free: () => undefined, started: false };
      p.free = this.d.queue.request(() => {
        p.started = true;
        this.remember(s);
        this.d.load(s, () => p.free());
      }, 3, i);
      this.pending.push(p);
    });
    return urls.length;
  }

  /** drop what has not started (a newer move replaced the plan); in-flight downloads finish */
  cancel(): void {
    for (const p of this.pending) if (!p.started) p.free(); // a started one keeps its slot until its download ends
    this.pending = [];
    this.planned = '';
  }

  private remember(u: string): void {
    this.seen.add(u);
    if (this.seen.size > 300) this.seen.delete(this.seen.values().next().value as string);
  }
}
