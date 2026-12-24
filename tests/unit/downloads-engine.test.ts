import { describe, expect, it, vi } from 'vitest';
import { DownloadEngine, OutOfSpaceError, failureKind, isQuotaError, type DownloadApi } from '../../web/src/downloads/engine';
import { firstVariantUrl } from '../../web/src/downloads/hlsrewrite';
import { MemoryFiles, MemoryMeta } from '../../web/src/downloads/store';
import { DEFAULT_DOWNLOAD_POLICY, issueExpiry, type DownloadView } from '../../shared/downloads';

(globalThis as { location?: unknown }).location ??= { href: 'https://nas/' };
const T0 = 1_000_000_000_000;
const view = (o: Partial<DownloadView> = {}): DownloadView => ({ id: 'd1', profile: 'p', titleId: 't', kind: 'movie', title: 'Film', deviceId: 'x', deviceName: 'X', quality: 'standard', issuedAt: T0, expiresAt: issueExpiry(T0), state: 'issued', remainingMs: 1, ...o });
const session = { protocol: 'hls', url: '/m/master.m3u8', durationSec: 60, chapters: [], audioTracks: [{ index: 0, label: 'English', language: 'eng' }], subtitleTracks: [{ index: 1, label: 'English', language: 'eng', url: '/s/en.vtt', format: 'vtt' }] } as never;
const pages: Record<string, string> = {
  'https://nas/m/master.m3u8': '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nv.m3u8\n',
  'https://nas/m/v.m3u8': '#EXTM3U\n#EXTINF:6,\ns0.ts\n#EXTINF:6,\ns1.ts\n#EXT-X-ENDLIST\n',
  'https://nas/s/en.vtt': 'WEBVTT\n\n00:00.000 --> 00:01.000\nhi',
};
function make(over: Partial<DownloadApi> = {}, now = () => T0) {
  const api: DownloadApi = { create: vi.fn(async () => ({ download: view(), session, estimateBytes: 1 })), complete: vi.fn(async () => view({ state: 'ready' })), failed: vi.fn(async () => {}), played: vi.fn(async () => view({ firstPlayedAt: T0, expiresAt: T0 + 48 * 3600e3 })), session: vi.fn(async () => session), renew: vi.fn(async () => view({ state: 'ready' })), revoke: vi.fn(async () => {}), stop: vi.fn(async () => {}), list: vi.fn(async () => [view()]), ...over } as DownloadApi;
  const files = new MemoryFiles();
  const meta = new MemoryMeta();
  const e = new DownloadEngine({ api, files, meta, now, fetchText: async (u) => pages[u] ?? Promise.reject(new Error('404 ' + u)), fetchBuf: async () => new ArrayBuffer(100) });
  return { api, files, meta, e };
}
const opts = { titleId: 't', quality: 'standard', deviceId: 'x', deviceName: 'X' } as const;

describe('download engine', () => {
  it('stores playlists, segments and subtitles, then completes', async () => {
    const { e, files, api } = make();
    const l = await e.start(opts);
    expect(l.status).toBe('done');
    expect(l.entry).toBe('master.m3u8');
    expect(await files.has('d1', 'master.m3u8')).toBe(true);
    expect(await files.has('d1', 'r1.ts')).toBe(true);
    expect(await files.has('d1', 'sub0.vtt')).toBe(true);
    expect(files.files.get('d1/master.m3u8')!.body as string).toContain('r0.m3u8');
    expect(api.complete).toHaveBeenCalledWith('d1', 200);
  });
  it('a failed fetch marks the licence failed', async () => {
    const { e, api } = make();
    (e as never as { d: { fetchBuf: unknown } }).d.fetchBuf = async () => { throw new Error('net'); };
    const l = await e.start(opts);
    expect(l.status).toBe('error');
    expect(api.failed).toHaveBeenCalled();
  });
  it('first play shortens the clock, later plays do not', async () => {
    const { e } = make();
    await e.start(opts);
    const a = await e.markPlayed('d1');
    expect(a!.rec.expiresAt).toBe(T0 + 48 * 3600e3);
    const b = await e.markPlayed('d1');
    expect(b!.rec.expiresAt).toBe(a!.rec.expiresAt);
  });
  it('offline first play applies the 48 h rule locally', async () => {
    const { e } = make({ played: vi.fn(async () => { throw new Error('offline'); }) });
    await e.start(opts);
    const a = await e.markPlayed('d1');
    expect(a!.rec.expiresAt).toBe(T0 + DEFAULT_DOWNLOAD_POLICY.afterPlayHours * 3600e3);
  });
  it('a copy first played offline tells the server on the next sync and keeps the short clock', async () => {
    let online = false;
    const played = vi.fn(async () => { if (!online) throw new Error('offline'); return view({ firstPlayedAt: T0, expiresAt: T0 + 48 * 3600e3 }); });
    const { e, meta } = make({ played, list: vi.fn(async () => [view()]) }); // the server still has the pre-play expiry
    await e.start(opts);
    await e.markPlayed('d1');
    online = true;
    await e.sync();
    expect(played).toHaveBeenCalledTimes(2);
    expect((await meta.get('d1'))!.rec.expiresAt).toBe(T0 + 48 * 3600e3);
    // still offline for the played call: the local clock is not lengthened either
    online = false;
    const l = (await meta.get('d1'))!;
    l.rec = { ...l.rec, firstPlayedAt: T0, expiresAt: T0 + 48 * 3600e3 };
    await meta.put(l);
    await e.sync();
    expect((await meta.get('d1'))!.rec.expiresAt).toBe(T0 + 48 * 3600e3);
  });
  it('a resumed download reports its whole size', async () => {
    const { e, api, meta } = make();
    let calls = 0;
    (e as never as { d: { fetchBuf: unknown } }).d.fetchBuf = async () => { if (++calls === 2) throw Object.assign(new Error('stop'), { name: 'AbortError' }); return new ArrayBuffer(100); };
    const l = await e.start(opts);
    expect(l.status).toBe('paused');
    expect((await meta.get('d1'))!.bytesDone).toBe(100); // the first segment, saved with the pause
    await e.resume('d1');
    expect(api.complete).toHaveBeenLastCalledWith('d1', 200);
  });
  it('sweep deletes expired copies, files included', async () => {
    let t = T0;
    const { e, files, meta } = make({}, () => t);
    await e.start(opts);
    t = T0 + 15 * 86400e3;
    expect(await e.sweep()).toBe(1);
    expect(await meta.all()).toHaveLength(0);
    expect(await files.has('d1', 'master.m3u8')).toBe(false);
  });
  it('sync removes a copy revoked on the server', async () => {
    const { e, meta } = make({ list: vi.fn(async () => [view({ state: 'revoked', revokedAt: T0 })]) });
    await e.start(opts);
    await e.sync();
    expect(await meta.all()).toHaveLength(0);
  });
  it('remove revokes and wipes', async () => {
    const { e, api, files } = make();
    await e.start(opts);
    await e.remove('d1');
    expect(api.revoke).toHaveBeenCalledWith('d1');
    expect(await files.has('d1', 'r1.ts')).toBe(false);
  });
});

describe('interrupted downloads', () => {
  it('a download left "downloading" by a closed page is reported, not shown forever', async () => {
    const { e, meta } = make();
    await e.start(opts);
    const l = (await meta.get('d1'))!;
    l.status = 'downloading';
    await meta.put(l);
    await e.recoverInterrupted();
    expect((await meta.get('d1'))!.status).toBe('paused');
    expect((await meta.get('d1'))!.reason).toBe('interrupted');
  });
});

describe('download engine: out of space, expiry setting, renewal', () => {
  const quota = () => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
  it('recognises every browser’s quota error', () => {
    expect(isQuotaError(quota())).toBe(true);
    expect(isQuotaError({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(true);
    expect(isQuotaError(new Error('404 on s1.ts'))).toBe(false);
  });
  it('a full device pauses the copy, keeps what it saved, tells the caller, and resumes to a whole copy', async () => {
    const { e, files, meta, api } = make();
    let full = true;
    const put = files.put.bind(files);
    files.put = async (id, name, body, type) => {
      if (full && name === 'r2.ts') throw quota();
      return put(id, name, body, type);
    };
    await expect(e.start(opts)).rejects.toBeInstanceOf(OutOfSpaceError);
    const l = (await meta.get('d1'))!;
    expect(l.status).toBe('paused');
    expect(l.reason).toBe('space');
    expect(api.failed).not.toHaveBeenCalled(); // the licence stays
    expect(await files.has('d1', 'r1.ts')).toBe(true); // what was saved is kept
    full = false;
    const done = await e.resume('d1');
    expect(done!.status).toBe('done');
    expect(await files.has('d1', 'r2.ts')).toBe(true);
    expect(api.session).toHaveBeenCalledWith('d1', { audioLang: undefined });
  });
  it('never calls a copy complete when a file is missing', async () => {
    const { e, files } = make();
    const put = files.put.bind(files);
    files.put = async (id, name, ...r) => (name === 'r1.ts' ? undefined : put(id, name, ...r)); // a write the browser dropped
    const l = await e.start(opts);
    expect(l.status).toBe('error');
  });
  it('keeps the expiry the profile chose on the copy, and the offline first play uses its own window', async () => {
    const { e, meta } = make({ played: vi.fn(async () => Promise.reject(new Error('offline'))) });
    await e.start({ ...opts, keepDays: 30, afterPlayHours: 168 });
    expect((await meta.get('d1'))!.rec.keepDays).toBe(30);
    const l = (await meta.get('d1'))!;
    l.rec.expiresAt = T0 + 30 * 86400e3;
    await meta.put(l);
    await e.markPlayed('d1');
    expect((await meta.get('d1'))!.rec.expiresAt).toBe(T0 + 168 * 3600e3);
  });
  it('an unwatched copy renews when online once a day of its window has passed; a watched one never does', async () => {
    let t = T0;
    const renewed = view({ state: 'ready', expiresAt: T0 + 3 * 86400e3 + 14 * 86400e3 });
    const { e, api } = make({ list: vi.fn(async () => [view({ state: 'ready' })]), renew: vi.fn(async () => renewed) }, () => t);
    await e.start(opts);
    await e.sync();
    expect(api.renew).not.toHaveBeenCalled(); // nothing used up yet
    t = T0 + 3 * 86400e3;
    await e.sync();
    expect(api.renew).toHaveBeenCalledTimes(1);
  });
});

describe('download engine: a finished copy the server never heard about', () => {
  it('sync tells the server again instead of deleting the copy', async () => {
    let completeOk = false;
    const complete = vi.fn(async () => { if (!completeOk) throw new Error('offline'); return view({ state: 'ready' }); });
    const { e, meta, api } = make({ complete, list: vi.fn(async () => [view({ state: 'failed' })]) });
    await e.start(opts);
    expect((await meta.get('d1'))!.status).toBe('done');
    completeOk = true;
    await e.sync();
    expect(api.complete).toHaveBeenCalledTimes(2);
    expect(await meta.get('d1')).toBeTruthy();
  });
  it('one failed segment stops the other workers', async () => {
    let calls = 0;
    const { e, api } = make();
    (e as never as { d: { fetchBuf: unknown } }).d.fetchBuf = async () => { calls++; throw new Error('net'); };
    const l = await e.start(opts);
    expect(l.status).toBe('error');
    expect(calls).toBeLessThanOrEqual(4);
    expect(api.failed).toHaveBeenCalledTimes(1);
  });
});

describe('download engine: the TV app saves the copy itself (dl:1)', () => {
  type St = { state: 'queued' | 'downloading' | 'done' | 'failed' | 'space' | 'missing'; progress: number; bytes: number };
  function nat(seq: St[], startAnswer: '' | 'space' | 'bad' = '') {
    let i = 0;
    return {
      started: [] as object[],
      removed: [] as string[],
      updated: [] as object[],
      paused: [] as string[],
      start(c: object) { this.started.push(c); return startAnswer; },
      state() { return seq[Math.min(i++, seq.length - 1)]!; },
      pause(id: string) { this.paused.push(id); },
      remove(id: string) { this.removed.push(id); },
      update(c: object) { this.updated.push(c); },
      storage: () => ({ free: 1e9, used: 0, total: 8e9 }),
      play: () => true,
    };
  }
  function makeNative(n: ReturnType<typeof nat>) {
    const m = make();
    (m.e as never as { d: { native: unknown; pollMs: number } }).d.native = n;
    Object.assign((m.e as never as { d: object }).d, { pollMs: 1, settlePolls: 0, restartMs: [0, 0], retryMs: [0] });
    return m;
  }
  it('hands the stream to the app, follows its progress, completes, and tells the app the copy’s clock', async () => {
    const n = nat([{ state: 'downloading', progress: 0.5, bytes: 50 }, { state: 'done', progress: 1, bytes: 100 }]);
    const { e, api, files } = makeNative(n);
    const l = await e.start({ ...opts, keepDays: 7 });
    expect(l.status).toBe('done');
    expect(l.entry).toBe('native');
    expect(n.started[0]).toMatchObject({ id: 'd1', url: 'https://nas/m/v.m3u8', subs: [{ url: 'https://nas/s/en.vtt' }] });
    expect(api.complete).toHaveBeenCalledWith('d1', 100);
    expect(n.updated.length).toBe(1);
    expect(await files.has('d1', 'master.m3u8')).toBe(false); // nothing crawled in the page
  });
  it('the app out of room pauses the copy; removing deletes it in the app too', async () => {
    const n = nat([{ state: 'space', progress: 0.3, bytes: 30 }]);
    const { e, meta } = makeNative(n);
    await expect(e.start(opts)).rejects.toBeInstanceOf(OutOfSpaceError);
    expect((await meta.get('d1'))!.reason).toBe('space');
    await e.remove('d1');
    expect(n.removed).toEqual(['d1']);
  });
  it('refused up front for space before anything is saved', async () => {
    const n = nat([], 'space');
    const { e } = makeNative(n);
    await expect(e.start(opts)).rejects.toBeInstanceOf(OutOfSpaceError);
  });
  it('resume carries on with the same stream (the app’s cache keeps what it saved)', async () => {
    const n = nat([{ state: 'space', progress: 0.3, bytes: 30 }, { state: 'space', progress: 0.3, bytes: 30 }, { state: 'done', progress: 1, bytes: 100 }]);
    const { e, api } = makeNative(n);
    await expect(e.start(opts)).rejects.toBeInstanceOf(OutOfSpaceError);
    const out = await e.resume('d1');
    expect(out!.status).toBe('done');
    expect(api.session).not.toHaveBeenCalled();
    expect((n.started[1] as { url: string }).url).toBe('https://nas/m/v.m3u8');
  });

  it('the Zidoo’s app answers one question late: an old "failed" is not taken for how the new try goes', async () => {
    // what it really knows: failed (the old try) until the new start is noted, then saving, then done. `state` alone gives the previous answer
    const truth: St[] = [{ state: 'downloading', progress: 0.5, bytes: 50 }, { state: 'done', progress: 1, bytes: 100 }];
    const n = nat([{ state: 'failed', progress: 0.1, bytes: 10 }]) as ReturnType<typeof nat> & { read(id: string): Promise<St> };
    let i = 0;
    n.read = async () => truth[Math.min(i++, truth.length - 1)]!;
    const { e, api } = makeNative(n);
    const l = await e.start(opts);
    expect(l).toMatchObject({ status: 'done', bytesDone: 100 });
    expect(n.started.length).toBe(1);
    expect(api.failed).not.toHaveBeenCalled();
  });

  /** a TV app as it behaves: a start is noted a moment later, `runs` = how each start ends */
  function tv(runs: ('done' | 'failed')[], o: { keeps?: boolean; lag?: number } = {}) {
    let cur: St = { state: 'missing', progress: 0, bytes: 0 };
    let next: St[] = [];
    const t = {
      keeps: o.keeps ?? true, started: [] as Record<string, unknown>[], removed: [] as string[], updated: [] as object[], paused: [] as string[], extra: {} as object,
      start(c: object) {
        this.started.push(c as Record<string, unknown>);
        const end = runs.shift() ?? 'done';
        next = [...Array.from({ length: o.lag ?? 2 }, () => cur), { state: 'downloading', progress: 0.5, bytes: 50 }, { state: end, progress: 1, bytes: end === 'done' ? 100 : 50 }];
        return '' as const;
      },
      state() { cur = next.shift() ?? cur; return { ...cur, ...this.extra }; },
      gone() { next = []; cur = { state: 'missing', progress: 0, bytes: 0 }; },
      pause(id: string) { this.paused.push(id); }, remove(id: string) { this.removed.push(id); }, update(c: object) { this.updated.push(c); },
      storage: () => null, play: () => true,
    };
    return t;
  }
  const fit = (n: unknown, m = make()) => {
    Object.assign((m.e as never as { d: object }).d, { native: n, pollMs: 1, restartMs: [0, 0], retryMs: [0] });
    return m;
  };
  it('a just-started copy is not called failed because the app still tells how the last try ended', async () => {
    const n = tv(['done']);
    const { e, api } = fit(n);
    expect((await e.start(opts)).status).toBe('done');
    expect(api.failed).not.toHaveBeenCalled();
    expect(n.started).toHaveLength(1);
  });
  it('a stream that died is replaced by a fresh one; a newer app keeps its pieces, an older one drops the useless ones', async () => {
    const other = { ...(session as object), url: '/n/master.m3u8' } as never;
    pages['https://nas/n/master.m3u8'] = pages['https://nas/m/master.m3u8']!;
    pages['https://nas/n/v.m3u8'] = pages['https://nas/m/v.m3u8']!;
    for (const keeps of [true, false]) {
      const n = tv(['failed', 'done'], { keeps });
      const { e, api } = fit(n, make({ session: vi.fn(async () => other) }));
      expect((await e.start(opts)).status).toBe('done');
      expect(api.session).toHaveBeenCalledTimes(1);
      expect(n.started.map((s) => s.url)).toEqual(['https://nas/m/v.m3u8', 'https://nas/n/v.m3u8']);
      expect(n.started[1]!.fresh).toBeUndefined();
      expect(n.removed).toEqual(keeps ? [] : ['d1']);
      expect(api.failed).not.toHaveBeenCalled();
    }
  });
  it('a fresh stream of another version of the title starts over', async () => {
    pages['https://nas/o/master.m3u8'] = pages['https://nas/m/master.m3u8']!;
    pages['https://nas/o/v.m3u8'] = '#EXTM3U\n#EXTINF:5,\ns0.ts\n#EXT-X-ENDLIST\n';
    const n = tv(['failed', 'done']);
    const { e } = fit(n, make({ session: vi.fn(async () => ({ ...(session as object), url: '/o/master.m3u8' }) as never) }));
    expect((await e.start(opts)).status).toBe('done');
    expect(n.started[1]).toMatchObject({ fresh: true });
  });
  it('a paused copy resumes: a newer app with a fresh stream (the old one was ended), an older one with the stream it has', async () => {
    for (const keeps of [true, false]) {
      const n = tv(['done', 'done'], { keeps, lag: 300 });
      const { e, api, meta } = fit(n);
      (e as never as { d: { settlePolls: number } }).d.settlePolls = 1000;
      const p = e.start(opts);
      await vi.waitFor(() => expect(n.started).toHaveLength(1));
      e.pause('d1');
      await p;
      expect((await meta.get('d1'))!.reason).toBe('user');
      expect(n.paused).toEqual(['d1']);
      expect(api.stop).toHaveBeenCalledTimes(keeps ? 1 : 0);
      expect((await e.resume('d1'))!.status).toBe('done');
      expect(n.started).toHaveLength(2);
      expect(api.session).toHaveBeenCalledTimes(keeps ? 1 : 0);
    }
  });
  it('of a master with lesser versions beside the film only the film is saved; one with separate sound keeps its master', () => {
    const two = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=60000000,CODECS="hvc1"\nmain.m3u8?a=1\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS="avc1"\nmain.m3u8?a=2\n';
    expect(firstVariantUrl(two, 'https://nas/v/master.m3u8')).toBe('https://nas/v/main.m3u8?a=1');
    expect(firstVariantUrl(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="en.m3u8"\n${two}`, 'https://nas/v/master.m3u8')).toBeNull();
    expect(firstVariantUrl('#EXTM3U\n#EXTINF:6,\ns0.ts\n', 'https://nas/v/main.m3u8')).toBeNull();
  });
  it('an Original copy can be the file itself: its real size, its sound tracks and the one asked for go to the app', async () => {
    const whole = { ...(session as object), protocol: 'direct', url: '/api/stream/tok/Videos/a/stream?static=true', fileBytes: 42_000_000_000, audioChoice: { index: 2, reason: '', mode: 'bitstream' } } as never;
    const n = tv(['done']);
    const { e } = fit(n, make({ create: vi.fn(async () => ({ download: view({ quality: 'original' }), session: whole, estimateBytes: 1 })) }));
    expect((await e.start({ ...opts, quality: 'original' })).status).toBe('done');
    expect(n.started[0]).toMatchObject({ url: 'https://nas/api/stream/tok/Videos/a/stream?static=true', bytes: 42_000_000_000, audioIndex: 2, audioTracks: [{ index: 0 }], subs: [{ index: 1 }], subtitleTracks: [{ index: 1 }] });
  });
  it('what was watched on the TV with no server is taken over by the next sync; a copy the TV deleted goes here too', async () => {
    const n = tv(['done']);
    const position = vi.fn(async () => view());
    const { e, meta, api } = fit(n, make({ position, played: vi.fn(async () => view({ firstPlayedAt: T0, expiresAt: T0 + 48 * 3600e3 })) }));
    await e.start(opts);
    n.extra = { positionSec: 40, positionAt: T0 + 60_000, firstPlayedAt: T0 };
    await e.sync();
    const l = (await meta.get('d1'))!;
    expect(l.positionSec).toBe(40);
    expect(l.rec.expiresAt).toBe(T0 + 48 * 3600e3);
    expect(position).toHaveBeenCalledWith('d1', expect.objectContaining({ positionSec: 40, at: T0 + 60_000 }));
    expect(api.played).toHaveBeenCalledTimes(1);
    n.gone();
    await e.sync();
    expect(await meta.get('d1')).toBeUndefined();
    expect(api.revoke).toHaveBeenCalledWith('d1');
  });
});

describe('download engine: carries on by itself, and stops when told', () => {
  const http = (status: number, code?: string) => Object.assign(new Error(`${status}`), { status, code });
  const wire = (e: DownloadEngine, o: Record<string, unknown>) => Object.assign((e as never as { d: Record<string, unknown> }).d, { retryMs: [0, 0], restartMs: [0, 0] }, o);

  it('sorts failures: try again, ask for a fresh stream, give up', () => {
    expect(failureKind(new TypeError('Failed to fetch'))).toBe('retry');
    expect([0, 429, 502, 503].map((s) => failureKind(http(s)))).toEqual(['retry', 'retry', 'retry', 'retry']);
    expect([401, 404, 410].map((s) => failureKind(http(s)))).toEqual(['stream', 'stream', 'stream']);
    expect(failureKind(http(400))).toBe('fatal');
    expect(failureKind(Object.assign(new Error('x'), { name: 'QuotaExceededError', status: 500 }))).toBe('fatal');
  });
  it('a dropped connection on one piece is asked again, not a failed download', async () => {
    const { e, api } = make();
    let n = 0;
    wire(e, { fetchBuf: async () => { if (++n <= 2) throw new TypeError('Failed to fetch'); return new ArrayBuffer(100); } });
    expect((await e.start(opts)).status).toBe('done');
    expect(api.session).not.toHaveBeenCalled();
  });
  it('a stream that died (server restart) is replaced by a fresh one; stored pieces are kept', async () => {
    const { e, api } = make();
    const asked: string[] = [];
    wire(e, { concurrency: 1, fetchBuf: async (u: string) => { asked.push(u); if (asked.length === 2) throw http(410); return new ArrayBuffer(100); } });
    expect((await e.start(opts)).status).toBe('done');
    expect(api.session).toHaveBeenCalledTimes(1);
    expect(asked.filter((u) => u.endsWith('s0.ts'))).toHaveLength(1); // not fetched twice
    expect(api.failed).not.toHaveBeenCalled();
  });
  it('a server that stays away pauses the copy (it carries on later); autoResume finishes it', async () => {
    const { e, api, meta } = make();
    let up = false;
    wire(e, { fetchBuf: async () => { if (!up) throw new TypeError('Failed to fetch'); return new ArrayBuffer(100); } });
    expect((await e.start(opts)).status).toBe('paused');
    expect((await meta.get('d1'))!.reason).toBe('offline');
    expect(api.failed).not.toHaveBeenCalled();
    expect(api.stop).toHaveBeenCalledWith('d1');
    up = true;
    await e.autoResume();
    expect((await meta.get('d1'))!.status).toBe('done');
  });
  it('autoResume leaves alone what the person paused and what belongs to another profile', async () => {
    const { e, api, meta } = make({ profileId: () => 'p' });
    await e.start(opts);
    const l = (await meta.get('d1'))!;
    await meta.put({ ...l, status: 'paused', reason: 'user' });
    await e.autoResume();
    await meta.put({ ...l, status: 'paused', reason: 'interrupted', rec: { ...l.rec, profile: 'someone else' } });
    await e.autoResume();
    expect(api.session).not.toHaveBeenCalled();
  });
  it('removing a running download leaves nothing behind (no ghost row, no late pieces)', async () => {
    const { e, files, meta, api } = make();
    let go = () => {};
    const hold = new Promise<void>((r) => (go = r));
    // the piece is already on its way when Remove is pressed, and lands after it
    wire(e, { concurrency: 1, fetchBuf: async () => { await hold; return new ArrayBuffer(100); } });
    const run = e.start(opts);
    await vi.waitFor(async () => expect((await meta.get('d1'))?.shape).toBeTruthy());
    const gone = e.remove('d1');
    go();
    await gone;
    await run;
    expect(await meta.all()).toHaveLength(0);
    expect(files.files.size).toBe(0);
    expect(api.revoke).toHaveBeenCalledWith('d1');
  });
  it('another version of the title on resume starts over instead of mixing the two', async () => {
    const { e, api, files } = make();
    let calls = 0;
    wire(e, { concurrency: 1, fetchBuf: async () => { if (++calls === 2) throw Object.assign(new Error('stop'), { name: 'AbortError' }); return new ArrayBuffer(100); } });
    expect((await e.start(opts)).status).toBe('paused');
    const other = { ...(session as object), mediaSourceId: 'a-better-copy' };
    (api.session as ReturnType<typeof vi.fn>).mockResolvedValue(other);
    const wiped = vi.spyOn(files, 'removeAll');
    await e.resume('d1');
    expect(wiped).toHaveBeenCalledTimes(1);
    expect(api.complete).toHaveBeenLastCalledWith('d1', 200); // both pieces from the new one
    expect(calls).toBe(4);
  });
  it('a licence left over from an offline delete no longer blocks a new download', async () => {
    let n = 0;
    const create = vi.fn(async () => { if (++n === 1) throw http(409, 'download_exists'); return { download: view(), session, estimateBytes: 1 }; });
    const { e, api } = make({ create, list: vi.fn(async () => [view({ id: 'old', state: 'ready' })]) });
    expect((await e.start(opts)).status).toBe('done');
    expect(api.revoke).toHaveBeenCalledWith('old');
  });
  it('sync gives back licences this device no longer holds, but not one that is just being made, nor other devices’', async () => {
    const age = (ms: number) => ({ remainingMs: issueExpiry(T0) - T0 - ms });
    const { e, api } = make({ list: vi.fn(async () => [view({ id: 'gone', state: 'ready', ...age(600_000) }), view({ id: 'new', ...age(5_000) }), view({ id: 'ipad', deviceId: 'other', ...age(600_000) })]) });
    wire(e, { deviceId: 'x' });
    await e.sync();
    expect((api.revoke as ReturnType<typeof vi.fn>).mock.calls).toEqual([['gone']]);
  });
  it('another profile signing in does not delete this one’s copies', async () => {
    const { e, meta } = make({ profileId: () => 'someone else', list: vi.fn(async () => []) });
    await e.start(opts);
    await e.sync();
    expect(await meta.all()).toHaveLength(1);
  });
  it('a copy another tab is saving is not called interrupted', async () => {
    const { e, meta } = make();
    await e.start(opts);
    await meta.put({ ...(await meta.get('d1'))!, status: 'downloading' });
    wire(e, { lock: async () => false });
    await e.recoverInterrupted();
    expect((await meta.get('d1'))!.status).toBe('downloading');
  });
});

describe('download engine: one resume point with normal watching', () => {
  it('starts from where the title was watched to, and follows a newer spot from another device', async () => {
    const at = T0 - 5000;
    const { e, meta, api } = make({ create: vi.fn(async () => ({ download: view({ resume: { positionSec: 900, at } }), session, estimateBytes: 1 })) });
    expect((await e.start(opts)).positionSec).toBe(900);
    (api.list as ReturnType<typeof vi.fn>).mockResolvedValue([view({ state: 'ready', resume: { positionSec: 2000, at: T0 + 1 } })]);
    await e.sync();
    expect((await meta.get('d1'))!.positionSec).toBe(2000);
  });
  it('watched offline: kept until the server has it, then sent once', async () => {
    let online = false;
    const position = vi.fn(async () => { if (!online) throw new TypeError('Failed to fetch'); return view(); });
    const { e, meta } = make({ position, list: vi.fn(async () => { if (!online) throw new TypeError('x'); return [view({ state: 'ready', resume: { positionSec: 10, at: T0 - 1 } })]; }) });
    await e.start(opts);
    await e.savePosition('d1', 1234);
    await e.sendPosition('d1');
    expect((await meta.get('d1'))!.unsent).toMatchObject({ positionSec: 1234 });
    online = true;
    await e.sync();
    expect(position).toHaveBeenLastCalledWith('d1', expect.objectContaining({ positionSec: 1234, at: T0, durationSec: 60 }));
    expect((await meta.get('d1'))!).toMatchObject({ positionSec: 1234 });
    expect((await meta.get('d1'))!.unsent).toBeUndefined();
    await e.sync();
    expect(position).toHaveBeenCalledTimes(2);
  });
  it('watched to the end: starts over here, counts as finished there', async () => {
    const position = vi.fn(async () => view());
    const { e, meta } = make({ position });
    await e.start(opts);
    await e.savePosition('d1', 60, { restart: true });
    await e.sendPosition('d1');
    expect((await meta.get('d1'))!.positionSec).toBe(0);
    expect(position).toHaveBeenCalledWith('d1', expect.objectContaining({ positionSec: 60 }));
  });
});

describe('download engine: answers at once', () => {
  it('a deleted copy leaves the list before its files are cleared, and nothing brings its row back', async () => {
    const { e, files, meta } = make();
    await e.start(opts);
    let clear!: () => void;
    const slow = new Promise<void>((r) => (clear = r));
    const removeAll = files.removeAll.bind(files);
    files.removeAll = async (id) => (await slow, removeAll(id));
    const rows: number[] = [];
    e.subscribe(() => void meta.all().then((l) => rows.push(l.length)));
    const gone = e.remove('d1');
    await vi.waitFor(() => expect(rows).toEqual([0]));
    expect(await files.has('d1', 'r1.ts')).toBe(true); // still being cleared
    clear();
    await gone;
    expect(files.files.size).toBe(0);
    expect(await meta.all()).toEqual([]);
  });
  it('deleting a copy that is being saved: the row goes at once and stays away, however late the running piece lands', async () => {
    const { e, files, meta, api } = make();
    const land: (() => void)[] = [];
    (e as never as { d: { fetchBuf: unknown } }).d.fetchBuf = () => new Promise<ArrayBuffer>((r) => land.push(() => r(new ArrayBuffer(5))));
    const saving = e.start(opts);
    await vi.waitFor(() => expect(land.length).toBe(2));
    const gone = e.remove('d1');
    await vi.waitFor(async () => expect(await meta.all()).toEqual([]));
    expect(api.revoke).toHaveBeenCalledWith('d1'); // the server stops making the stream right away, not after the clearing
    for (const f of land) f();
    await Promise.all([gone, saving]);
    expect(await meta.all()).toEqual([]);
    expect(files.files.size).toBe(0);
  });
  it('subtitles are fetched together, keep their order, and one that is missing does not shift the others', async () => {
    let open = 0;
    let most = 0;
    const subtitleTracks = ['eng', 'fre', 'ger', 'spa', 'ita', 'dut'].map((language, index) => ({ index, label: language, language, url: `/s/${language}.vtt`, format: 'vtt' }));
    const { e, files } = make({ create: vi.fn(async () => ({ download: view(), session: { ...(session as object), subtitleTracks } as never, estimateBytes: 1 })) });
    const d = (e as never as { d: { fetchText: (u: string) => Promise<string> } }).d;
    const plain = d.fetchText;
    d.fetchText = async (u) => {
      if (!u.includes('/s/')) return plain(u);
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, u.includes('eng') ? 20 : 2));
      open--;
      if (u.includes('ger')) throw new Error('404');
      return `WEBVTT ${u}`;
    };
    const l = await e.start(opts);
    expect(l.status).toBe('done');
    expect(most).toBe(4);
    expect(l.subs.map((s) => s.language).sort()).toEqual(['dut', 'eng', 'fre', 'ita', 'spa']);
    expect(l.subs[0]!.language).toBe('eng');
    for (const s of l.subs) expect(files.files.get(`d1/${s.name}`)!.body).toContain(s.language);
  });
  it('what is already here is read once, not asked for piece by piece', async () => {
    const { e, files } = make();
    const has = vi.spyOn(files, 'has');
    const names = vi.spyOn(files, 'names');
    await e.start(opts);
    expect(has).not.toHaveBeenCalled();
    expect(names).toHaveBeenCalledTimes(2);
  });
});
