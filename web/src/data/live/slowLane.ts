// A browser opens six connections to one server on plain http (every TV and computer at home). Sports data and trailer checks can each take
// seconds while their sources answer, so six of them at once left none: the address changed and the old page stayed up, or the new one sat on
// its spinner (24 Dec 2026, the live app after opening all leagues). These requests now share four; two are always free for the page being
// opened. The newest goes first: it belongs to the page on screen. Over https (HTTP/2) there is no such limit and nothing waits here.
// The Sports page's own list (/api/sports, one request) is not among them: asked for again after "slow down" or a restart, it stood behind four
// slow scoreboards and the whole page stayed grey (26 Dec 2026).
const SLOW = /^\/api\/(sports\/|(preview|yt)(\/|$|\?))/;
export const isSlow = (path: string): boolean => SLOW.test(path);

export class Lane {
  private busy = 0;
  private waiting: (() => void)[] = [];
  constructor(private room = 4) {}
  async run<T>(ask: () => Promise<T>): Promise<T> {
    // (a finished request hands its place straight to the next one, so a newcomer can't slip in between)
    if (this.busy >= this.room) await new Promise<void>((go) => this.waiting.push(go));
    else this.busy++;
    try {
      return await ask();
    } finally {
      const next = this.waiting.pop();
      if (next) next();
      else this.busy--;
    }
  }
}
