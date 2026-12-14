// Per-channel health (pure; unit-tested in tests/unit/channel-health.test.ts, exercised through the BFF in tests/contract/dead-channels.test.ts).
//
// A live channel that cannot be played is flagged so the guide can grey it instead of offering a tile that fails every time:
//   fail('play-500' | 'segment-404' | 'all-down')   one failure; a second one inside `windowMs` (or an 'all-down', which means every stream of the
//                                                   channel was tried and none answered) marks the channel DEAD for `deadMs`, doubling on every
//                                                   further death up to `maxDeadMs`
//   down('play-500' | 'segment-404')               the request already retried once (the play, or the first segment) and failed again: the channel is
//                                                   DOWN for a short `downMs` (default 3 min), at once, without the two-strike rule. A press during that time
//                                                   answers "unavailable right now" immediately (no spinner); the guide greys it like a dead one. It lapses on
//                                                   its own and never doubles
//   ok()                                            a first segment arrived: the channel is healthy again (flag and strikes cleared)
// A dead flag expires by itself, so the channel gets another chance (the guide un-greys it and a press is a fresh probe). Nothing is stored on
// disk and a restart forgets everything: a flag is a hint about the last few minutes, never a verdict.
import type { LiveChannel } from './types';

/** what the player shows for a channel that is down (play answered 5xx twice, or its first segment was 404 twice) */
export const CHANNEL_DOWN_MESSAGE = 'This channel is unavailable right now. Try another channel, or try again in a few minutes.';

/** what the player shows for a channel the picture check hid (its source shows no picture, or only a "not available" card) */
export const offAirMessage = (name: string): string => `${name.trim() || 'This channel'} isn’t on air right now. Try another channel, or try again later.`;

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
  /** a retried-and-failed play / first segment keeps the channel down this long */
  downMs: number;
}

export const DEFAULT_CHANNEL_HEALTH: ChannelHealthOptions = { windowMs: 10 * 60_000, deadMs: 10 * 60_000, maxDeadMs: 6 * 3600_000, cap: 2000, downMs: 3 * 60_000 };

interface Entry { fails: { at: number; kind: ChannelFault }[]; deaths: number; deadUntil: number; downUntil?: number; last?: ChannelFault }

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
    if (t >= Math.max(e.deadUntil, 0) && (kind === 'all-down' || e.fails.length >= 2)) {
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

  /**
   * The request retried once already and failed again (a play that answered 5xx twice, a first segment that was 404 twice): down for `downMs`.
   * Returns true when the channel was not already flagged (the guide's cache must be rebuilt).
   */
  down(name: string, kind: 'play-500' | 'segment-404'): boolean {
    const key = channelKey(name);
    if (!key) return false;
    const t = this.now();
    const e = this.m.get(key) ?? { fails: [], deaths: 0, deadUntil: 0 };
    const was = this.isDead(name);
    e.downUntil = Math.max(e.downUntil ?? 0, t + this.opts.downMs);
    e.last = kind;
    this.m.delete(key);
    this.m.set(key, e);
    if (this.m.size > this.opts.cap) this.m.delete(this.m.keys().next().value as string);
    if (!was) this.version++;
    return !was;
  }

  /** the short-lived flag only (a retried play / first segment failed): a press answers "unavailable right now" at once */
  isDown(name: string): boolean {
    const e = this.m.get(channelKey(name));
    return !!e && (e.downUntil ?? 0) > this.now();
  }

  /** a first segment arrived: healthy again */
  ok(name: string): void {
    const key = channelKey(name);
    const e = this.m.get(key);
    if (!e) return;
    const wasDead = e.deadUntil > this.now() || (e.downUntil ?? 0) > this.now();
    this.m.delete(key);
    if (wasDead) this.version++;
  }

  isDead(name: string): boolean {
    const e = this.m.get(channelKey(name));
    return !!e && (e.deadUntil > this.now() || (e.downUntil ?? 0) > this.now());
  }

  /** why the channel is dead (the last fault), or undefined */
  why(name: string): ChannelFault | undefined {
    const e = this.m.get(channelKey(name));
    return e && (e.deadUntil > this.now() || (e.downUntil ?? 0) > this.now()) ? e.last : undefined;
  }

  /** the dead channels now (keys), and when the flag lapses (ms epoch) */
  dead(): Map<string, number> {
    const t = this.now();
    const out = new Map<string, number>();
    for (const [k, e] of this.m) {
      const until = Math.max(e.deadUntil, e.downUntil ?? 0);
      if (until > t) out.set(k, until);
    }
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

/**
 * Leave out the free channels the channel check hid (no picture on two checks in a row; server/src/live/channelcheck.ts). An antenna
 * channel is never hidden by it, and a favourite stays, greyed as dead. Same array back when nothing is hidden.
 */
export function hideCheckedChannels(channels: LiveChannel[], hidden: { isHidden(name: string): boolean; count(): number } | undefined): LiveChannel[] {
  if (!hidden?.count()) return channels;
  let any = false;
  const out: LiveChannel[] = [];
  for (const c of channels) {
    if (c.source === 'antenna' || !hidden.isHidden(c.name)) { out.push(c); continue; }
    any = true;
    if (c.favorite) out.push(c.dead ? c : { ...c, dead: true });
  }
  return any ? out : channels;
}

/**
 * Channels this device cannot play leave the list (a favourite stays, greyed, where the person put it): today the HEVC-only ones on a device
 * whose player shows no picture for HEVC in MPEG-TS (every browser; the TV app plays them). Antenna channels are never touched.
 */
export function hideUnplayable(channels: LiveChannel[], p: { hevcOnly(name: string): boolean } | undefined, playsHevc: boolean): LiveChannel[] {
  if (!p || playsHevc) return channels;
  let any = false;
  const out: LiveChannel[] = [];
  for (const c of channels) {
    if (c.source === 'antenna' || !p.hevcOnly(c.name)) { out.push(c); continue; }
    any = true;
    if (c.favorite) out.push(c.dead ? c : { ...c, dead: true });
  }
  return any ? out : channels;
}

/**
 * Playing channels with a guide first, then playing channels with no guide (nothing to show but "Live"), then dead ones. A favourite
 * stays where it is (the person put it there); the original order is kept inside each band.
 */
export function orderByHealth<T extends { dead?: boolean; favorite?: boolean; programs?: { length: number } }>(channels: T[]): T[] {
  const band = (c: T) => (c.favorite ? 0 : c.dead ? 2 : c.programs && c.programs.length === 0 ? 1 : 0);
  if (!channels.some((c) => band(c) > 0)) return channels;
  return [0, 1, 2].flatMap((b) => channels.filter((c) => band(c) === b));
}

/** marks the channels that play only through a VPN (re-streams of paid channels) with whether one is up now */
export function markVpnChannels(channels: LiveChannel[], vpn: { only(name: string): boolean; up(): boolean } | undefined): LiveChannel[] {
  if (!vpn) return channels;
  const state = vpn.up() ? 'on' : 'off';
  let any = false;
  const out = channels.map((c) => {
    if (c.source === 'antenna' || !vpn.only(c.name)) return c;
    any = true;
    return c.vpn === state ? c : { ...c, vpn: state as 'on' | 'off' };
  });
  return any ? out : channels;
}
