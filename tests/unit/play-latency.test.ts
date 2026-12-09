import { beforeEach, describe, expect, it } from 'vitest';
import { IndexerKeeper } from '../../server/src/pipeline/indexer-keeper';
import { SharedIndexerBudget, resetSharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { pipelineStats } from '../../server/src/pipeline/pipeline-stats';
import { PlaybackInfoCache } from '../../server/src/playback/headstore';
import { isSegmentRequest, multiAudioGate, retargetInfo, retargetTranscodeUrl, segmentAt, setQueryParam, TranscodePrestarter } from '../../server/src/playback/play-latency';
import { Researcher, type ResearchConfig } from '../../server/src/pipeline/research';
import { Warmer, warmConfigFromEnv } from '../../server/src/playback/warm';

const T0 = 1_000_000;
beforeEach(() => resetSharedIndexerBudget(new SharedIndexerBudget({ now: () => T0 })));

describe('transcode URL retargeting', () => {
  const url = '/videos/abc/master.m3u8?DeviceId=d&MediaSourceId=m&PlaySessionId=old&api_key=k&StartTimeTicks=600000000&SegmentContainer=mp4';
  it('sets and removes parameters case-insensitively', () => {
    expect(setQueryParam('/a?x=1&Y=2', 'y', 3)).toBe('/a?x=1&y=3');
    expect(setQueryParam('/a?x=1', 'x', undefined)).toBe('/a');
  });
  it('swaps the session id; an HLS URL never carries StartTimeTicks (Jellyfin 400s every segment of one that does)', () => {
    const u = retargetTranscodeUrl(url, { playSessionId: 'new', startSec: 90 });
    expect(u).toContain('PlaySessionId=new');
    expect(u).not.toContain('PlaySessionId=old');
    expect(u).not.toContain('StartTimeTicks');
    expect(u).toContain('SegmentContainer=mp4');
    expect(retargetTranscodeUrl(url, { startSec: 0 })).not.toContain('StartTimeTicks');
    expect(retargetTranscodeUrl(url, { playSessionId: 'x' })).not.toContain('StartTimeTicks');
  });
  it('a progressive transcode URL takes the start position; start 0 drops it', () => {
    const prog = '/videos/abc/stream.mp4?DeviceId=d&PlaySessionId=old&StartTimeTicks=600000000';
    expect(retargetTranscodeUrl(prog, { startSec: 90 })).toContain('StartTimeTicks=900000000');
    expect(retargetTranscodeUrl(prog, { startSec: 0 })).not.toContain('StartTimeTicks');
  });
  it('retargetInfo copies: the cached answer is not touched', () => {
    const cached = { PlaySessionId: 'old', MediaSources: [{ Id: 'm', TranscodingUrl: url }] };
    const r = retargetInfo(cached, { playSessionId: 'new', startSec: 5 });
    expect(r.PlaySessionId).toBe('new');
    expect(r.MediaSources[0]!.TranscodingUrl).toMatch(/PlaySessionId=new(&|$)/);
    expect(cached.MediaSources[0]!.TranscodingUrl).toBe(url);
    expect(cached.PlaySessionId).toBe('old');
  });
  it('the HLS cache hits within its ttl and a different key (caps / audio track) misses', () => {
    let t = 0;
    const c = new PlaybackInfoCache<{ v: number }>(240_000, 10, () => t);
    c.set('u:i:s:caps1:2:-1::0', { v: 1 });
    expect(c.get('u:i:s:caps1:2:-1::0')).toEqual({ v: 1 });
    expect(c.get('u:i:s:caps1:3:-1::0')).toBeUndefined();
    expect(c.get('u:i:s:caps2:2:-1::0')).toBeUndefined();
    t = 241_000;
    expect(c.get('u:i:s:caps1:2:-1::0')).toBeUndefined();
    c.set('u:i:s:caps1:2:-1::0', { v: 2 });
    c.invalidate('u:i:');
    expect(c.size).toBe(0);
  });
});

describe('multiAudioGate', () => {
  const ok = { protocol: 'hls' as const, isLive: false, preview: false, transcodingUrl: '/v/master.m3u8?SegmentContainer=mp4', path: '/media/x.mkv', audioTracks: 2 };
  it('names the first reason the sidecar path is off, null when it can be used', () => {
    expect(multiAudioGate(ok)).toBeNull();
    expect(multiAudioGate({ ...ok, audioTracks: 1 })).toBe('single-audio');
    expect(multiAudioGate({ ...ok, env: 'off' })).toBe('env-off');
    expect(multiAudioGate({ ...ok, clientClass: 'tizen' })).toBe('tizen');
    expect(multiAudioGate({ ...ok, protocol: 'direct' })).toBe('direct');
    expect(multiAudioGate({ ...ok, transcodingUrl: '/v/master.m3u8?SegmentContainer=ts' })).toBe('not-fmp4');
    expect(multiAudioGate({ ...ok, path: undefined })).toBe('no-path');
    expect(multiAudioGate({ ...ok, preview: true })).toBe('preview');
    expect(multiAudioGate({ ...ok, isLive: true })).toBe('live');
  });
});

describe('TranscodePrestarter', () => {
  const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?PlaySessionId=P&api_key=k\n';
  const MAIN = '#EXTM3U\n#EXT-X-MAP:URI="hls1/main/-1.mp4?runtimeTicks=0"\n#EXTINF:6,\nhls1/main/0.mp4?runtimeTicks=0&actualSegmentLengthTicks=60000000\n';
  function fakeJf(opts: { fail?: boolean; onMaster?: () => void; main?: string } = {}) {
    const calls: string[] = [];
    const auth: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${u.pathname}`);
      auth.push(String((init?.headers as Record<string, string>)?.Authorization));
      if (opts.fail) return new Response('no', { status: 500 });
      if (u.pathname.endsWith('master.m3u8')) {
        opts.onMaster?.();
        return new Response(MASTER);
      }
      if (u.pathname.endsWith('main.m3u8')) return new Response(opts.main ?? MAIN);
      return new Response('bytes');
    }) as unknown as typeof fetch;
    return { calls, auth, fetchImpl };
  }
  const mk = (f: ReturnType<typeof fakeJf>) => new TranscodePrestarter({ fetchImpl: f.fetchImpl, baseUrl: 'http://jf:8096/', authHeader: (t) => `MB ${t}` });

  it('fetches master, main, init and segment 0 with the same session, using the user token', async () => {
    const f = fakeJf();
    const p = mk(f);
    const r = p.start('P', '/videos/abc/master.m3u8?PlaySessionId=P&StartTimeTicks=5', 'tok');
    expect(r.outcome).toBe('started');
    expect(await r.done).toBe('started');
    expect(f.calls).toEqual(['/videos/abc/master.m3u8', '/videos/abc/main.m3u8', '/videos/abc/hls1/main/-1.mp4', '/videos/abc/hls1/main/0.mp4']);
    expect(new Set(f.auth)).toEqual(new Set(['MB tok']));
  });
  it('a resume starts ffmpeg at the resume point: only the segment holding it, no init and no segment 0 (9 Dec, Spider-Man at 1:34)', async () => {
    const segs = Array.from({ length: 2000 }, (_, i) => `#EXTINF:3,\nhls1/main/${i}.mp4?runtimeTicks=${i * 30_000_000}`).join('\n');
    const f = fakeJf({ main: `#EXTM3U\n#EXT-X-MAP:URI="hls1/main/-1.mp4"\n${segs}\n` });
    const r = mk(f).start('P', '/videos/abc/master.m3u8?PlaySessionId=P', 'tok', 5642.6);
    expect(await r.done).toBe('started');
    expect(f.calls).toEqual(['/videos/abc/master.m3u8', '/videos/abc/main.m3u8', '/videos/abc/hls1/main/1880.mp4']);
  });
  it('a resume holds the player\'s init request until the resume segment was asked for; the init request does not stop the prestart', async () => {
    const segs = Array.from({ length: 100 }, (_, i) => `#EXTINF:3,\nhls1/main/${i}.mp4`).join('\n');
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = fakeJf({ main: `#EXTM3U\n#EXT-X-MAP:URI="hls1/main/-1.mp4"\n${segs}\n`, onMaster: () => undefined });
    const slow = (async (url: string, init?: RequestInit) => { if (new URL(url).pathname.endsWith('main.m3u8')) await gate; return f.fetchImpl(url, init); }) as unknown as typeof fetch;
    const p = new TranscodePrestarter({ fetchImpl: slow, baseUrl: 'http://jf:8096/', authHeader: (t) => `MB ${t}` });
    const r = p.start('P', '/videos/abc/master.m3u8?PlaySessionId=P', 'tok', 120);
    p.noteClient('P', '/videos/abc/hls1/main/-1.mp4');
    let held = true;
    const hold = p.holdInit('P', '/videos/abc/hls1/main/-1.mp4', 5_000).then(() => { held = false; });
    await new Promise((x) => setTimeout(x, 30));
    expect(held).toBe(true);
    release();
    expect(await r.done).toBe('started');
    await hold;
    expect(f.calls).toContain('/videos/abc/hls1/main/40.mp4');
    // a start-from-0 play and a non-init path are never held
    const t0 = Date.now();
    await p.holdInit('P', '/videos/abc/hls1/main/41.mp4', 5_000);
    const q = mk(fakeJf());
    q.start('Q', '/videos/abc/master.m3u8', 't');
    await q.holdInit('Q', '/videos/abc/hls1/main/-1.mp4', 5_000);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });
  it('segmentAt: the segment whose time range holds the point; 0 for the start; the last one past the end', () => {
    const pl = '#EXTM3U\n#EXTINF:3,\na0\n#EXTINF:3,\na1\n#EXTINF:2.5,\na2\n';
    expect(segmentAt(pl, 0)).toEqual({ uri: 'a0', index: 0 });
    expect(segmentAt(pl, 2.9)).toEqual({ uri: 'a0', index: 0 });
    expect(segmentAt(pl, 3)).toEqual({ uri: 'a1', index: 1 });
    expect(segmentAt(pl, 7)).toEqual({ uri: 'a2', index: 2 });
    expect(segmentAt(pl, 99)).toEqual({ uri: 'a2', index: 2 });
    expect(segmentAt('#EXTM3U\n', 5)).toBeUndefined();
  });
  it('one prestart per PlaySessionId', async () => {
    const f = fakeJf();
    const p = mk(f);
    const a = p.start('P', '/videos/abc/master.m3u8', 't');
    expect(p.start('P', '/videos/abc/master.m3u8', 't').outcome).toBe('duplicate');
    await a.done;
    expect(p.start('P', '/videos/abc/master.m3u8', 't').outcome).toBe('duplicate');
    expect(f.calls.filter((c) => c.endsWith('master.m3u8'))).toHaveLength(1);
  });
  it('stands down when the client requested media first', async () => {
    const f = fakeJf();
    const p = mk(f);
    p.noteClient('P', '/videos/abc/hls1/main/0.mp4');
    expect(p.start('P', '/videos/abc/master.m3u8', 't').outcome).toBe('client-first');
    expect(f.calls).toEqual([]);
    // a playlist request alone does not count; a segment during the prestart stops it before the media fetches
    const p2 = mk(fakeJf({ onMaster: () => undefined }));
    p2.noteClient('Q', '/videos/abc/main.m3u8');
    expect(p2.start('Q', '/videos/abc/master.m3u8', 't').outcome).toBe('started');
    expect(isSegmentRequest('/videos/abc/main.m3u8')).toBe(false);
    expect(isSegmentRequest('/videos/abc/hls1/main/3.mp4')).toBe(true);
    const f3 = fakeJf({ onMaster: () => p3.noteClient('R', '/videos/abc/hls1/main/0.mp4') });
    const p3 = mk(f3);
    expect(await p3.start('R', '/videos/abc/master.m3u8', 't').done).toBe('client-first');
    expect(f3.calls.some((c) => c.endsWith('.mp4'))).toBe(false);
  });
  it('swallows errors', async () => {
    const p = mk(fakeJf({ fail: true }));
    expect(await p.start('P', '/videos/abc/master.m3u8', 't').done).toBe('failed');
    expect(p.stats.failed).toBe(1);
  });
});

describe('Warmer.rename', () => {
  it('moves a job to the real PlaySessionId', async () => {
    const w = new Warmer({ ...warmConfigFromEnv({} as NodeJS.ProcessEnv), roots: [] } as never, { read: async () => 0 });
    const st = await w.start('pre-1', { path: '/x/y.mkv', sizeBytes: 1000, durationSec: 100, startSec: 0, avgMbps: 5 } as never);
    expect(st.id).toBe('pre-1');
    expect(w.rename('pre-1', 'PS')).toBe(true);
    expect(w.status('pre-1')).toBeUndefined();
    expect(w.status('PS')?.id).toBe('PS');
    expect(w.rename('nope', 'x')).toBe(false);
    w.stopAll();
  });
});

describe('research and keeper draw on the shared indexer budget', () => {
  const rcfg: ResearchConfig = { radarr: { url: 'http://r', apiKey: 'k' }, minGapMs: 600_000, maxTries: 3, windowMs: 86_400_000 };
  const radarr = () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      calls.push(`${init?.method ?? 'GET'} ${u.pathname}`);
      const j = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
      if (u.pathname === '/api/v3/indexer') return j([{ protocol: 'usenet', enableAutomaticSearch: true }]);
      if (u.pathname === '/api/v3/queue') return j({ records: [] });
      if (u.pathname === '/api/v3/movie') return j([{ id: 7, monitored: true, hasFile: false }]);
      return j([]);
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };
  it('research: one budget request per search; a refusal is "budget-deferred" and spends no try', async () => {
    const budget = new SharedIndexerBudget({ now: () => T0, config: () => ({ total: 100, consumers: { user: { priority: 0, reserve: 0, cap: 100 }, research: { priority: 1, reserve: 0, cap: 1 }, heal: { priority: 1, reserve: 0, cap: 10 }, prober: { priority: 2, reserve: 0, cap: 10 }, audit: { priority: 2, reserve: 0, cap: 10 }, keeper: { priority: 2, reserve: 0, cap: 10 }, findable: { priority: 3, reserve: 0, cap: 10 } } }) });
    const f = radarr();
    let t = T0;
    const r = new Researcher(rcfg, f.fetchImpl, () => t, undefined, budget);
    expect(await r.movie(5)).toBe('searched');
    expect(budget.stats().byConsumer.research).toBe(1);
    t += 700_000;
    expect(await r.movie(5)).toBe('budget-deferred');
    expect(f.calls.filter((c) => c.startsWith('POST /api/v3/command'))).toHaveLength(1);
    expect(r.peek('movie:5')).toBe('ok'); // the refused try was not spent
    expect(r.skippedKeys()).toContain('movie:5'); // retried by resume() once there is budget
  });
  it('keeper: an indexer the budget refuses is skipped this pass (not tested, spacing untouched)', async () => {
    const budget = new SharedIndexerBudget({ now: () => T0, config: () => ({ total: 100, consumers: { user: { priority: 0, reserve: 0, cap: 100 }, research: { priority: 1, reserve: 0, cap: 10 }, heal: { priority: 1, reserve: 0, cap: 10 }, prober: { priority: 2, reserve: 0, cap: 10 }, audit: { priority: 2, reserve: 0, cap: 10 }, keeper: { priority: 2, reserve: 0, cap: 1 }, findable: { priority: 3, reserve: 0, cap: 10 } } }) });
    const tests: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
      if (path === '/api/v3/health') return json([{ source: 'IndexerSearchCheck', type: 'warning', message: 'All search-capable indexers are temporarily unavailable' }]);
      if (path === '/api/v3/indexer') return json([{ id: 1, name: 'Zed1', enableRss: true }, { id: 3, name: 'Zed2', enableRss: true }]);
      if (path === '/api/v3/indexer/test') {
        tests.push((JSON.parse(String(init?.body)) as { name: string }).name);
        return json({});
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const k = new IndexerKeeper({ enabled: true, everySec: 180, minGapMs: 90_000, longTermGapMs: 3_600_000 }, { instances: [{ name: 'sonarr', kind: 'sonarr', e: { url: 'http://x', apiKey: 'k' } }], fetchImpl, now: () => T0, budget });
    const r = await k.tick();
    expect(tests).toEqual(['Zed1']);
    expect(r[0]!.tested).toEqual(['Zed1']);
    expect(r[0]!.budgetSkipped).toEqual(['Zed2']);
  });
});

describe('pipelineStats exposes the shared indexer budget', () => {
  it('includes stats() under indexerBudget', async () => {
    const b = new SharedIndexerBudget({ now: () => T0 });
    b.take('research');
    b.take('keeper');
    const out = await pipelineStats({ instances: [], budget: b });
    const s = out.indexerBudget as ReturnType<SharedIndexerBudget['stats']>;
    expect(s.used).toBe(2);
    expect(s.byConsumer).toEqual({ research: 1, keeper: 1 });
    expect(s.remaining).toBe(s.total - 2);
  });
  it('defaults to the process-wide ledger', async () => {
    const out = await pipelineStats({ instances: [] });
    expect(out.indexerBudget).toBeDefined();
  });
});
