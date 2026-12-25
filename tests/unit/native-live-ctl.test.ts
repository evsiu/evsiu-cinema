// Live controls for the native player (web side): guide snapshots, Record, Start over hand-off, logo URL, and that all of it is
// inert for an app that does not advertise "livectl:1".
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CinemaSource, LiveChannel, PlaybackSession } from '../../shared/types';
import { guideSnapshot, logoUrl, nativeProgram, recordToggle } from '../../web/src/native/liveCtl';

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.location = { href: 'http://nas:8095/play/ch1?channel=1' };
const bridge = { ...(await import('../../web/src/native/bridge')), ...(await import('../../web/src/native/handoff')) };

const T = (hhmm: string) => `2026-11-03T${hhmm}:00Z`;
const NOW = Date.parse(T('20:15'));
const channel = (over: Partial<LiveChannel> = {}): LiveChannel =>
  ({
    id: 'ch1', number: '7.1', name: 'News 7', logoSeed: 'n', programs: [
      { id: 'p0', title: 'Earlier', start: T('19:00'), end: T('20:00') },
      { id: 'p1', title: 'Evening News', start: T('20:00'), end: T('21:00'), timerId: 't1' },
      { id: 'p2', title: 'Film', start: T('21:00'), end: T('23:00') },
    ], ...over,
  }) as LiveChannel;

describe('guideSnapshot', () => {
  it('picks now and next by the wall clock', () => {
    const s = guideSnapshot([channel()], 'ch1', NOW)!;
    expect(s.now).toMatchObject({ id: 'p1', title: 'Evening News', timerId: 't1' });
    expect(s.next).toMatchObject({ id: 'p2' });
  });
  it('rolls over at the boundary and finds merged ids', () => {
    const s = guideSnapshot([channel({ altIds: ['alt'] })], 'alt', Date.parse(T('21:00')))!;
    expect(s.now?.id).toBe('p2');
    expect(s.next).toBeUndefined();
  });
  it('null for an unknown channel or an empty guide', () => {
    expect(guideSnapshot([channel()], 'zz', NOW)).toBeNull();
    expect(guideSnapshot([channel({ programs: [] })], 'ch1', NOW)).toBeNull();
  });
  it('ignores programmes with bad times', () => {
    expect(nativeProgram({ id: 'x', title: 'x', start: 'nope', end: 'nope' })).toBeUndefined();
  });
});

describe('recordToggle', () => {
  const src = (over = {}) => ({ record: vi.fn(async () => ({ id: 'tNew' })), cancelRecording: vi.fn(async () => {}), getRecordings: vi.fn(async () => ({ recordings: [], series: [], scheduled: [{ id: 'tFound', programId: 'p1' }] })), ...over }) as never;
  it('records and returns the timer', async () => {
    expect(await recordToggle(src(), { programId: 'p1', title: 'News', on: true })).toEqual({ ok: true, recording: true, timerId: 'tNew', message: 'Recording News' });
  });
  it('stops by the known timer, else looks it up', async () => {
    const s = src();
    expect((await recordToggle(s, { programId: 'p1', title: 'News', on: false, timerId: 't1' })).message).toBe('Stopped recording News');
    expect((s as { cancelRecording: ReturnType<typeof vi.fn> }).cancelRecording).toHaveBeenCalledWith('t1');
    await recordToggle(s, { programId: 'p1', title: 'News', on: false, timerId: null });
    expect((s as { cancelRecording: ReturnType<typeof vi.fn> }).cancelRecording).toHaveBeenLastCalledWith('tFound');
  });
  it('reports a failure without throwing', async () => {
    const r = await recordToggle(src({ record: vi.fn(async () => { throw new Error('No tuner free'); }) }), { programId: 'p1', title: 'News', on: true });
    expect(r).toMatchObject({ ok: false, recording: false, message: 'No tuner free' });
  });
});

describe('logoUrl', () => {
  const abs = (u: string) => new URL(u, 'http://nas:8095/').href;
  it('uses the image proxy at a small width; procedural logos give none', () => {
    expect(logoUrl({ kind: 'url', url: '/api/img?src=abc' }, abs)).toBe('http://nas:8095/api/img?src=abc&w=240');
    expect(logoUrl({ kind: 'proc', seed: 'a', label: 'A', variant: 'logo' }, abs)).toBeUndefined();
    expect(logoUrl(undefined, abs)).toBeUndefined();
  });
});

describe('bridge: live controls', () => {
  const live = (): PlaybackSession =>
    ({
      itemId: 'ch1', titleId: 'ch1', playSessionId: 'ps-live', mediaSourceId: 'ls', url: '/api/live/hls/tok/ch1.m3u8', protocol: 'hls', startSec: 0, durationSec: 0,
      title: 'News 7', segments: [], chapters: [], audioTracks: [], subtitleTracks: [], quality: 'Live', ephemeral: true,
      live: { channelId: 'ch1', number: '7.1', name: 'News 7', logo: { kind: 'url', url: '/api/img?src=l' }, startOverId: 'rec1', now: { id: 'p1', title: 'Evening News', start: T('20:00'), end: T('21:00') } },
    }) as PlaybackSession;
  let sent: { live?: Record<string, unknown> };
  let answers: Record<string, unknown>[];
  const install = (features: string | undefined, withUpdate = true) => {
    g.evsiuNative = {
      capabilities: () => '{}', version: () => '1', play: (j: string) => ((sent = JSON.parse(j)), true),
      ...(features !== undefined ? { features: () => features } : {}),
      ...(withUpdate ? { liveUpdate: (j: string) => answers.push(JSON.parse(j)) } : {}),
    };
  };
  const source = (over = {}) => ({ getSettings: () => ({}), reportPlayback: vi.fn(async () => {}), getLiveGuide: vi.fn(async () => [channel()]), record: vi.fn(async () => ({ id: 'tNew' })), ...over }) as unknown as CinemaSource;
  const opts = { askResume: false, flow: false, settings: { autoplayNext: true, stillWatchingAfter: 3 } as never };
  const emit = (e: Record<string, unknown>) => (g.__evsiuNativeEvent as (j: string) => void)(JSON.stringify({ playSessionId: 'ps-live', positionSec: 0, ...e }));
  beforeEach(() => {
    delete g.evsiuNative;
    delete g.__evsiuNativeEvent;
    answers = [];
  });

  it('adds ctl, logo and start-over only for an app that advertises livectl:1', () => {
    install('live:1,touch:1', false);
    bridge.handOffToNative(live(), source(), vi.fn() as never, opts);
    expect(sent.live).not.toHaveProperty('ctl');
    expect(sent.live).not.toHaveProperty('logoUrl');
    install('live:1,livectl:1');
    bridge.handOffToNative(live(), source(), vi.fn() as never, opts);
    expect(sent.live).toMatchObject({ ctl: true, logoUrl: 'http://nas:8095/api/img?src=l&w=240', startOverId: 'rec1' });
    expect((sent.live as { now: object }).now).toMatchObject({ id: 'p1', title: 'Evening News' });
  });

  it('answers a guide request with the channel snapshot', async () => {
    install('live:1,livectl:1');
    const t = Date.now();
    const iso = (d: number) => new Date(t + d).toISOString();
    const around = channel({ programs: [{ id: 'p1', title: 'Evening News', start: iso(-600_000), end: iso(600_000) }, { id: 'p2', title: 'Film', start: iso(600_000), end: iso(3_600_000) }] });
    const src = source({ getLiveGuide: vi.fn(async () => [around]) });
    bridge.handOffToNative(live(), src, vi.fn() as never, opts);
    emit({ type: 'guide', channelId: 'ch1' });
    await vi.waitFor(() => expect(answers.length).toBe(1));
    expect(answers[0]).toMatchObject({ type: 'guide', channelId: 'ch1' });
    expect((answers[0].now as { id: string }).id).toBe('p1');
  });

  it('records and answers with the result', async () => {
    install('live:1,livectl:1');
    bridge.handOffToNative(live(), source(), vi.fn() as never, opts);
    emit({ type: 'record', programId: 'p1', title: 'Evening News', on: true });
    await vi.waitFor(() => expect(answers.length).toBe(1));
    expect(answers[0]).toMatchObject({ type: 'record', programId: 'p1', ok: true, recording: true, timerId: 'tNew' });
  });

  it('sends the channel\'s favourite state, stars / unstars it from the native round star and answers (14 Dec 2026)', async () => {
    install('live:1,livectl:1');
    const s0 = live();
    bridge.handOffToNative({ ...s0, live: { ...s0.live!, favorite: true } }, source(), vi.fn() as never, opts);
    expect(sent.live).toMatchObject({ favorite: true });
    const setChannelFavorite = vi.fn(async () => {});
    const onLiveChange = vi.fn();
    bridge.handOffToNative(live(), source({ setChannelFavorite }), vi.fn() as never, { ...opts, onLiveChange });
    expect(sent.live).toMatchObject({ favorite: false });
    emit({ type: 'favorite', channelId: 'ch1', on: true });
    await vi.waitFor(() => expect(answers.length).toBe(1));
    expect(setChannelFavorite).toHaveBeenCalledWith('ch1', true);
    expect(answers[0]).toEqual({ type: 'favorite', channelId: 'ch1', ok: true, favorite: true, message: 'News 7 added to favorites' });
    expect(onLiveChange).toHaveBeenCalledTimes(1);
    // the server says no: the star goes back and the bar says so; the pages are not refreshed
    setChannelFavorite.mockRejectedValueOnce(new Error('503'));
    emit({ type: 'favorite', channelId: 'ch1', on: false });
    await vi.waitFor(() => expect(answers.length).toBe(2));
    expect(answers[1]).toEqual({ type: 'favorite', channelId: 'ch1', ok: false, favorite: true, message: 'Couldn’t change favorites' });
    expect(onLiveChange).toHaveBeenCalledTimes(1);
  });

  it('start over navigates to the recording like the web button and waits for the hand-back', () => {
    install('live:1,livectl:1');
    const nav = vi.fn();
    bridge.handOffToNative(live(), source(), nav as never, opts);
    emit({ type: 'startover', startOverId: 'rec1' });
    expect(nav).toHaveBeenCalledWith('/play/rec1?restart=1', { replace: true });
    expect(g.__evsiuNativeEvent).toBeUndefined();
  });

  it('an older web build ignores the new event types (the app only sends them with ctl)', () => {
    install('live:1');
    bridge.handOffToNative(live(), source(), vi.fn() as never, opts);
    expect(() => emit({ type: 'weird' })).not.toThrow();
  });
});
