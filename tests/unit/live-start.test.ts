import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  headStartMs, LiveHistory, pickStartVariant, planRace, PrimeCache, raceCandidates, resolveCandidate, startSegmentUrls, WarmLimiter,
  type PlanItem, type ResolveDeps, type Resolved,
} from '../../server/src/live/livestart';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';

const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
hi/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160,CODECS="hvc1.2.4.L150,mp4a.40.2"
uhd/index.m3u8
`;
const media = (n: number, dur = 6, extra = '') =>
  ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:10', extra, ...Array.from({ length: n }, (_, i) => [`#EXTINF:${dur}.000,`, `s${10 + i}.ts`]).flat()].filter(Boolean).join('\n');

describe('pickStartVariant', () => {
  it('takes the best H.264 rendition, not the lowest, and not HEVC when H.264 exists', () => {
    expect(pickStartVariant(MASTER, 'https://o.example/m/master.m3u8')).toEqual({ url: 'https://o.example/m/hi/index.m3u8', bw: 4_500_000 });
  });
  it('falls back to HEVC when that is all there is, and to the lowest when everything exceeds the estimate', () => {
    const hevc = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="hvc1.1.6.L93"\na.m3u8\n';
    expect(pickStartVariant(hevc, 'https://o/x.m3u8')?.url).toBe('https://o/a.m3u8');
    const huge = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=30000000\nb.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=25000000\nc.m3u8\n';
    expect(pickStartVariant(huge, 'https://o/x.m3u8')?.url).toBe('https://o/c.m3u8');
  });
  it('is undefined for a media playlist', () => {
    expect(pickStartVariant(media(6), 'https://o/x.m3u8')).toBeUndefined();
  });
});

describe('startSegmentUrls (where hls.js starts: liveSyncDurationCount behind the edge)', () => {
  it('6 x 6 s window, sync 5: starts at the 2nd segment (30 s behind of 36 s), two segments', () => {
    expect(startSegmentUrls(media(6), 'https://o/p/index.m3u8', 5, 2)).toEqual(['https://o/p/s11.ts', 'https://o/p/s12.ts']);
  });
  it('a window not longer than the sync distance starts at its first segment', () => {
    expect(startSegmentUrls(media(4), 'https://o/p/index.m3u8', 5, 2)).toEqual(['https://o/p/s10.ts', 'https://o/p/s11.ts']);
  });
  it('never offers the newest entry of a longer playlist', () => {
    const urls = startSegmentUrls(media(10, 2), 'https://o/index.m3u8', 1, 5); // sync 1 x 6 s (target) = 3 segments of 2 s from the end
    expect(urls.at(-1)).toBe('https://o/s18.ts');
    expect(urls).not.toContain('https://o/s19.ts');
  });
  it('is empty for a master or an empty playlist', () => {
    expect(startSegmentUrls(MASTER, 'https://o/m.m3u8', 5)).toEqual([]);
    expect(startSegmentUrls('#EXTM3U\n', 'https://o/m.m3u8', 5)).toEqual([]);
  });
});

describe('headStartMs', () => {
  it('is the default with no history, scales with the last time, and is clamped', () => {
    expect(headStartMs(undefined)).toBe(2500);
    expect(headStartMs(1000)).toBe(2500);
    expect(headStartMs(4000)).toBe(5500);
    expect(headStartMs(30_000)).toBe(6500);
  });
});

describe('planRace', () => {
  const O = ['a', 'b', 'c', 'd'];
  it('no history: the best at once, the others one stagger apart after the head start; last gets the long timeout', () => {
    const p = planRace(O);
    expect(p.map((x) => [x.url, x.delayMs])).toEqual([['a', 0], ['b', 2500], ['c', 4500], ['d', 6500]]);
    expect(p.map((x) => x.timeoutMs)).toEqual([6000, 6000, 6000, 10_000]);
  });
  it('a lone candidate gets the long single timeout', () => {
    expect(planRace(['a'])[0]).toMatchObject({ delayMs: 0, timeoutMs: 15_000 });
  });
  it('remembered winner that is not the best: winner and best both start at once, rank kept', () => {
    const p = planRace(O, { winner: 'c', winnerMs: 1200 });
    expect(p.filter((x) => x.delayMs === 0).map((x) => x.url)).toEqual(['c', 'a']);
    expect(p.find((x) => x.url === 'c')!.rank).toBe(2);
    expect(p.find((x) => x.url === 'b')!.delayMs).toBe(2500);
  });
  it('remembered winner that is the best: only it starts at once', () => {
    const p = planRace(O, { winner: 'a', winnerMs: 800 });
    expect(p.filter((x) => x.delayMs === 0).map((x) => x.url)).toEqual(['a']);
  });
  it('a stream that failed lately is tried last, and a failed winner is ignored', () => {
    const p = planRace(O, { winner: 'b', failedRecently: (u) => u === 'a' || u === 'b' });
    expect(p.map((x) => x.url)).toEqual(['c', 'd', 'a', 'b']);
    expect(p[0]!.delayMs).toBe(0);
  });
  it('a last-resort stream never leads, even as the best one or the one that won last time (CNN with Cartoon Network\'s card, 23 Dec 2026)', () => {
    const p = planRace(O, { winner: 'a', winnerMs: 500, lastResort: (u) => u === 'a' });
    expect(p.map((x) => x.url)).toEqual(['b', 'c', 'd', 'a']);
    expect(p[0]).toMatchObject({ rank: 0, delayMs: 0 });
    expect(p[3]!.rank).toBe(3);
    expect(planRace(['a', 'b'], { lastResort: (u) => u === 'a' }).map((x) => [x.url, x.delayMs])).toEqual([['b', 0], ['a', 5000]]);
    expect(planRace(['a'], { lastResort: () => true })[0]).toMatchObject({ url: 'a', delayMs: 0 });
  });
  it('drops duplicates and nothing in -> nothing out', () => {
    expect(planRace(['a', 'a', 'b']).map((x) => x.url)).toEqual(['a', 'b']);
    expect(planRace([])).toEqual([]);
  });
});

describe('raceCandidates (fake timers)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const item = (url: string, rank: number, delayMs: number): PlanItem => ({ url, rank, delayMs, timeoutMs: 1000 });
  /** a fake candidate: answers after `ms` with full/partial/fail */
  const script = (m: Record<string, { ms: number; res: 'full' | 'fail' | 'part' }>, started: string[] = []) => async (p: PlanItem, signal: AbortSignal, partial: (v: string) => void) => {
    started.push(`${p.url}@${Date.now()}`);
    const s = m[p.url]!;
    await new Promise<void>((ok) => { const t = setTimeout(ok, s.ms); signal.addEventListener('abort', () => { clearTimeout(t); ok(); }); });
    if (signal.aborted || s.res === 'fail') return null;
    if (s.res === 'part') partial(p.url);
    return { value: p.url, full: s.res === 'full', ms: s.ms };
  };

  it('the last-resort stream takes over at once when the others fail, and not before', async () => {
    const lastResort = (u: string) => u === 'card';
    const dead = raceCandidates(planRace(['card', 'clean'], { lastResort }), script({ clean: { ms: 80, res: 'fail' }, card: { ms: 100, res: 'full' } }));
    await vi.advanceTimersByTimeAsync(300);
    expect((await dead)?.url).toBe('card');
    const started: string[] = [];
    const slow = raceCandidates(planRace(['card', 'clean'], { winner: 'card', lastResort }), script({ clean: { ms: 4000, res: 'full' }, card: { ms: 100, res: 'full' } }, started));
    await vi.advanceTimersByTimeAsync(4500);
    expect((await slow)?.url).toBe('clean');
    expect(started).toHaveLength(1);
  });
  it('the first full answer wins and the others are aborted', async () => {
    const started: string[] = [];
    const sig: AbortSignal[] = [];
    const run = script({ a: { ms: 300, res: 'full' }, b: { ms: 100, res: 'full' } }, started);
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 0)], (it, s, pa) => (sig.push(s), run(it, s, pa)), { graceMs: 1000 });
    await vi.advanceTimersByTimeAsync(100); // b done first, but a (better) is still running: grace
    await vi.advanceTimersByTimeAsync(200); // a finishes inside the grace
    const w = await p;
    expect(w).toMatchObject({ url: 'a', full: true });
  });
  it('quality first, but only within the grace: a worse stream wins when the better one is too slow', async () => {
    const run = script({ a: { ms: 5000, res: 'full' }, b: { ms: 100, res: 'full' } });
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 0)], run, { graceMs: 1000 });
    await vi.advanceTimersByTimeAsync(1200);
    expect(await p).toMatchObject({ url: 'b' });
  });
  it('a better stream whose playlist already answered gets the longer grace (it is alive), one that is silent only the short one, one silent for long not at all', async () => {
    const mk = (answerFirst: boolean) => async (p: PlanItem, signal: AbortSignal, partial: (v: string) => void) => {
      if (p.url === 'a') {
        if (answerFirst) partial('a-playlist');
        await new Promise<void>((ok) => signal.addEventListener('abort', () => ok()));
        return null;
      }
      await new Promise<void>((ok) => setTimeout(ok, 100));
      return { value: 'b', full: true, ms: 100 };
    };
    const settled = async (p: Promise<unknown>, ms: number) => {
      let done = false;
      void p.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(ms);
      return done;
    };
    const silent = raceCandidates([item('a', 0, 0), item('b', 1, 0)], mk(false), { graceMs: 1000, graceAnsweredMs: 2000 });
    expect(await settled(silent, 1099)).toBe(false);
    expect(await settled(silent, 1)).toBe(true);
    const mute = raceCandidates([item('a', 0, 0), item('b', 1, 1600)], mk(false), { graceMs: 1000, graceAnsweredMs: 2000, silentGiveUpMs: 1500 });
    expect(await settled(mute, 1699)).toBe(false);
    expect(await settled(mute, 1)).toBe(true); // b finished at 1.7 s; a had been silent for 1.7 s: no grace
    const alive = raceCandidates([item('a', 0, 0), item('b', 1, 0)], mk(true), { graceMs: 1000, graceAnsweredMs: 2000 });
    expect(await settled(alive, 2099)).toBe(false);
    expect(await settled(alive, 1)).toBe(true);
    expect(await alive).toMatchObject({ url: 'b' });
  });
  it('a worse stream is returned at once when no better one is running', async () => {
    const run = script({ a: { ms: 100, res: 'fail' }, b: { ms: 100, res: 'full' } });
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 4000)], run);
    await vi.advanceTimersByTimeAsync(250);
    expect(await p).toMatchObject({ url: 'b' });
  });
  it('fail-fast: a dead first stream starts the next at once, not after the stagger', async () => {
    const started: string[] = [];
    const t0 = Date.now();
    const run = script({ a: { ms: 80, res: 'fail' }, b: { ms: 120, res: 'full' } }, started);
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 3500)], run);
    await vi.advanceTimersByTimeAsync(80);
    expect(started).toEqual([`a@${t0}`, `b@${t0 + 80}`]);
    await vi.advanceTimersByTimeAsync(120);
    expect(await p).toMatchObject({ url: 'b' });
    expect(Date.now() - t0).toBe(200);
  });
  it('a hanging first stream: the next joins at its delay', async () => {
    const started: string[] = [];
    const t0 = Date.now();
    const run = script({ a: { ms: 60_000, res: 'full' }, b: { ms: 100, res: 'full' } }, started);
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 3500)], run, { graceMs: 500 });
    await vi.advanceTimersByTimeAsync(3600);
    expect(started[1]).toBe(`b@${t0 + 3500}`);
    await vi.advanceTimersByTimeAsync(600);
    expect(await p).toMatchObject({ url: 'b' });
  });
  it('a candidate whose playlist answered but not its segment is a fallback, used when nothing better arrives by the deadline', async () => {
    const run = script({ a: { ms: 60_000, res: 'part' } });
    const run2 = async (p: PlanItem, s: AbortSignal, pa: (v: string) => void) => { pa('playlist-only'); return run(p, s, pa); };
    const p = raceCandidates([item('a', 0, 0)], run2, { deadlineMs: 12_000 });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await p).toMatchObject({ url: 'a', full: false, value: 'playlist-only' });
  });
  it('everything fails: undefined, onFail called for each', async () => {
    const failed: string[] = [];
    const run = script({ a: { ms: 10, res: 'fail' }, b: { ms: 10, res: 'fail' } });
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 3000)], run, { onFail: (u) => failed.push(u) });
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toBeUndefined();
    expect(failed).toEqual(['a', 'b']);
  });
  it('a stream still silent when the race ends is reported as abandoned (with how long it ran and that it never answered)', async () => {
    const ab: [string, number, boolean][] = [];
    const run = script({ a: { ms: 60_000, res: 'full' }, b: { ms: 100, res: 'full' } });
    const p = raceCandidates([item('a', 0, 0), item('b', 1, 3500)], run, { graceMs: 200, onAbandon: (u, ms, ans) => ab.push([u, ms, ans]) });
    await vi.advanceTimersByTimeAsync(4000);
    await p;
    expect(ab).toEqual([['a', 3600, false]]);
  });
  it('an empty plan resolves undefined', async () => {
    expect(await raceCandidates([], async () => null)).toBeUndefined();
  });
});

describe('LiveHistory', () => {
  it('remembers the winner, forgets it after the ttl, and persists across a restart', () => {
    let disk = '';
    let t = 1_000;
    const io = { read: () => disk || undefined, write: (s: string) => void (disk = s) };
    const h = new LiveHistory(io, () => t, 3600_000);
    h.noteWin('  CNN ', 'https://a/x.m3u8', 1234.6);
    h.noteFail('https://b/y.m3u8');
    h.flush();
    const h2 = new LiveHistory(io, () => t, 3600_000);
    expect(h2.winner('cnn')).toMatchObject({ url: 'https://a/x.m3u8', ms: 1235 });
    expect(h2.failedRecently('https://b/y.m3u8')).toBe(true);
    t += 3600_001;
    expect(h2.winner('cnn')).toBeUndefined();
    expect(h2.failedRecently('https://b/y.m3u8')).toBe(false);
  });
  it('a win clears that url\'s failure, and an unreadable file starts empty', () => {
    const h = new LiveHistory({ read: () => '{nope', write: () => undefined });
    h.noteFail('u');
    expect(h.failedRecently('u')).toBe(true);
    h.noteWin('x', 'u', 10);
    expect(h.failedRecently('u')).toBe(false);
  });
  it('startSafe: only a channel whose best rendition was slow to its first segment last time starts low', () => {
    const h = new LiveHistory();
    expect(h.startSafe('x')).toBe(false); // unknown channel: start on the best
    h.noteWin('x', 'u', 900, 600);
    expect(h.startSafe('x')).toBe(false);
    h.noteWin('x', 'u', 4000, 3200);
    expect(h.startSafe('x')).toBe(true);
    h.noteWin('y', 'u', 4000); // no segment time recorded (a shallow answer)
    expect(h.startSafe('y')).toBe(false);
  });
  it('flush writes nothing when nothing changed', () => {
    const write = vi.fn();
    const h = new LiveHistory({ read: () => undefined, write });
    h.flush();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('LiveHistory: the rendition address asked for beside the main playlist', () => {
  it('is known after one start, kept per bandwidth cap and across a restart, and forgotten after two weeks', () => {
    let disk = '';
    let t = 1_000;
    const io = { read: () => disk || undefined, write: (s: string) => void (disk = s) };
    const h = new LiveHistory(io, () => t);
    expect(h.hint('m')).toBeUndefined();
    h.noteVariant('m', 'hi');
    h.noteVariant('m', 'lo', 2_000_000);
    h.flush();
    const h2 = new LiveHistory(io, () => t);
    expect([h2.hint('m'), h2.hint('m', 2_000_000)]).toEqual(['hi', 'lo']);
    t += 15 * 24 * 3600_000;
    expect(h2.hint('m')).toBeUndefined();
  });
  it('an address that changes every time (a session token) is not guessed, until it stays the same', () => {
    const h = new LiveHistory();
    h.noteVariant('m', 'v?sid=1');
    h.noteVariant('m', 'v?sid=2');
    expect(h.hint('m')).toBeUndefined();
    h.noteVariant('m', 'v?sid=2');
    expect(h.hint('m')).toBe('v?sid=2');
  });
});

describe('resolveCandidate with a remembered rendition', () => {
  const M = 'https://o.example/m/master.m3u8';
  const HI = 'https://o.example/m/hi/index.m3u8';
  const run = (hint: string | undefined, slow: Record<string, number>, answers: Record<string, string | null> = {}) => {
    const log: string[] = [];
    const d: ResolveDeps = {
      now: () => Date.now(),
      fetchText: (url, _ms, signal) => new Promise((res) => {
        log.push(url);
        const t = setTimeout(() => { const a = url in answers ? answers[url]! : url === M ? MASTER : media(6); res(a === null ? null : { text: a, url }); }, slow[url] ?? 0);
        signal.addEventListener('abort', () => { clearTimeout(t); log.push(`abort ${url}`); res(null); }, { once: true });
      }),
      fetchSegment: async (url) => { log.push(url); await new Promise((r) => setTimeout(r, 100)); return true; },
    };
    return resolveCandidate(M, d, { deep: true, take: 1, playlistMs: 5000, signal: new AbortController().signal, hint }).then((r) => ({ r, log }));
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const go = async <T>(p: Promise<T>): Promise<T> => { await vi.advanceTimersByTimeAsync(10_000); return p; };

  it('asks for both lists at once: the wait is the longer one, not the sum', async () => {
    const slow = { [M]: 500, [HI]: 300 };
    const plain = await go(run(undefined, slow));
    const hinted = await go(run(HI, slow));
    expect(plain.r!.ms.total).toBe(900);
    expect(hinted.r!.ms.total).toBeLessThanOrEqual(600);
    expect(hinted.r!.full).toBe(true);
    expect(hinted.r!.variant).toEqual(plain.r!.variant);
    expect(hinted.r!.segUrl).toBe(plain.r!.segUrl);
    expect(hinted.log.filter((x) => x === HI)).toHaveLength(1);
  });
  it('the main playlist decides: another rendition now, and the early request is dropped', async () => {
    const old = 'https://o.example/m/old/index.m3u8';
    const x = await go(run(old, { [M]: 100, [old]: 3000 }));
    expect(x.r!.variant!.url).toBe(HI);
    expect(x.log).toContain(`abort ${old}`);
    expect(x.r!.ms.total).toBeLessThanOrEqual(210);
  });
  it('a remembered address that no longer answers is asked for again after the main playlist', async () => {
    let n = 0;
    const answers = new Proxy({} as Record<string, string | null>, { has: (_t, k) => k === HI, get: (_t, k) => (k === HI ? (n++ ? media(6) : null) : undefined) });
    const x = await go(run(HI, { [M]: 100 }, answers));
    expect(x.r!.full).toBe(true);
    expect(x.log.filter((u) => u === HI)).toHaveLength(2);
  });
  it('a dead main playlist drops the early request too', async () => {
    const x = await go(run(HI, { [HI]: 3000 }, { [M]: null }));
    expect(x.r).toBeNull();
    expect(x.log).toContain(`abort ${HI}`);
  });
});

describe('PrimeCache', () => {
  const r = (full = true): Resolved => ({ candidate: 'https://o/m.m3u8', raw: MASTER, finalUrl: 'https://o/m.m3u8', variant: { url: 'https://o/hi/index.m3u8', raw: media(6), finalUrl: 'https://o/hi/index.m3u8' }, full, ms: { playlist: 1, variant: 1, segment: 1, total: 3 } });
  it('hands a primed channel out once and only while fresh; keeps the variant for the player\'s next request', () => {
    let t = 0;
    const c = new PrimeCache(() => t, 10_000);
    c.put(r());
    expect(c.hasMain('https://o/m.m3u8')).toBe(true);
    expect(c.takeMain('https://o/m.m3u8')).toBeDefined();
    expect(c.takeMain('https://o/m.m3u8')).toBeUndefined();
    expect(c.takeVariant('https://o/hi/index.m3u8')?.raw).toContain('#EXTINF');
    expect(c.takeVariant('https://o/hi/index.m3u8')).toBeUndefined();
    c.put(r());
    t += 10_001;
    expect(c.takeMain('https://o/m.m3u8')).toBeUndefined();
  });
  it('an entry never outlives ~40 % of what its playlist covers (the start segment must still be in the origin window), and a longer ttl is honoured below that', () => {
    let t = 0;
    const short = (): Resolved => ({ ...r(), variant: { url: 'https://o/hi/index.m3u8', raw: media(4, 3), finalUrl: 'https://o/hi/index.m3u8' } }); // 12 s window -> 6 s (floor)
    const c = new PrimeCache(() => t, 10_000);
    c.put(short());
    t += 6_100;
    expect(c.takeMain('https://o/m.m3u8')).toBeUndefined();
    const long = (): Resolved => ({ ...r(), variant: { url: 'https://o/hi/index.m3u8', raw: media(10, 6), finalUrl: 'https://o/hi/index.m3u8' } }); // 60 s window -> 24 s
    t = 0;
    c.put(long(), 30_000);
    t += 23_000;
    expect(c.hasMain('https://o/m.m3u8')).toBe(true);
    t += 2_000;
    expect(c.hasMain('https://o/m.m3u8')).toBe(false);
    t = 0;
    c.put(long()); // the cache default (10 s) still applies when no longer ttl is given
    t += 10_500;
    expect(c.hasMain('https://o/m.m3u8')).toBe(false);
  });
  it('does not keep an incomplete resolution', () => {
    const c = new PrimeCache();
    c.put(r(false));
    expect(c.hasMain('https://o/m.m3u8')).toBe(false);
  });
});

describe('WarmLimiter', () => {
  it('one at a time, a minimum gap, a per-minute budget, a cooldown per channel', () => {
    let t = 0;
    const w = new WarmLimiter({ minGapMs: 1500, perMinute: 3, maxConcurrent: 1, cooldownMs: 8000 }, () => t);
    expect(w.tryAcquire('A')).toBe('ok');
    expect(w.tryAcquire('B')).toBe('busy');
    w.release();
    expect(w.tryAcquire('B')).toBe('gap');
    t += 1600;
    expect(w.tryAcquire('a')).toBe('cooldown');
    expect(w.tryAcquire('B')).toBe('ok');
    w.release();
    t += 1600;
    expect(w.tryAcquire('C')).toBe('ok');
    w.release();
    t += 1600;
    expect(w.tryAcquire('D')).toBe('budget');
    t += 60_000;
    expect(w.tryAcquire('D')).toBe('ok');
  });
});

describe('resolveCandidate against a fake origin', () => {
  let origin: FakeOrigin;
  beforeEach(async () => {
    origin = await startFakeHlsOrigin({
      ladder: { ladder: [800_000, 4_500_000], segDur: 4, windowSegs: 6 },
      flat: { segDur: 4, windowSegs: 6 },
      dead: { mode: 'dead404' },
      stuck: { ladder: [4_500_000], mode: 'segHang' },
      junk: { mode: 'badBody' },
    } as never);
  });
  afterEach(async () => void (await origin.close()));
  const deps = (seen: string[] = []): ResolveDeps => ({
    fetchText: async (u, ms, signal) => {
      try {
        const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) });
        return r.ok ? { text: await r.text(), url: r.url } : null;
      } catch { return null; }
    },
    fetchSegment: async (u, ms, signal) => {
      seen.push(u);
      try { const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) }); return r.ok && (await r.arrayBuffer()).byteLength > 0; } catch { return false; }
    },
    now: () => Date.now(),
  });
  const ctl = () => new AbortController().signal;

  it('master -> best rendition -> start segment, all answered', async () => {
    const seen: string[] = [];
    const r = await resolveCandidate(`${origin.url}/ladder/master.m3u8`, deps(seen), { deep: true, playlistMs: 2000, signal: ctl() });
    expect(r?.full).toBe(true);
    expect(r?.variant?.url).toBe(`${origin.url}/ladder/v1/index.m3u8`); // the 4.5 Mbit rung (index 1), not the 0.8 one
    expect(seen[0]).toMatch(/\/ladder\/v1\/seg\d+\.ts$/);
    expect(r?.ms.total).toBeGreaterThanOrEqual(0);
  });
  it('a media-only stream resolves its first segment too', async () => {
    const r = await resolveCandidate(`${origin.url}/flat/index.m3u8`, deps(), { deep: true, playlistMs: 2000, signal: ctl() });
    expect(r).toMatchObject({ full: true });
    expect(r?.variant).toBeUndefined();
    expect(r?.segUrl).toMatch(/\/flat\/seg\d+\.ts$/);
  });
  it('shallow mode only checks the playlist', async () => {
    const seen: string[] = [];
    const r = await resolveCandidate(`${origin.url}/ladder/master.m3u8`, deps(seen), { deep: false, playlistMs: 2000, signal: ctl() });
    expect(r?.full).toBe(true);
    expect(seen).toEqual([]);
  });
  it('a 404 or a non-playlist body is a failed candidate', async () => {
    expect(await resolveCandidate(`${origin.url}/dead/index.m3u8`, deps(), { deep: true, playlistMs: 2000, signal: ctl() })).toBeNull();
    expect(await resolveCandidate(`${origin.url}/junk/index.m3u8`, deps(), { deep: true, playlistMs: 2000, signal: ctl() })).toBeNull();
  });
  it('playlists answer but the segment never does: a fallback (full false) with the playlist, after the segment timeout', async () => {
    const partial = vi.fn();
    const t0 = Date.now();
    const r = await resolveCandidate(`${origin.url}/stuck/master.m3u8`, deps(), { deep: true, playlistMs: 2000, segmentMs: 300, signal: ctl(), onPlaylist: partial });
    expect(r).toMatchObject({ full: false });
    expect(r?.raw).toContain('#EXT-X-STREAM-INF');
    expect(partial).toHaveBeenCalledTimes(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(280);
  });
  it('an abort ends the candidate', async () => {
    const ac = new AbortController();
    origin.set('slow', { latencyMs: 2000 });
    const p = resolveCandidate(`${origin.url}/slow/index.m3u8`, deps(), { deep: true, playlistMs: 5000, signal: ac.signal });
    setTimeout(() => ac.abort(), 50);
    expect(await p).toBeNull();
  });
});

describe('race + resolve end to end on a fake origin (real timers, short delays)', () => {
  let origin: FakeOrigin;
  afterEach(async () => void (await origin.close()));
  const mk = (): ResolveDeps => ({
    fetchText: async (u, ms, signal) => { try { const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) }); return r.ok ? { text: await r.text(), url: r.url } : null; } catch { return null; } },
    fetchSegment: async (u, ms, signal) => { try { const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) }); return r.ok && (await r.arrayBuffer()).byteLength > 0; } catch { return false; } },
    now: () => Date.now(),
  });
  it('best stream hangs: the second answers after the head start; the dead stream between them is skipped at once', async () => {
    origin = await startFakeHlsOrigin({ best: { mode: 'hang' }, gone: { mode: 'dead404' }, ok: { latencyMs: 20 } } as never);
    const order = ['best', 'gone', 'ok'].map((n) => `${origin.url}/${n}/index.m3u8`);
    const plan = planRace(order, { defaultBudgetMs: 300, staggerMs: 100 });
    const t0 = Date.now();
    const w = await raceCandidates(plan, async (p, signal, partial) => {
      const s = Date.now();
      const r = await resolveCandidate(p.url, mk(), { deep: true, playlistMs: 1500, segmentMs: 1500, signal, onPlaylist: partial });
      return r ? { value: r, full: r.full, ms: Date.now() - s } : null;
    }, { graceMs: 100 });
    expect(w?.url).toBe(order[2]);
    expect(w?.full).toBe(true);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
