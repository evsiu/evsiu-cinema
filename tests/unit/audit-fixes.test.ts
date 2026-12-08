// Audit fixes (static audit, 2026-10-17): boot source selection, title-page polling, streaming quality, Continue
// Watching pre-warm, Sports / Multiview actions, the 4K offer, Watch Together (SyncPlay) session, trailer button,
// notification links, scoped admin elevation.
import { describe, expect, it, vi } from 'vitest';
import { bootDecision, classifyConfig, resolveMode, BOOT_BACKOFF_MS } from '../../web/src/app/boot';
import { titlePollActive, titlePollDelayMs } from '../../shared/prepare-budget';
import { applyStreamingQuality, capsFromProbe } from '../../shared/quality/caps';
import { continuePrewarmTargets } from '../../shared/prewarm';
import { multiviewIdFor, sportsEventAction } from '../../shared/live/guide';
import { fourKOffer } from '../../shared/quality/path';
import { upNextRow } from '../../shared/upnext';
import { adminScoped, notificationPath, titleTrailer, youtubeEmbedUrl } from '../../shared/links';
import { LiveTogether, TOGETHER_RETRY_MS, type EventSourceLike } from '../../web/src/data/live/together';
import type { SportsEvent, TogetherEvent, WatchGroup } from '../../shared/types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const html = (status = 200) => new Response('<!doctype html><title>x</title>', { status, headers: { 'content-type': 'text/html' } });

describe('1 · boot: a real install never falls back to the demo because /api/config was slow or failing', () => {
  it('classifies answers', () => {
    expect(classifyConfig(200, 'application/json; charset=utf-8', { mode: 'live' })).toEqual({ kind: 'bff', mode: 'live' });
    expect(classifyConfig(200, 'application/json', { mode: 'mock' })).toEqual({ kind: 'bff', mode: 'mock' });
    expect(classifyConfig(502, 'text/html', undefined).kind).toBe('unreachable');
    expect(classifyConfig(503, 'application/json', { error: 'x' }).kind).toBe('unreachable');
    expect(classifyConfig(404, 'text/html', undefined)).toEqual({ kind: 'no-bff', status: 404 });
    expect(classifyConfig(200, 'text/html', undefined)).toEqual({ kind: 'no-bff', status: 200 }); // static host SPA fallback
    expect(classifyConfig(401, 'application/json', { error: 'cf access' }).kind).toBe('unreachable');
  });
  it('decides: only "no BFF at all" means mock, and only in auto builds', () => {
    expect(bootDecision('auto', { kind: 'no-bff', status: 404 })).toBe('mock');
    expect(bootDecision('live', { kind: 'no-bff', status: 404 })).toBe('retry');
    expect(bootDecision('auto', { kind: 'unreachable', reason: 'timed out' })).toBe('retry');
    expect(bootDecision('live', { kind: 'bff', mode: 'mock' })).toBe('mock'); // MODE=mock is authoritative
  });
  it('retries with back-off while the BFF restarts / 5xx, says so, then runs live', async () => {
    const answers = [() => Promise.reject(new TypeError('Failed to fetch')), () => Promise.resolve(html(502)), () => Promise.resolve(json({ error: 'starting' }, 503)), () => Promise.resolve(json({ mode: 'live' }))];
    const fetchImpl = vi.fn(() => answers.shift()!()) as unknown as typeof fetch;
    const waits: number[] = [];
    const onWaiting = vi.fn();
    const mode = await resolveMode('/api/config', 'live', { fetchImpl, sleep: async (ms) => void waits.push(ms), onWaiting });
    expect(mode).toBe('live');
    expect(onWaiting).toHaveBeenCalledTimes(3);
    expect(onWaiting.mock.calls[0][0]).toMatchObject({ attempt: 1, reason: 'no answer' });
    expect(waits).toEqual(BOOT_BACKOFF_MS.slice(0, 3));
  });
  it('auto: a static host (404 HTML) is the demo at once; live keeps trying', async () => {
    const f = (() => Promise.resolve(html(404))) as unknown as typeof fetch;
    expect(await resolveMode('/api/config', 'auto', { fetchImpl: f, sleep: async () => undefined })).toBe('mock');
    await expect(resolveMode('/api/config', 'live', { fetchImpl: f, sleep: async () => undefined, maxAttempts: 3 })).rejects.toThrow(/unreachable/);
  });
});

describe('5 · title page polls only while the title is being fetched', () => {
  it('On demand is never polled; requested / preparing are, backing off 3 s → 30 s', () => {
    expect(titlePollActive('ondemand')).toBe(false);
    expect(titlePollActive('ready')).toBe(false);
    expect(titlePollActive(undefined)).toBe(false);
    expect(titlePollActive('requested')).toBe(true);
    expect(titlePollActive('preparing')).toBe(true);
    expect([0, 1, 2, 3].map(titlePollDelayMs)).toEqual([3000, 4500, 6750, 10125]);
    expect(titlePollDelayMs(20)).toBe(30_000);
  });
});

describe('8 · Settings that used to do nothing on the web', () => {
  const caps = capsFromProbe('chromium', { h264: true, hevc: true, hevcMain10: true, uhd: true, aac: true });
  it('Streaming quality caps the DeviceProfile size and the max bitrate (auto / original leave them)', () => {
    expect(applyStreamingQuality(caps, 'auto')).toEqual({ caps, maxBitrateMbps: undefined });
    expect(applyStreamingQuality(caps, 'original', 12)).toEqual({ caps, maxBitrateMbps: 12 });
    const hd = applyStreamingQuality(caps, '1080p');
    expect(hd.caps.video.maxWidth).toBe(1920);
    expect(hd.maxBitrateMbps).toBe(20);
    const sd = applyStreamingQuality(caps, '720p', 30);
    expect(sd.caps.video.maxWidth).toBe(1280);
    expect(sd.maxBitrateMbps).toBe(8);
    expect(applyStreamingQuality(caps, '720p', 4).maxBitrateMbps).toBe(4); // smart start's lower bitrate wins
    expect(caps.video.maxWidth).toBe(3840); // not mutated
  });
  it('background downloads from Continue Watching: only what those rows hold and the NAS lacks, one episode at a time', () => {
    const ready = { state: 'ready' };
    const od = { state: 'ondemand' };
    const rows = [
      { id: 'continue', items: [
        { title: { id: 'tmdb-tv-1', kind: 'show', availability: ready }, episode: { id: 'tmdbep-1-2-3', season: 2, availability: od } },
        { title: { id: 'tmdb-movie-5', kind: 'movie', availability: od } },
        { title: { id: 'tmdb-movie-6', kind: 'movie', availability: ready } },
      ] },
      { id: 'upnext', items: [
        { title: { id: 'tmdb-tv-1', kind: 'show', availability: ready }, episode: { id: 'tmdbep-1-2-3', season: 2, availability: od } },
        { title: { id: 'jf-x', kind: 'show', availability: ready }, episode: { id: 'jfep-y', season: 1, availability: od } },
      ] },
      { id: 'trending', items: [{ title: { id: 'tmdb-movie-9', kind: 'movie', availability: od } }] },
    ];
    expect(continuePrewarmTargets(rows)).toEqual([{ titleId: 'tmdb-tv-1', episodeId: 'tmdbep-1-2-3', season: 2 }, { titleId: 'tmdb-movie-5' }]);
  });
});

describe('6 · Remove from Up Next reaches a live install', () => {
  it('in-progress Up Next items are removable; next episodes / just arrived are not', () => {
    const t = (id: string) => ({ id, kind: 'movie' as const, title: id, year: 2026, genres: [], overview: '', poster: { kind: 'proc' as const, seed: id, label: id, variant: 'poster' as const }, backdrop: { kind: 'proc' as const, seed: id, label: id, variant: 'backdrop' as const }, availability: { state: 'ready' as const } });
    const ep = { id: 'e', showId: 'b', season: 1, number: 2, title: 'x', overview: '', runtimeMin: 25, still: t('b').backdrop, availability: { state: 'ready' as const } };
    const row = upNextRow({ inProgress: [{ title: t('a'), progress: 0.4, lastPlayed: '2026-10-17T10:00:00Z' }], nextEpisodes: [{ title: { ...t('b'), kind: 'show' as const }, episode: ep }] })!;
    expect(row.items.map((i) => [i.title.id, !!i.removable])).toEqual([['a', true], ['b', false]]);
  });
});

describe('4 · Sports cards and Multiview', () => {
  const ev = (o: Partial<SportsEvent>): SportsEvent => ({ id: 'x', league: 'L', title: 'A vs B', startsAt: new Date(Date.now() - 3600_000).toISOString(), status: 'live', art: { kind: 'proc', seed: 's', label: 'l', variant: 'still' }, availability: { state: 'ready' }, ...o });
  it('a live game tunes its channel (never the event id)', () => {
    const e = ev({ id: 'sportarr-7', availability: { state: 'ondemand' }, channel: { id: 'jf-ch1', number: '3.1', name: 'Desert 3', live: true } });
    expect(sportsEventAction(e)).toEqual({ kind: 'channel', channelId: 'jf-ch1' });
    expect(multiviewIdFor(e)).toBe('jf-ch1');
  });
  it('a recording on the NAS plays its title; a Sportarr fixture / Virtual item says when it airs instead of a 400 / 409', () => {
    expect(sportsEventAction(ev({ id: 'jf-abc', titleId: 'jf-abc', status: 'replay' }))).toEqual({ kind: 'play', titleId: 'jf-abc' });
    const fixture = ev({ id: 'sportarr-9', status: 'upcoming', startsAt: new Date(Date.now() + 7200_000).toISOString(), availability: { state: 'ondemand', note: 'On ESPN' } });
    const a = sportsEventAction(fixture);
    expect(a.kind).toBe('info');
    expect(a.kind === 'info' && a.message).toMatch(/On ESPN.*Sportarr records it/);
    expect(multiviewIdFor(fixture)).toBeNull();
    const virtual = ev({ id: 'jf-v', titleId: 'jf-v', status: 'live', availability: { state: 'ondemand' } });
    expect(sportsEventAction(virtual).kind).toBe('info');
    const later = ev({ id: 'sportarr-3', status: 'upcoming', availability: { state: 'ondemand' }, channel: { id: 'jf-ch2', number: 12, name: 'Canyon', live: false } });
    expect(sportsEventAction(later)).toMatchObject({ kind: 'info', message: expect.stringContaining('airs on 12 · Canyon') });
  });
});

describe('11 · the 4K offer only where there is another version', () => {
  it('Best quality (8K) → the Play-now lane; on the Play-now lane there is nothing to switch to', () => {
    expect(fourKOffer({ titleId: 'm 1', lane: 'best', qualityPath: { offer: 'request-4k' } })).toEqual({ path: '/play/m%201?lane=now' });
    expect(fourKOffer({ titleId: 'm', lane: 'now', qualityPath: { offer: 'request-4k' } })).toBeNull();
    expect(fourKOffer({ titleId: 'm', lane: 'best', qualityPath: {} })).toBeNull();
  });
});

describe('3 / 11 · trailer button, notification links, admin scope', () => {
  it('the Trailer button only for a known trailer', () => {
    expect(titleTrailer({ trailer: { kind: 'youtube', key: 'Official001' }, extras: [] })).toEqual({ kind: 'youtube', key: 'Official001' });
    expect(titleTrailer({ trailer: { kind: 'local' }, extras: [] })).toEqual({ kind: 'local' });
    expect(titleTrailer({ extras: [{ id: 'x', title: 'Trailer', kind: 'Trailer', runtimeMin: 2 }] })).toEqual({ kind: 'local' });
    expect(titleTrailer({ trailer: { kind: 'youtube' }, extras: [] })).toBeNull();
    expect(titleTrailer({ extras: [] })).toBeNull();
    expect(youtubeEmbedUrl('Official001')).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/Official001\?autoplay=1&controls=1/);
  });
  it('notification links use the kind they carry', () => {
    expect(notificationPath({ titleId: 'jf-abc', kind: 'show' })).toBe('/title/show/jf-abc');
    expect(notificationPath({ titleId: 'tmdb-tv-5' })).toBe('/title/show/tmdb-tv-5');
    expect(notificationPath({ titleId: 'tmdb-movie-5' })).toBe('/title/movie/tmdb-movie-5');
  });
  it('the scoped admin session is used for admin calls only', () => {
    for (const p of ['/api/admin/profiles', '/api/admin/invites/x', '/api/2fa', '/api/2fa/verify', '/api/profiles/u1/image']) expect(adminScoped(p)).toBe(true);
    for (const p of ['/api/home', '/api/profiles', '/api/login', '/api/play/x', '/api/2factor']) expect(adminScoped(p)).toBe(false);
  });
});

describe('7 · Watch Together: one shared SyncPlay session', () => {
  const g1: WatchGroup = { id: 'g1', name: 'Movie night', participants: ['Edison'], state: 'Idle' };
  const setup = (answers: Record<string, unknown> = {}) => {
    const calls: { path: string; body?: unknown }[] = [];
    const call = vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, body });
      const a = answers[`${init?.method ?? 'GET'} ${path}`];
      if (a instanceof Error) throw a;
      return typeof a === 'function' ? (a as () => unknown)() : a;
    });
    const streams: { token: string; handlers: Record<string, (m: { data?: string }) => void>; closed: boolean }[] = [];
    const open = (token: string): EventSourceLike => {
      const st = { token, handlers: {} as Record<string, (m: { data?: string }) => void>, closed: false };
      streams.push(st);
      return { addEventListener: (t, fn) => void (st.handlers[t] = fn), close: () => void (st.closed = true) };
    };
    let t = 1000;
    const wt = new LiveTogether(call as never, open, () => t);
    return { wt, calls, streams, tick: (ms: number) => (t += ms) };
  };

  it('create on a 204 (empty answer) finds the group; join / updates reach every subscriber via the same object', async () => {
    const { wt, calls } = setup({ 'POST /api/together': undefined, 'GET /api/together': [g1, { ...g1, id: 'g2', name: 'Room' }] });
    const g = await wt.create('Room');
    expect(g.id).toBe('g2');
    expect(wt.current()?.id).toBe('g2');
    expect(calls.map((c) => c.path)).toEqual(['/api/together', '/api/together']);
  });

  it('group updates: joined / left with who, state, ended; commands with echo suppression; ready carries the playlist item', async () => {
    const { wt, calls, streams, tick } = setup({ 'POST /api/together/token': { token: 'tok1' }, 'POST /api/together/g1/join': undefined, 'GET /api/together': [g1], 'POST /api/together/command': undefined });
    const seen: TogetherEvent[] = [];
    const unsub = wt.subscribe((e) => seen.push(e));
    await wt.join('g1');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    const s = streams[0];
    expect(s.token).toBe('tok1');
    s.handlers.SyncPlayGroupUpdate({ data: JSON.stringify({ GroupId: 'g1', Type: 'UserJoined', Data: 'Mia' }) });
    expect(seen.at(-1)).toMatchObject({ type: 'group', from: 'Mia', change: 'joined', group: { participants: ['Edison', 'Mia'] } });
    s.handlers.SyncPlayGroupUpdate({ data: JSON.stringify({ GroupId: 'g1', Type: 'StateUpdate', Data: { State: 'Waiting', Reason: 'Seek' } }) });
    expect(wt.current()?.state).toBe('Waiting');
    s.handlers.SyncPlayGroupUpdate({ data: JSON.stringify({ GroupId: 'g1', Type: 'PlayQueue', Data: { Playlist: [{ ItemId: 'i1', PlaylistItemId: 'pl-9' }], PlayingItemIndex: 0 } }) });
    expect(wt.playingItem).toBe('pl-9');
    // our own pause comes back as an echo; Mia's seek does not
    await wt.pause();
    s.handlers.SyncPlayCommand({ data: JSON.stringify({ GroupId: 'g1', Command: 'Pause', PositionTicks: 300_000_000 }) });
    expect(seen.at(-1)).toEqual({ type: 'pause', positionSec: 30, echo: true });
    tick(5000);
    s.handlers.SyncPlayCommand({ data: JSON.stringify({ GroupId: 'g1', Command: 'Seek', PositionTicks: 1_200_000_000, PlaylistItemId: 'pl-9' }) });
    expect(seen.at(-1)).toEqual({ type: 'seek', positionSec: 120, echo: false });
    s.handlers.SyncPlayCommand({ data: JSON.stringify({ GroupId: 'other', Command: 'Pause' }) });
    expect(seen.at(-1)?.type).toBe('seek'); // another group's command is ignored
    await wt.ready(120.5, false);
    await wt.buffering(121, true);
    expect(calls.filter((c) => c.path === '/api/together/command').map((c) => c.body).slice(-2)).toEqual([
      { cmd: 'ready', positionSec: 120.5, isPlaying: false, playlistItemId: 'pl-9' },
      { cmd: 'buffering', positionSec: 121, isPlaying: true, playlistItemId: 'pl-9' },
    ]);
    s.handlers.SyncPlayGroupUpdate({ data: JSON.stringify({ GroupId: 'g1', Type: 'UserLeft', Data: 'Mia' }) });
    expect(seen.at(-1)).toMatchObject({ from: 'Mia', change: 'left', group: { participants: ['Edison'] } });
    s.handlers.SyncPlayGroupUpdate({ data: JSON.stringify({ GroupId: 'g1', Type: 'GroupLeft' }) });
    expect(seen.at(-1)).toMatchObject({ type: 'group', group: null, change: 'ended' });
    expect(wt.current()).toBeNull();
    unsub();
    expect(s.closed).toBe(true);
  });

  it('a failed token request or a dropped stream reconnects with back-off (no unhandled rejection)', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const { wt, streams } = setup({ 'POST /api/together/token': () => (n++ === 0 ? Promise.reject(new Error('503')) : { token: `t${n}` }) });
      const unsub = wt.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(TOGETHER_RETRY_MS[0] + 10);
      expect(streams).toHaveLength(1);
      streams[0].handlers.error({});
      expect(streams[0].closed).toBe(true);
      await vi.advanceTimersByTimeAsync(TOGETHER_RETRY_MS[1] + 10);
      expect(streams).toHaveLength(2);
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });

  it('leave clears the shared group', async () => {
    const { wt } = setup({ 'POST /api/together/g1/join': undefined, 'GET /api/together': [g1], 'POST /api/together/command': undefined });
    await wt.join('g1');
    await wt.leave();
    expect(wt.current()).toBeNull();
  });
});
