// What a person set in the player that outlives one playback session. Every audio / quality switch, reconnect and next episode makes a
// new session and a new VideoPlayer under it (Player.tsx key = playSessionId); without this the sleep timer, the speed, the sound
// effects and burned-in subtitles silently went back to their defaults. In memory only: a reload starts clean.
export type Sleep = null | { kind: 'episode'; itemId: string } | { kind: 'timer'; endsAt: number; minutes: number };

interface Target { titleId: string; itemId: string; live?: unknown }

export class Sitting {
  private rate: { titleId: string; value: number } | null = null;
  private fx = { dialogue: false, night: false };
  private sleep: Sleep = null;
  private burn: { itemId: string; index: number } | null = null;

  /** the speed follows the title (every episode of a show); another title starts at normal speed, and so does Live TV */
  rateFor(s: Target): number {
    return !s.live && this.rate?.titleId === s.titleId ? this.rate.value : 1;
  }
  setRate(s: Target, value: number): void {
    this.rate = { titleId: s.titleId, value };
  }

  /** Enhance Dialogue / Reduce Loud Sounds are about the room, not the title: they stay until turned off */
  fxNow(): { dialogue: boolean; night: boolean } {
    return this.fx;
  }
  setFx(fx: { dialogue: boolean; night: boolean }): void {
    this.fx = fx;
  }

  /** a timer runs on across episodes and titles until it ends; "end of episode" belongs to the item it was set on */
  sleepFor(s: Target, now = Date.now()): Sleep {
    const z = this.sleep;
    if (z && (z.kind === 'timer' ? z.endsAt <= now : z.itemId !== s.itemId)) this.sleep = null;
    return this.sleep;
  }
  setSleep(z: Sleep): void {
    this.sleep = z;
  }

  /** the subtitle track painted into the picture (the person said yes to it): the item's next sessions ask for it too */
  burnFor(itemId: string): number | null {
    return this.burn?.itemId === itemId ? this.burn.index : null;
  }
  setBurn(itemId: string, index: number | null): void {
    this.burn = index === null ? null : { itemId, index };
  }
}

export const sitting = new Sitting();

/** quick skips (fast-forward / rewind keys, the corner player's ±10 s): the first lands at once, more presses right after it add up and
 *  land as one jump, so five presses are two loads and not five */
export const SKIP_JOIN_MS = 400;
/** a held key repeats ~30 times a second: only this often counts */
export const SKIP_HELD_MS = 125;

export class SkipJoiner {
  private last = -Infinity;
  /** 'now' = seek at once, 'join' = add to the pending jump, 'drop' = a held key repeating faster than it counts */
  press(now: number, held: boolean): 'now' | 'join' | 'drop' {
    const gap = now - this.last;
    if (held && gap < SKIP_HELD_MS) return 'drop';
    this.last = now;
    return gap < SKIP_JOIN_MS ? 'join' : 'now';
  }
}
