// Live TV in the native player: the web side of the hand-off (web/src/native/bridge.ts + liveGate.ts).
// Rule under test: the native player takes a live channel only when the installed app advertises `live:1`; a channel that needs
// your ads or the venue overlay (DOM overlays) stays in the web player; old app + new web and new app + old web both keep working.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CinemaSource, PlaybackSession, Settings } from '../../shared/types';
import { liveAdsActive, liveNativeBlock, liveVenueActive } from '../../web/src/native/liveGate';

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.location = { href: 'http://nas:8095/play/ch1?channel=1' };

const bridge = await import('../../web/src/native/bridge');

const NOW = Date.parse('2026-11-03T20:15:00Z');
const live = (over: Partial<PlaybackSession> = {}): PlaybackSession =>
  ({
    itemId: 'ch1', titleId: 'ch1', playSessionId: 'ps-live', mediaSourceId: 'ls', url: '/api/live/hls/tok/ch1.m3u8', protocol: 'hls', startSec: 0, durationSec: 0,
    title: 'News 7', segments: [], chapters: [], audioTracks: [], subtitleTracks: [], quality: 'Live', ephemeral: true, liveSafeStart: true,
    live: {
      channelId: 'ch1', number: '7.1', name: 'News 7',
      now: { id: 'p1', title: 'Evening News', start: '2026-11-03T20:00:00Z', end: '2026-11-03T21:00:00Z' },
      next: { id: 'p2', title: 'Film', start: '2026-11-03T21:00:00Z', end: '2026-11-03T23:00:00Z' },
    },
    ...over,
  }) as PlaybackSession;

describe('liveGate', () => {
  const none: Partial<Settings> = {};
  it('no flag, no native live', () => expect(liveNativeBlock(live(), none, false, NOW)).toBe('no-support'));
  it('a plain channel goes native', () => expect(liveNativeBlock(live(), none, true, NOW)).toBeNull());
  it('a tile preview never does', () => expect(liveNativeBlock(live({ preview: true }), none, true, NOW)).toBe('preview'));

  it('your ads keep the channel in the web player (pre-roll, cue cover, every N minutes, automatic)', () => {
    expect(liveAdsActive({})).toBe(false);
    expect(liveAdsActive({ ads: false, adsOverLive: true })).toBe(false);
    expect(liveAdsActive({ ads: true })).toBe(false);
    expect(liveAdsActive({ ads: true, adsPre: 1 })).toBe(true);
    expect(liveAdsActive({ ads: true, adsOverLive: true })).toBe(true);
    expect(liveAdsActive({ ads: true, adsEvery: 15 })).toBe(true);
    expect(liveAdsActive({ ads: true, adsEvery: -1 })).toBe(true);
    expect(liveNativeBlock(live(), { ads: true, adsOverLive: true }, true, NOW)).toBe('ads');
  });

  it('the venue overlay keeps the channel in the web player only while it would be drawn', () => {
    const game = { league: 'nba', id: 'g1', until: '2026-11-03T22:00:00Z' };
    const s = live({ live: { ...live().live!, game } });
    expect(liveVenueActive(s, {}, NOW)).toBe(true);
    expect(liveNativeBlock(s, {}, true, NOW)).toBe('venue');
    expect(liveNativeBlock(s, { spoilerFree: true }, true, NOW)).toBeNull();
    expect(liveNativeBlock(s, { sportsView: { liveOverlay: 'off', corner: 'tr', size: 'm', hidden: [], odds: true } }, true, NOW)).toBeNull();
    expect(liveNativeBlock(s, {}, true, Date.parse('2026-11-03T23:30:00Z'))).toBeNull(); // the link expired with the programme
  });
});

describe('live hand-off', () => {
  let settings: Partial<Settings>;
  const source = { getSettings: () => settings, reportPlayback: vi.fn(async () => {}) } as unknown as CinemaSource;
  let sent: Record<string, unknown> | null;
  let closePlayer: ReturnType<typeof vi.fn>;
  const install = (features: string | undefined, accept = true) => {
    closePlayer = vi.fn();
    g.evsiuNative = {
      capabilities: () => '{}', version: () => '1', closePlayer,
      ...(features !== undefined ? { features: () => features } : {}),
      play: (j: string) => ((sent = JSON.parse(j)), accept),
    };
  };
  const opts = (over = {}) => ({ askResume: false, flow: false, settings: { autoplayNext: true, stillWatchingAfter: 3 } as never, ...over });
  const emit = (e: Record<string, unknown>) => (g.__evsiuNativeEvent as (j: string) => void)(JSON.stringify({ playSessionId: 'ps-live', positionSec: 5, ...e }));

  beforeEach(() => {
    delete g.evsiuNative;
    delete g.__evsiuNativeEvent;
    settings = {};
    sent = null;
  });

  it('feature flags: older apps advertise none', () => {
    install(undefined);
    expect(bridge.nativeFeatures().size).toBe(0);
    expect(bridge.hasNativeLive()).toBe(false);
    install('touch:1, live:1');
    expect(bridge.hasNativeLive()).toBe(true);
  });

  it('new web + old app: live stays in the web player', () => {
    install(undefined);
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts())).toBe(false);
    expect(sent).toBeNull();
  });

  it('new app: sends the channel, programmes as epoch ms and the lineup; no resume prompt', () => {
    install('live:1');
    const lineup = [{ id: 'ch0', number: 6, name: 'Zero' }, { id: 'ch1', number: '7.1', name: 'News 7' }] as never;
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts({ lineup }))).toBe(true);
    const l = sent!.live as Record<string, unknown>;
    expect(l).toMatchObject({ channelId: 'ch1', number: '7.1', name: 'News 7', safeStart: true });
    expect(l.now).toEqual({ id: 'p1', title: 'Evening News', startMs: Date.parse('2026-11-03T20:00:00Z'), endMs: Date.parse('2026-11-03T21:00:00Z') });
    expect(l.channels).toEqual([{ id: 'ch0', number: 6, name: 'Zero' }, { id: 'ch1', number: '7.1', name: 'News 7' }]);
    expect(sent!.resumePrompt).toBe(false);
    expect(sent!.url).toBe('http://nas:8095/api/live/hls/tok/ch1.m3u8');
  });

  it('ads or the venue overlay: the web player keeps the channel', () => {
    install('live:1');
    settings = { ads: true, adsOverLive: true };
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts())).toBe(false);
    expect(sent).toBeNull();
  });

  it('trailers and extras still play in the web player', () => {
    install('live:1');
    expect(bridge.handOffToNative({ ...live(), live: undefined }, source, vi.fn() as never, opts())).toBe(false);
  });

  it('reports like the web player does and a stop frees the screen', () => {
    install('live:1');
    bridge.handOffToNative(live(), source, vi.fn() as never, opts());
    emit({ type: 'start' });
    emit({ type: 'progress', positionSec: 12 });
    emit({ type: 'pause', positionSec: 13 });
    emit({ type: 'stop', positionSec: 14 });
    const calls = (source.reportPlayback as ReturnType<typeof vi.fn>).mock.calls.slice(-4).map((c) => c[2]);
    expect(calls).toEqual(['start', 'progress', 'pause', 'stop']);
  });

  it('a native zap navigates to the channel route and the next hand-off answers the waiting player', () => {
    install('live:1');
    const nav = vi.fn();
    bridge.handOffToNative(live(), source, nav as never, opts());
    emit({ type: 'stop' });
    emit({ type: 'zap', channelId: 'ch 2' });
    expect(nav).toHaveBeenCalledWith('/play/ch%202?channel=1', { replace: true });
    expect(g.__evsiuNativeEvent).toBeUndefined(); // the old session's late events are ignored
    // the new channel needs ads: the web player takes it, so the waiting native player is closed
    settings = { ads: true, adsOverLive: true };
    expect(bridge.handOffToNative(live({ playSessionId: 'ps2' }), source, nav as never, opts())).toBe(false);
    expect(closePlayer).toHaveBeenCalledTimes(1);
    // an accepted hand-off after a zap does not close anything
    settings = {};
    bridge.handOffToNative(live({ playSessionId: 'ps3' }), source, nav as never, opts());
    expect(closePlayer).toHaveBeenCalledTimes(1);
  });

  it('Back out of a live channel returns to the page', () => {
    install('live:1');
    const nav = vi.fn();
    bridge.handOffToNative(live(), source, nav as never, opts());
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith(-1);
  });
});
