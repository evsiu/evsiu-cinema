// Live TV in the native player: the web side of the hand-off (web/src/native/bridge.ts + liveGate.ts).
// Rule under test: the native player takes a live channel only when the installed app advertises `live:1`; a channel that needs
// your ads or the venue overlay (DOM overlays) stays in the web player; old app + new web and new app + old web both keep working.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CinemaSource, PlaybackSession, Settings } from '../../shared/types';
import { liveAdsActive, liveNativeBlock, liveVenueActive } from '../../web/src/native/liveGate';

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.location = { href: 'http://nas:8095/play/ch1?channel=1' };

const bridge = { ...(await import('../../web/src/native/bridge')), ...(await import('../../web/src/native/handoff')) };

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

  it('your ads keep the channel in the web player only for the cover of the channels own breaks (no pre-roll, no clock)', () => {
    expect(liveAdsActive({})).toBe(false);
    expect(liveAdsActive({ ads: false, adsOverLive: true })).toBe(false);
    expect(liveAdsActive({ ads: true })).toBe(false);
    expect(liveAdsActive({ ads: true, adsOverLive: true })).toBe(true);
    expect(liveNativeBlock(live(), { ads: true, adsOverLive: true }, true, NOW)).toBe('ads');
  });

  it('an app that advertises ads:1 takes the ad channels; the flag changes nothing else', () => {
    const ads = { ads: true, adsOverLive: true };
    expect(liveNativeBlock(live(), ads, true, NOW, false)).toBe('ads');
    expect(liveNativeBlock(live(), ads, true, NOW, true)).toBeNull();
    expect(liveNativeBlock(live(), ads, false, NOW, true)).toBe('no-support');
    expect(liveNativeBlock(live({ preview: true }), ads, true, NOW, true)).toBe('preview');
    const game = { league: 'nba', id: 'g1', until: '2026-11-03T22:00:00Z' };
    expect(liveNativeBlock(live({ live: { ...live().live!, game } }), ads, true, NOW, true)).toBe('venue');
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

  it('ads:1 app: the channel goes native with the ads and a relay-tagged URL (no pre-roll / clock fields: a live channel only has its own breaks covered)', () => {
    install('live:1,ads:1');
    settings = { ads: true, adsOverLive: true, adsPre: 1, adsEvery: -1 };
    const folder = [{ id: 'a1', name: 'Spot', url: '/api/ads/file/a1' }];
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: folder }))).toBe(true);
    expect(sent!.ads).toEqual({ list: [{ id: 'a1', name: 'Spot', url: 'http://nas:8095/api/ads/file/a1' }], overLive: true });
    expect(sent!.url).toBe('http://nas:8095/api/live/hls/tok/ch1.m3u8?ads=1');    // each ad's length goes along, so the native player can pick ads that fit the time left in a break
    bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: [{ ...folder[0]!, durSec: 15 }] }));
    expect(sent!.ads).toEqual({ list: [{ id: 'a1', name: 'Spot', url: 'http://nas:8095/api/ads/file/a1', durSec: 15 }], overLive: true });
  });

  it('ads:1 app: with only the film/episode ad settings on, a live channel gets no ads and no ads= tag request', () => {
    install('live:1,ads:1');
    const folder = [{ id: 'a1', name: 'Spot', url: '/api/ads/file/a1' }];
    settings = { ads: true, adsEvery: 30, adsPre: 1 };
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: folder }))).toBe(true);
    expect(sent!.ads).toBeUndefined();
    expect(sent!.url).toBe('http://nas:8095/api/live/hls/tok/ch1.m3u8');
  });

  it('ads:1 app, no ads in the folder (or ads off): plays natively with none, like the web player would', () => {
    install('live:1,ads:1');
    settings = { ads: true, adsOverLive: true };
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: [] }))).toBe(true);
    expect(sent!.ads).toBeUndefined();
    expect(String(sent!.url)).not.toContain('ads=1');
    settings = { adsOverLive: true }; // master switch off
    bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: [{ id: 'a1', name: 'Spot', url: '/x' }] }));
    expect(sent!.ads).toBeUndefined();
  });

  it('old app without ads:1: ad channels still stay in the web player, whatever the folder holds', () => {
    install('live:1');
    settings = { ads: true, adsOverLive: true };
    expect(bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: [{ id: 'a1', name: 'Spot', url: '/x' }] }))).toBe(false);
    expect(sent).toBeNull();
  });

  it('sports channels tell the app (a linked game or a sports programme) so it draws the ad parts', () => {
    install('live:1,ads:1');
    settings = { ads: true, adsOverLive: true };
    const folder = [{ id: 'a1', name: 'Spot', url: '/api/ads/file/a1' }];
    bridge.handOffToNative(live(), source, vi.fn() as never, opts({ ads: folder }));
    expect((sent!.live as Record<string, unknown>).sports).toBe(false);
    const sportsNow = { id: 'p1', title: 'Game', start: '2026-11-03T20:00:00Z', end: '2026-11-03T21:00:00Z', isSports: true } as never;
    bridge.handOffToNative(live({ live: { ...live().live!, now: sportsNow } }), source, vi.fn() as never, opts({ ads: folder }));
    expect((sent!.live as Record<string, unknown>).sports).toBe(true);
  });

  it('adsvod:1 app: a film or episode goes native with the ad list, pre and everyMin from the existing settings', () => {
    install('live:1,ads:1,adsvod:1');
    const folder = [{ id: 'a1', name: 'Spot', url: '/api/ads/file/a1' }];
    const film = { ...live(), ephemeral: false, live: undefined, url: '/api/stream/x', protocol: 'direct', startSec: 0, durationSec: 3000 } as PlaybackSession;
    settings = { ads: true, adsPre: 1, adsEvery: -1 };
    expect(bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: folder }))).toBe(true);
    expect(sent!.ads).toEqual({ list: [{ id: 'a1', name: 'Spot', url: 'http://nas:8095/api/ads/file/a1' }], overLive: false, pre: 1, everyMin: -1 }); // (no perBreak set: left out, the app reads 1)
    expect(sent!.url).toBe('http://nas:8095/api/stream/x');
    settings = { ads: true, adsPre: 0, adsEvery: 20 };
    bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: folder }));
    expect(sent!.ads).toMatchObject({ pre: 0, everyMin: 20 });
    // Ads per break goes as stored (the app clamps it to 1-3: core AdsSpec.parse)
    for (const [n, want] of [[2, 2], [3, 3]] as const) {
      settings = { ads: true, adsPre: 1, adsEvery: 20, adsPerBreak: n };
      bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: folder }));
      expect(sent!.ads).toMatchObject({ perBreak: want });
    }
    // ads off, or both film settings off, or an empty folder: nothing is sent
    for (const st of [{ ads: false, adsPre: 1, adsEvery: 20 }, { ads: true, adsPre: 0, adsEvery: 0 }] as Partial<Settings>[]) {
      settings = st;
      bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: folder }));
      expect(sent!.ads).toBeUndefined();
    }
    settings = { ads: true, adsPre: 1 };
    bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: [] }));
    expect(sent!.ads).toBeUndefined();
  });

  it('an app without adsvod:1 gets no film ads (it would not play them); the web player does as before', () => {
    install('live:1,ads:1');
    const film = { ...live(), ephemeral: false, live: undefined, url: '/api/stream/x', protocol: 'direct' } as PlaybackSession;
    settings = { ads: true, adsPre: 1, adsEvery: 20 };
    expect(bridge.hasNativeVodAds()).toBe(false);
    bridge.handOffToNative(film, source, vi.fn() as never, opts({ ads: [{ id: 'a1', name: 'Spot', url: '/x' }] }));
    expect(sent!.ads).toBeUndefined();
    expect(bridge.vodAdsActive({ ads: true, adsPre: 1 })).toBe(true);
    expect(bridge.vodAdsActive({ ads: true })).toBe(false);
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
    (globalThis as unknown as Record<string, unknown>).history = { state: { idx: 2 } };
    install('live:1');
    const nav = vi.fn();
    bridge.handOffToNative(live(), source, nav as never, opts());
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith(-1);
  });
});
