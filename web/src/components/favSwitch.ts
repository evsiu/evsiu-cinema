// The logic behind a channel's favourite star (useChannelFav.ts), without React so its races can be tested.
//
// 26 Dec 2026: on, off, on could end on "off". After each save every list is read again, and a list read before the second press landed after it:
// it said "on", the star followed it, and the third press then switched that "on" off. So a list read is not believed for LIST_LAG_MS after a
// save; what the list says once that has passed is followed (another device may have changed it).

export const LIST_LAG_MS = 5_000;

export class FavSwitch {
  /** what the star shows now */
  private cur: boolean;
  /** what the server last confirmed */
  private saved: boolean;
  /** a wish not sent yet */
  private want: boolean | null = null;
  private busy = false;
  /** what the channel list last said */
  private listed: boolean;
  private lag?: ReturnType<typeof setTimeout>;

  constructor(on: boolean, private readonly show: (on: boolean) => void) {
    this.cur = this.saved = this.listed = on;
  }

  /** the list was read again: follow it, unless a press is being saved or was saved a moment ago */
  list(on: boolean): void {
    this.listed = on;
    if (this.busy || this.want !== null || this.lag !== undefined) return;
    this.cur = this.saved = on;
    this.show(on);
  }

  /** a press: the star flips at once; saves go one at a time and the last wish is the one that is sent. `saved` runs after the last one */
  press(save: (on: boolean) => Promise<void>, saved: () => void, failed: () => void): void {
    this.cur = !this.cur;
    this.show(this.cur);
    this.want = this.cur;
    if (!this.busy) void this.flush(save, saved, failed);
  }

  private async flush(save: (on: boolean) => Promise<void>, saved: () => void, failed: () => void): Promise<void> {
    this.busy = true;
    try {
      while (this.want !== null) {
        const v = this.want;
        this.want = null;
        if (v === this.saved) continue;
        await save(v);
        this.saved = v;
      }
      this.holdList();
      saved();
    } catch {
      this.want = null;
      this.cur = this.saved;
      this.show(this.saved);
      failed();
    } finally {
      this.busy = false;
    }
  }

  private holdList(): void {
    clearTimeout(this.lag);
    this.lag = setTimeout(() => {
      this.lag = undefined;
      this.list(this.listed);
    }, LIST_LAG_MS);
  }

  dispose(): void {
    clearTimeout(this.lag);
    this.lag = undefined;
  }
}
