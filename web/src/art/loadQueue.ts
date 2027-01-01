// Priority queue for image downloads (pure; tests/unit/poster-smooth.test.ts).
//
// Lower `prio` first: 0 eager art (hero, backdrops, logos: never held), 1 on screen now, 2 just ahead in the scroll direction,
// 3 behind / elsewhere. Inside one priority the smaller `order` (distance from the viewport, px) goes first, so after a fling the
// pictures nearest the middle of what you are looking at arrive first. While the queue is `hold`-ing (the page is being flung
// past) nothing but prio 0 starts: tiles that are gone by the time a download would finish never cost a request.

export interface QueueOpts {
  max: number;
  /** extra slots only for priority <= 1 (on screen now): after a fling the visible tiles must not wait behind look-ahead downloads */
  urgentExtra?: number;
  /** while held (the page is being flung past), this many pictures that are on screen right now (re-ranked when picked) may still load,
   *  so a tile you are looking at mid-scroll is not blank until the page stops. 0 = nothing but eager art while held */
  heldSlots?: number;
}

/** where a waiting picture is now (its card may have scrolled away since it asked): a fresh priority and distance, or undefined if unknown */
export type Rank = () => { prio: number; order: number } | undefined;

interface Item {
  start: () => void;
  rank?: Rank;
  prio: number;
  order: number;
  seq: number;
  started: boolean;
  /** started during a hold on one of the heldSlots */
  heldSlot?: boolean;
  /** when it was last checked against the screen while held (checkSeq) */
  checked?: number;
}

export class LoadQueue {
  private waiting: Item[] = [];
  private active = 0;
  private seq = 0;
  private held = false;
  constructor(private opts: QueueOpts) {}

  get running(): number {
    return this.active;
  }
  get queued(): number {
    return this.waiting.length;
  }
  get isHeld(): boolean {
    return this.held;
  }
  setMax(n: number): void {
    this.opts.max = Math.max(1, n);
    this.pump();
  }
  private ceiling = 9;
  /** only pictures up to this priority may start for now (art/lead.ts: the big picture has the line first); 9 = everything */
  upTo(prio: number): void {
    if (this.ceiling === prio) return;
    const more = prio > this.ceiling;
    this.ceiling = prio;
    if (more) this.pump();
  }
  /** hold back everything but eager art (a fast scroll), or let it go again */
  hold(on: boolean): void {
    if (this.held === on) return;
    this.held = on;
    if (!on) {
      // the page has stopped: what asked during the fling is re-ranked by where it is now, so the pictures on screen go first and the
      // ones the page was flung past (still queued at their old "on screen" priority) wait behind them
      this.rerank();
      this.pump();
    }
  }

  /** refresh every waiting request's priority from where its picture is now */
  rerank(): void {
    for (const w of this.waiting) {
      const r = w.rank?.();
      if (r && w.prio > 0) { w.prio = r.prio; w.order = r.order; }
    }
  }

  /** ask for a slot; `start` runs when it is this request's turn. The returned function frees the slot (or drops the request if it never started). Safe to call twice. */
  request(start: () => void, prio = 2, order = 0, rank?: Rank): () => void {
    const it: Item = { start, rank, prio, order, seq: this.seq++, started: false };
    this.waiting.push(it);
    this.pump();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (it.started) {
        this.active--;
        if (it.heldSlot) this.heldActive--;
        this.pump();
        return;
      }
      const i = this.waiting.indexOf(it);
      if (i >= 0) this.waiting.splice(i, 1);
    };
  }

  private heldActive = 0;
  /** pictures found off screen in this pump (held only): not checked again until the next pump */
  private offNow = new Set<Item>();
  /** layout reads one pump may spend finding on-screen pictures while held */
  private static readonly HELD_CHECKS = 4;
  private checks = 0;
  private checkSeq = 0;

  /** while held: look again for pictures that have come on screen (the page moved, nothing asked); cheap when there is no room */
  nudge(): void {
    if (this.held && this.heldActive < (this.opts.heldSlots ?? 0) && this.waiting.length) this.pump();
  }

  private pickIndex(): number {
    // held: eager art, plus (up to heldSlots) pictures that are on screen at this moment. Pictures that asked as "on screen" or
    // "just ahead" are checked against where their card is now, nearest first, at most HELD_CHECKS layout reads per pump
    const heldRoom = this.held && this.heldActive < (this.opts.heldSlots ?? 0);
    for (;;) {
      let best = -1;
      for (let i = 0; i < this.waiting.length; i++) {
        const w = this.waiting[i]!;
        if (w.prio > this.ceiling) continue;
        if (this.held && w.prio > 0 && (!heldRoom || w.prio > 2 || this.offNow.has(w))) continue;
        if (best < 0) best = i;
        else {
          const b = this.waiting[best]!;
          // held: the least recently checked go first, so a long queue is walked a few per pump instead of re-reading the same ones
          const wc = this.held ? (w.checked ?? 0) : 0;
          const bc = this.held ? (b.checked ?? 0) : 0;
          if (w.prio < b.prio || (w.prio === b.prio && (wc < bc || (wc === bc && (w.order < b.order || (w.order === b.order && w.seq < b.seq)))))) best = i;
        }
      }
      if (best < 0) return -1;
      const w = this.waiting[best]!;
      if (!this.held || w.prio === 0) return best;
      if (!w.rank) { if (w.prio <= 1) return best; this.offNow.add(w); continue; }
      if (this.checks >= LoadQueue.HELD_CHECKS) return -1;
      this.checks++;
      w.checked = ++this.checkSeq;
      const r = w.rank();
      if (r) { w.prio = r.prio; w.order = r.order; }
      if (r && r.prio <= 1) return best;
      if (!r) w.prio = 3; // gone: rerank() places it again once the page stops
      this.offNow.add(w);
    }
  }

  private pump(): void {
    this.offNow.clear();
    this.checks = 0;
    // eager art may exceed the cap by a little (it is the first thing a page needs); everything else waits for a free slot
    for (;;) {
      const i = this.pickIndex();
      if (i < 0) return;
      const it = this.waiting[i]!;
      const cap = this.opts.max + (it.prio <= 1 ? (this.opts.urgentExtra ?? 0) : 0);
      if (this.active >= cap && it.prio > 0) return;
      this.waiting.splice(i, 1);
      it.started = true;
      this.active++;
      if (this.held && it.prio > 0) {
        this.heldActive++;
        it.heldSlot = true;
      }
      it.start();
    }
  }
}
