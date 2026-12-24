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

/** steps on the play bar (a remote's or keyboard's arrows): this long after the last press the bar counts as let go. A thumb pressing
 *  again and again leaves 150-300 ms between presses */
export const STEP_REST_MS = 350;
/** a step back this short is still on the server (it was just played), so it opens as fast as what the player holds */
const JUST_PLAYED_SEC = 30;

/**
 * Steps on the play bar. Every press used to wait 0.6 s (TV app: 0.7 s) before anything moved, also into a part the player already
 * held, which opens in under 0.1 s (24 Dec, measured). Now the first press of a row lands at once when its spot is ready; the presses
 * after it add up and land as one jump when they stop, so a row of presses into parts not loaded still asks the server once.
 */
export class StepLander {
  private landed: number | null = null;
  private busy = false;
  /** true = go to `target` now. Either way `rest()` comes STEP_REST_MS after the last press */
  press(from: number, target: number, bufferedTo: number): boolean {
    const first = !this.busy;
    this.busy = true;
    if (!first) return false;
    const now = target >= from ? target <= bufferedTo : from - target <= JUST_PLAYED_SEC;
    if (now) this.landed = target;
    return now;
  }
  /** the presses stopped (or OK, or a finger took over) at `target`: true = it still has to go there */
  rest(target: number): boolean {
    const go = this.landed !== target;
    this.landed = null;
    this.busy = false;
    return go;
  }
}

/** how far the player holds the film without a gap from where it is (s) */
export function bufferedTo(v: { currentTime: number; buffered: TimeRanges }): number {
  for (let i = 0; i < v.buffered.length; i++) if (v.currentTime >= v.buffered.start(i) - 0.1 && v.currentTime <= v.buffered.end(i)) return v.buffered.end(i) - 0.5;
  return v.currentTime;
}
