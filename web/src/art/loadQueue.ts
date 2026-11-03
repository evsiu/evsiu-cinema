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
}

interface Item {
  start: () => void;
  prio: number;
  order: number;
  seq: number;
  started: boolean;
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
  /** hold back everything but eager art (a fast scroll), or let it go again */
  hold(on: boolean): void {
    if (this.held === on) return;
    this.held = on;
    if (!on) this.pump();
  }

  /** ask for a slot; `start` runs when it is this request's turn. The returned function frees the slot (or drops the request if it never started). Safe to call twice. */
  request(start: () => void, prio = 2, order = 0): () => void {
    const it: Item = { start, prio, order, seq: this.seq++, started: false };
    this.waiting.push(it);
    this.pump();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (it.started) {
        this.active--;
        this.pump();
        return;
      }
      const i = this.waiting.indexOf(it);
      if (i >= 0) this.waiting.splice(i, 1);
    };
  }

  private pickIndex(): number {
    let best = -1;
    for (let i = 0; i < this.waiting.length; i++) {
      const w = this.waiting[i]!;
      if (this.held && w.prio > 0) continue;
      if (best < 0) best = i;
      else {
        const b = this.waiting[best]!;
        if (w.prio < b.prio || (w.prio === b.prio && (w.order < b.order || (w.order === b.order && w.seq < b.seq)))) best = i;
      }
    }
    return best;
  }

  private pump(): void {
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
      it.start();
    }
  }
}
