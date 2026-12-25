// web/src/native/bridge.ts: inert without the Android shell; with it, the spec the native player gets and what comes back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CinemaSource, PlaybackSession } from '../../shared/types';

const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.location = { href: 'http://nas:8095/play/x' };

const bridge = { ...(await import('../../web/src/native/bridge')), ...(await import('../../web/src/native/handoff')) };

const session = (over: Partial<PlaybackSession> = {}): PlaybackSession =>
  ({
    itemId: 'i', titleId: 'tmdb-1', playSessionId: 'ps1', mediaSourceId: 'm', url: '/api/stream/t/Videos/i/stream', protocol: 'direct', startSec: 120, durationSec: 3000,
    title: 'T', segments: [], chapters: [{ name: 'One', startSec: 0 }], audioTracks: [], subtitleTracks: [], quality: '4K',
    trickplay: { urlTemplate: '/api/stream/t/Videos/i/Trickplay/320/{index}.jpg', width: 320, height: 180, tileCols: 10, tileRows: 10, intervalSec: 10, count: 200 },
    next: { titleId: 'show', episodeId: 'e2', label: 'E2', still: {} as never }, prev: { titleId: 'show', episodeId: 'e0', label: 'E0', still: {} as never },
    ...over,
  }) as PlaybackSession;

const source = { getSettings: () => ({}), reportPlayback: vi.fn(async () => {}) } as unknown as CinemaSource;
const opts = (over = {}) => ({ askResume: true, flow: false, settings: { autoplayNext: true, stillWatchingAfter: 3, subtitleSize: 'large', subtitleStyle: 'box' } as never, ...over });
let sent: Record<string, unknown>;
const install = (accept = true) => {
  g.evsiuNative = { capabilities: () => '{}', version: () => '1', play: (j: string) => ((sent = JSON.parse(j)), accept) };
};
const emit = (e: Record<string, unknown>) => (g.__evsiuNativeEvent as (j: string) => void)(JSON.stringify({ playSessionId: 'ps1', positionSec: 10, ...e }));

describe('native bridge', () => {
  beforeEach(() => {
    delete g.evsiuNative;
    delete g.__evsiuNativeEvent;
  });

  it('is inert without the shell', () => {
    const nav = vi.fn();
    expect(bridge.hasNativePlayer()).toBe(false);
    expect(bridge.handOffToNative(session(), source, nav as never, opts())).toBe(false);
    expect(nav).not.toHaveBeenCalled();
  });

  it('hands over trickplay, chapters, prev and prefs with absolute URLs', () => {
    install();
    expect(bridge.handOffToNative(session(), source, vi.fn() as never, opts())).toBe(true);
    const tp = sent.trickplay as { urlTemplate: string };
    expect(tp.urlTemplate).toBe('http://nas:8095/api/stream/t/Videos/i/Trickplay/320/{index}.jpg');
    expect(sent.chapters).toEqual([{ name: 'One', startSec: 0 }]);
    expect(sent.prev).toMatchObject({ episodeId: 'e0' });
    expect(sent.prefs).toMatchObject({ autoplayNext: true, stillWatching: false, subtitleSize: 'large', subtitleStyle: 'box', flow: false });
    expect(sent.resumePrompt).toBe(true);
  });

  it('asks Resume only when the web player would', () => {
    install();
    bridge.handOffToNative(session(), source, vi.fn() as never, opts({ askResume: false }));
    expect(sent.resumePrompt).toBe(false);
    bridge.handOffToNative(session({ startSec: 2 }), source, vi.fn() as never, opts());
    expect(sent.resumePrompt).toBe(false);
    bridge.handOffToNative(session(), source, vi.fn() as never); // no opts: the old behaviour
    expect(sent.resumePrompt).toBe(true);
    expect(sent.prefs).toBeUndefined();
  });

  it('reports progress and goes to the next episode with flow=1 after an autoplayed end', () => {
    install();
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    emit({ type: 'start' });
    emit({ type: 'progress', positionSec: 20 });
    expect(source.reportPlayback).toHaveBeenCalledWith(expect.anything(), 20, 'progress');
    emit({ type: 'ended', next: { titleId: 'show', episodeId: 'e2' }, auto: true });
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith('/play/show?episode=e2&flow=1', { replace: true });
  });

  it('counts autoplayed episodes toward Still watching and a Yes starts the count again', () => {
    install();
    const play = () => {
      const nav = vi.fn();
      bridge.handOffToNative(session(), source, nav as never, opts());
      return nav;
    };
    const finish = (extra = {}) => (emit({ type: 'closed', next: { titleId: 'show', episodeId: 'e2' }, auto: true, ...extra }), undefined);
    // streak is module state: earlier tests left it at 1 (one autoplayed advance); stillWatchingAfter = 3
    play();
    expect((sent.prefs as { stillWatching: boolean }).stillWatching).toBe(false); // 1 + 1 < 3
    finish();
    play();
    expect((sent.prefs as { stillWatching: boolean }).stillWatching).toBe(true); // 2 + 1 >= 3
    finish({ reset: true });
    play();
    expect((sent.prefs as { stillWatching: boolean }).stillWatching).toBe(false);
    emit({ type: 'closed' }); // left: back
  });

  it('a manual Previous goes to the earlier episode with restart=1', () => {
    install();
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    emit({ type: 'closed', prev: { titleId: 'show', episodeId: 'e0' } });
    expect(nav).toHaveBeenCalledWith('/play/show?episode=e0&restart=1', { replace: true });
  });

  it('leaving without a next goes back', () => {
    install();
    g.history = { state: { idx: 3 } };
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith(-1);
  });

  it('a play opened directly (nothing of the app behind it) leaves for Home, never past the app into a stuck page', () => {
    install();
    g.history = { state: { idx: 0 } };
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith('/', { replace: true });
    g.history = { state: { idx: 3 } };
  });

  it('Back while the native player is still opening: the play ends, the player is closed, and its late start changes nothing', () => {
    install();
    const closePlayer = vi.fn();
    (g.evsiuNative as Record<string, unknown>).closePlayer = closePlayer;
    const nav = vi.fn();
    const src = { getSettings: () => ({}), reportPlayback: vi.fn(async () => {}) } as unknown as CinemaSource;
    bridge.handOffToNative(session({ playSessionId: 'ps-drop' }), src, nav as never, opts());
    bridge.dropNativePlay();
    bridge.dropNativePlay();
    expect(closePlayer).toHaveBeenCalledTimes(1);
    expect(src.reportPlayback).toHaveBeenCalledTimes(1);
    expect(src.reportPlayback).toHaveBeenCalledWith(expect.anything(), 120, 'stop');
    emit({ playSessionId: 'ps-drop', type: 'start' }); // an app that could not call the player back: it is closed the moment it is there
    expect(closePlayer).toHaveBeenCalledTimes(2);
    emit({ playSessionId: 'ps-drop', type: 'stop' });
    emit({ playSessionId: 'ps-drop', type: 'closed' });
    expect(src.reportPlayback).toHaveBeenCalledTimes(1);
    expect(nav).not.toHaveBeenCalled();
    bridge.dropNativePlay(); // nothing waits any more
    expect(closePlayer).toHaveBeenCalledTimes(2);
  });

  it('"is the player gone?" asked the moment a play was handed over is too early to mean anything', () => {
    install();
    g.history = { state: { idx: 3 } };
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    expect((g.__evsiuNativeGone as (w: string) => boolean)('resume')).toBe(false);
    expect(nav).not.toHaveBeenCalled();
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledTimes(1);
  });

  it('a visit another app opened goes back to that app once nothing is behind the page', () => {
    install();
    const exitApp = vi.fn();
    (g.evsiuNative as Record<string, unknown>).exitApp = exitApp;
    g.history = { state: { idx: 2 } };
    expect(bridge.leaveLinkedVisit(true)).toBe(false);
    g.history = { state: { idx: 0 } };
    expect(bridge.leaveLinkedVisit(false)).toBe(false);
    expect(exitApp).not.toHaveBeenCalled();
    expect(bridge.leaveLinkedVisit(true)).toBe(true);
    expect(exitApp).toHaveBeenCalledTimes(1);
    delete g.evsiuNative;
    expect(bridge.leaveLinkedVisit(true)).toBe(false); // a browser: nothing to go back to
    g.history = { state: { idx: 3 } };
  });

  it('the app says the player is gone: the page leaves its loading screen once, and never when nothing waits', () => {
    install();
    const gone = () => (g.__evsiuNativeGone as (w: string) => boolean)('resume');
    const nav = vi.fn();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    bridge.handOffToNative(session(), source, nav as never, opts());
    clock.mockReturnValue(Date.now() + 2_000);
    expect(gone()).toBe(true);
    clock.mockRestore();
    expect(nav).toHaveBeenCalledTimes(1);
    expect(gone()).toBe(false);
    expect(nav).toHaveBeenCalledTimes(1);
  });

  it('a refused play is handed to the web player; an audio pick in the player is remembered', () => {
    install();
    const onFault = vi.fn();
    const onAudio = vi.fn();
    bridge.handOffToNative(session({ frameRate: 23.976 }), source, vi.fn() as never, opts({ onFault, onAudio }));
    expect(sent.frameRate).toBe(23.976);
    emit({ type: 'audio', audioIndex: 2 });
    expect(onAudio).toHaveBeenCalledWith(2);
    (g.__evsiuNativeGone as (w: string) => boolean)('refused');
    expect(onFault).toHaveBeenCalledTimes(1);
    bridge.handOffToNative(session(), source, vi.fn() as never, opts());
    emit({ type: 'progress' }); // it plays well again: the fault count starts over
  });

  it('hands a native failure to the web app instead of going back, and gives up on native after repeated faults', () => {
    install();
    const onFault = vi.fn();
    const run = (recover: string) => {
      const nav = vi.fn();
      bridge.handOffToNative(session(), source, nav as never, opts({ onFault }));
      emit({ type: 'error', message: 'gone', recover });
      emit({ type: 'closed' });
      expect(nav).not.toHaveBeenCalled();
    };
    run('resession');
    expect(onFault).toHaveBeenLastCalledWith({ pos: 10, reason: 'gone', recover: 'resession' });
    run('resession');
    expect(onFault).toHaveBeenLastCalledWith({ pos: 10, reason: 'gone', recover: 'resession' });
    run('resession'); // third fault with no healthy progress in between
    expect(onFault).toHaveBeenLastCalledWith({ pos: 10, reason: 'gone', recover: 'web' });
    run('web');
    expect(onFault).toHaveBeenLastCalledWith({ pos: 10, reason: 'gone', recover: 'web' });
  });

  it('an audio-language pick on a single-audio stream is a new session at the same place, never counted as a fault', () => {
    install();
    const onFault = vi.fn();
    for (let i = 0; i < 5; i++) {
      const nav = vi.fn();
      bridge.handOffToNative(session(), source, nav as never, opts({ onFault }));
      emit({ type: 'error', message: 'audio switch', code: 'AUDIO_SWITCH', recover: 'resession', audioIndex: 3 });
      emit({ type: 'closed' });
      expect(nav).not.toHaveBeenCalled();
      // five picks in a row (rapid switching) never fall back to the web player
      expect(onFault).toHaveBeenLastCalledWith({ pos: 10, reason: 'audio switch', recover: 'resession', audioIndex: 3 });
    }
  });

  it('an older app (error without recover) still just goes back', () => {
    install();
    g.history = { state: { idx: 3 } };
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts({ onFault: vi.fn() }));
    emit({ type: 'error', message: 'x' });
    emit({ type: 'closed' });
    expect(nav).toHaveBeenCalledWith(-1);
  });

  it('ignores events of another play session', () => {
    install();
    const nav = vi.fn();
    bridge.handOffToNative(session(), source, nav as never, opts());
    (g.__evsiuNativeEvent as (j: string) => void)(JSON.stringify({ type: 'closed', playSessionId: 'other', positionSec: 0 }));
    expect(nav).not.toHaveBeenCalled();
  });
});

describe('gecko build: waits for the app to push its answers', () => {
  it('nativeReady resolves at once without ready(), and on the ready event in the gecko bridge', async () => {
    delete g.evsiuNative;
    await bridge.nativeReady(5000); // no shell
    install();
    await bridge.nativeReady(5000); // web view: no ready()
    let isReady = false;
    (g.evsiuNative as Record<string, unknown>).ready = () => isReady;
    const listeners = new Map<string, () => void>();
    g.addEventListener = (n: string, f: () => void) => listeners.set(n, f);
    g.removeEventListener = (n: string) => listeners.delete(n);
    let done = false;
    const p = bridge.nativeReady(5000).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false);
    isReady = true;
    listeners.get('evsiu-native-ready')?.();
    await p;
    expect(done).toBe(true);
    expect(listeners.size).toBe(0);
    await bridge.nativeReady(5000); // already ready
    delete g.evsiuNative;
  });

  it('a copy’s state is asked twice there: the first answer is what the question before it found', async () => {
    install();
    const n = g.evsiuNative as Record<string, unknown>;
    let truth = 'failed';
    let copy = '{"state":"queued","progress":0,"bytes":0}';
    Object.assign(n, {
      features: () => 'dl:1,dlk:1',
      dlStart: () => '',
      dlState: () => {
        const old = copy;
        setTimeout(() => (copy = JSON.stringify({ state: truth, progress: 0, bytes: 0 })), 5);
        return old;
      },
    });
    const { nativeDownloads } = await import('../../web/src/native/downloads');
    expect(nativeDownloads()!.read).toBeUndefined(); // web view: answers are the truth
    n.ready = () => true;
    const dl = nativeDownloads()!;
    expect((await dl.read!('a')).state).toBe('failed');
    truth = 'done';
    expect((await dl.read!('a')).state).toBe('done');
    delete g.evsiuNative;
  });

  it('saves the subtitle choices made in the native player, and groups the versions of one language', () => {
    install();
    const onSubtitle = vi.fn();
    const onSetting = vi.fn();
    const tr = (index: number, language: string, variant?: string) => ({ index, language, variant, label: language, isDefault: false });
    bridge.handOffToNative(session({ subtitleTracks: [tr(3, 'en'), tr(4, 'eng'), tr(5, 'spa', 'es-419')] as never }), source, vi.fn() as never, opts({ onSubtitle, onSetting, subtitleMode: 'needed' }));
    const group = Object.fromEntries((sent.subtitleTracks as { index: number; group: string }[]).map((t) => [t.index, t.group]));
    expect(group).toEqual({ 3: 'eng|', 4: 'eng|', 5: 'spa|es-419' });
    expect(sent.prefs).toMatchObject({ subtitleMode: 'needed' });
    emit({ type: 'subtitle', subtitleIndex: -1 });
    emit({ type: 'setting', key: 'subtitleSize', value: 'large' });
    expect(onSubtitle).toHaveBeenCalledWith(-1);
    expect(onSetting).toHaveBeenCalledWith('subtitleSize', 'large');
  });

  it('end card: the native player hears of a title like this one, and its answer opens it or plays the film again', async () => {
    const more = { ...source, getMoreLikeThis: vi.fn(async () => [{ id: 'tmdb-1', kind: 'movie', title: 'T' }, { id: 'tmdb-2', kind: 'movie', title: 'Next one' }]) } as unknown as CinemaSource;
    const told: string[] = [];
    for (const [closed, to] of [[{ more: { kind: 'movie', id: 'tmdb-2' } }, /^\/title\/movie\/tmdb-2$/], [{ again: true }, /^\/play\/tmdb-1\?restart=1&again=\d+$/]] as const) {
      install();
      (g.evsiuNative as Record<string, unknown>).liveUpdate = (j: string) => told.push(j);
      const nav = vi.fn();
      bridge.handOffToNative(session({ next: undefined }), more, nav as never, opts({ endCard: { film: true } }));
      expect(sent.endCard).toEqual({ film: true });
      emit({ type: 'start' });
      await vi.waitFor(() => expect(told.length).toBeGreaterThan(0));
      expect(JSON.parse(told[0]!)).toEqual({ type: 'more', kind: 'movie', id: 'tmdb-2', title: 'Next one' });
      emit({ type: 'closed', ...closed });
      expect(nav).toHaveBeenCalledWith(expect.stringMatching(to), { replace: true });
    }
  });
});
