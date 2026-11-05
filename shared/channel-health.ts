// Per-channel health (pure; unit-tested in tests/unit/b16-channel-health.test.ts, exercised through the BFF in tests/contract/b16-dead-channels.test.ts).
//
// A live channel that cannot be played is flagged so the guide can grey it instead of offering a tile that fails every time:
//   fail('play-500' | 'segment-404' | 'all-down')   one failure; a second one inside `windowMs` (or an 'all-down', which means every stream of the
//                                                   channel was tried and none answered) marks the channel DEAD for `deadMs`, doubling on every
//                                                   further death up to `maxDeadMs`
//   ok()                                            a first segment arrived: the channel is healthy again (flag and strikes cleared)
// A dead flag expires by itself, so the channel gets another chance (the guide un-greys it and a press is a fresh probe). Nothing is stored on
// disk and a restart forgets everything: a flag is a hint about the last few minutes, never a verdict.
import type { LiveChannel } from './types';

export type ChannelFault = 'play-500' | 'segment-404' | 'all-down';

export interface ChannelHealthOptions {
  /** two failures inside this window kill the channel */
  windowMs: number;
  /** first death lasts this long */
  deadMs: number;
  /** repeated deaths double the time, up to this */
  maxDeadMs: number;
  /** how many keys are remembered */
  cap: number;
}

export const DEFAULT_CHANNEL_HEALTH: ChannelHealthOptions = { windowMs: 10 * 60_000, deadMs: 10 * 60_000, maxDeadMs: 6 * 3600_000, cap: 2000 };

interface Entry { fails: { at: number; kind: ChannelFault }[]; deaths: number; deadUntil: number; last?: ChannelFault }

/** the key a channel is known by: playback resolves a channel by name, so the name (trimmed, lower case) is the one stable handle */
export const channelKey = (name: string | undefined | null): string => (name ?? '').trim().toLowerCase();

export class ChannelHealth {
  private m = new Map<string, Entry>();
  /** bumped on every change of who is dead: callers cache decorated guides against it */
  version = 0;
  constructor(readonly opts: ChannelHealthOptions = DEFAULT_CHANNEL_HEALTH, private now: () => number = Date.now) {}

  /** one failure. Returns true when this one made the channel dead. */
  fail(name: string, kind: ChannelFault): boolean {
    const key = channelKey(name);
    if (!key) return false;
    const t = this.now();
    const e = this.m.get(key) ?? { fails: [], deaths: 0, deadUntil: 0 };
    e.fails = e.fails.filter((f) => t - f.at < this.opts.windowMs);
    e.fails.push({ at: t, kind });
    e.last = kind;
    let died = false;
    if (t >= e.deadUntil && (kind === 'all-down' || e.fails.length >= 2)) {
      e.deaths++;
      e.deadUntil = t + Math.min(this.opts.maxDeadMs, this.opts.deadMs * 2 ** (e.deaths - 1));
      e.fails = [];
      died = true;
      this.version++;
    }
    this.m.delete(key);
    this.m.set(key, e);
    if (this.m.size > this.opts.cap) this.m.delete(this.m.keys().next().value as string);
    return died;
  }

  /** a first segment arrived: healthy again */
  ok(name: string): void {
    const key = channelKey(name);
    const e = this.m.get(key);
    if (!e) return;
    const wasDead = e.deadUntil > this.now();
    this.m.delete(key);
    if (wasDead) this.version++;
  }

  isDead(name: string): boolean {
    const e = this.m.get(channelKey(name));
    return !!e && e.deadUntil > this.now();
  }

  /** why the channel is dead (the last fault), or undefined */
  why(name: string): ChannelFault | undefined {
    const e = this.m.get(channelKey(name));
    return e && e.deadUntil > this.now() ? e.last : undefined;
  }

  /** the dead channels now (keys), and when the flag lapses (ms epoch) */
  dead(): Map<string, number> {
    const t = this.now();
    const out = new Map<string, number>();
    for (const [k, e] of this.m) if (e.deadUntil > t) out.set(k, e.deadUntil);
    return out;
  }
}

/**
 * The guide as the viewer should see it: channels the health says are dead carry `dead: true`. The array is returned as it came when nothing is
 * dead (same reference, so the BFF's response cache keeps hitting).
 */
export function markDeadChannels(channels: LiveChannel[], health: Pick<ChannelHealth, 'dead'>): LiveChannel[] {
  const dead = health.dead();
  if (!dead.size) return channels;
  let any = false;
  const out = channels.map((c) => {
    if (!dead.has(channelKey(c.name))) return c;
    any = true;
    return c.dead ? c : { ...c, dead: true };
  });
  return any ? out : channels;
}

/** dead channels after the live ones (a favourite stays where it is: the person put it there), original order kept otherwise */
export function orderByHealth<T extends { dead?: boolean; favorite?: boolean }>(channels: T[]): T[] {
  if (!channels.some((c) => c.dead && !c.favorite)) return channels;
  return [...channels.filter((c) => !c.dead || c.favorite), ...channels.filter((c) => c.dead && !c.favorite)];
}
