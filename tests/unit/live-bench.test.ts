import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyFailure, formatReport, main, parseArgs, parseMaster, parseMedia, percentile, pickRendition, runPool, sampleOf, selectChannels, slowest, startIndex, summarize,
  upstreamOfRelayUrl, type BenchRow,
} from '../../scripts/live-bench.mjs';
import { startFakeHlsOrigin, type FakeOrigin } from '../helpers/fake-hls-origin';

const b64u = (s: string) => Buffer.from(s).toString('base64url');

describe('live-bench: pure parts', () => {
  it('parseArgs: defaults are gentle (2 concurrent, one start per 2.3 s) and unknown options are an error', () => {
    const o = parseArgs(['--all']);
    expect(o).toMatchObject({ concurrency: 2, gapMs: 2300, windowS: 10, all: true, firstLevel: 'best' });
    expect(parseArgs(['--ids', 'a, b', '--concurrency', '99']).concurrency).toBe(6);
    expect(parseArgs(['--ids', 'a, b']).ids).toEqual(['a', 'b']);
    expect(() => parseArgs(['--delete-everything'])).toThrow(/unknown option/);
  });
  it('percentile: nearest rank, ignores non-numbers', () => {
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 50)).toBe(50);
    expect(percentile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 90)).toBe(90);
    expect(percentile([5], 90)).toBe(5);
    expect(percentile([], 50)).toBeNull();
    expect(percentile([NaN, 3], 50)).toBe(3);
  });
  it('sampleOf is deterministic and does not touch its input', () => {
    const xs = Array.from({ length: 20 }, (_, i) => i);
    expect(sampleOf(xs, 5)).toEqual(sampleOf(xs, 5));
    expect(sampleOf(xs, 5)).toHaveLength(5);
    expect(xs[0]).toBe(0);
  });
  it('selectChannels: nothing without a selector, by id, by name (any case), all with limit', () => {
    const ch = [{ id: 'jf-1', name: 'CNN' }, { id: 'jf-2', name: 'BBC News' }, { id: 'jf-3', name: 'ESPN' }];
    const base = { ids: [], names: [], all: false, limit: 0, sample: 0 };
    expect(selectChannels(ch, base)).toEqual([]);
    expect(selectChannels(ch, { ...base, ids: ['jf-2'] }).map((c) => c.id)).toEqual(['jf-2']);
    expect(selectChannels(ch, { ...base, names: ['cnn', 'espn'] }).map((c) => c.id)).toEqual(['jf-1', 'jf-3']);
    expect(selectChannels(ch, { ...base, all: true, limit: 2 })).toHaveLength(2);
  });
  const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028"\nhi.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=9000000,CODECS="hvc1.1.6"\nhevc.m3u8\n';
  it('parseMaster + pickRendition: best H.264 by default (what the player now starts on), lowest on request', () => {
    const vs = parseMaster(MASTER, 'http://h/api/livehls/t/x.m3u8');
    expect(vs.map((v) => v.url)).toEqual(['http://h/api/livehls/t/low.m3u8', 'http://h/api/livehls/t/hi.m3u8', 'http://h/api/livehls/t/hevc.m3u8']);
    expect(pickRendition(vs, 'best')?.res).toBe('1920x1080');
    expect(pickRendition(vs, 'lowest')?.bw).toBe(800000);
    expect(pickRendition([])).toBeUndefined();
  });
  it('parseMedia + startIndex: hls.js starts 5 target durations behind the edge, never on the newest entry', () => {
    const txt = ['#EXTM3U', '#EXT-X-TARGETDURATION:6', ...[0, 1, 2, 3, 4, 5].flatMap((i) => ['#EXTINF:6.0,', `s${i}.ts`])].join('\n');
    const { segs, td } = parseMedia(txt, 'http://h/p/i.m3u8');
    expect(td).toBe(6);
    expect(startIndex(segs, td, 5)).toBe(1);
    expect(startIndex(segs.slice(0, 2), td, 5)).toBe(0);
    expect(startIndex([], 6)).toBe(-1);
    expect(startIndex(Array.from({ length: 12 }, () => ({ dur: 2 })), 2, 5)).toBe(7);
  });
  it('upstreamOfRelayUrl: decodes the stream the relay chose; long-url ids stay unknown', () => {
    expect(upstreamOfRelayUrl(`/api/livehls/tok/${b64u('https://cdn.example/live/hi.m3u8')}.m3u8`)).toBe('https://cdn.example/live/hi.m3u8');
    expect(upstreamOfRelayUrl('/api/livehls/tok/~abc123.m3u8')).toBeUndefined();
    expect(upstreamOfRelayUrl('/other')).toBeUndefined();
  });
  it('classifyFailure groups by stage and cause', () => {
    expect(classifyFailure('playlist', 503, 'This channel isn’t on air right now')).toBe('playlist: channel unavailable (all streams down)');
    expect(classifyFailure('first segment', 0, 'The operation was aborted due to timeout')).toBe('first segment: timeout');
    expect(classifyFailure('play', 429)).toBe('play: rate limited');
    expect(classifyFailure('rendition playlist', 404)).toBe('rendition playlist: gone (404)');
    expect(classifyFailure('playlist', 502)).toBe('playlist: server error 502');
  });
  const rows: BenchRow[] = [
    { id: '1', name: 'A', tPlayMs: 100, tPlaylistMs: 200, tFirstSegMs: 300, ttfsMs: 700, bps: 1_000_000 },
    { id: '2', name: 'B', tPlayMs: 120, tPlaylistMs: 900, tFirstSegMs: 2500, ttfsMs: 4000, bps: 400_000 },
    { id: '3', name: 'C', tPlayMs: 90, tPlaylistMs: 250, tFirstSegMs: 400, ttfsMs: 800, bps: 900_000 },
    { id: '4', name: 'D', failure: 'playlist: channel unavailable (all streams down)' },
    { id: '5', name: 'E', failure: 'first segment: timeout' },
    { id: '6', name: 'F', failure: 'first segment: timeout' },
  ];
  it('summarize / slowest / formatReport: p50 + p90, the slowest first, every failure, failures grouped', () => {
    const s = summarize(rows);
    expect(s).toMatchObject({ channels: 6, ok: 3, failed: 3, ttfsMs: { p50: 800, p90: 4000, max: 4000 } });
    expect(s.reasons['first segment: timeout']).toBe(2);
    expect(slowest(rows, 2).map((r) => r.id)).toEqual(['2', '3']);
    const text = formatReport(rows, { windowS: 10 });
    expect(text).toContain('6 channels, 3 ok, 3 failed');
    expect(text).toMatch(/TTFS \(tile->1st segment\)\s+800\s+4000\s+4000/);
    expect(text).toContain('failures (3)');
    expect(text.match(/first segment: timeout/g)!.length).toBeGreaterThanOrEqual(3);
  });
  it('runPool: never more than `concurrency` at once and never two starts inside the gap', async () => {
    let t = 0;
    const starts: number[] = [];
    let live = 0;
    let peak = 0;
    const out = await runPool([1, 2, 3, 4, 5, 6], async (x) => {
      starts.push(t);
      live++;
      peak = Math.max(peak, live);
      await Promise.resolve();
      live--;
      return x * 2;
    }, { concurrency: 2, gapMs: 100, now: () => t, sleep: async (ms) => void (t += ms) });
    expect(out).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBeLessThanOrEqual(2);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(100);
  });
  it('runPool stops starting new work when asked', async () => {
    let n = 0;
    const out = await runPool([1, 2, 3, 4], async (x) => { n++; return x; }, { concurrency: 1, stop: () => n >= 2 });
    expect(out).toEqual([1, 2]);
  });
});

describe('live-bench: against a fake BFF + fake origin', () => {
  let origin: FakeOrigin;
  let bff: ReturnType<typeof createServer>;
  afterEach(async () => { await origin?.close(); bff?.closeAllConnections?.(); await new Promise((r) => bff?.close(r)); });

  it('walks play -> master -> rendition -> start segment -> window, reports the chosen stream, ends the play, and classifies a dead channel', async () => {
    origin = await startFakeHlsOrigin({ good: { ladder: [800_000, 4_500_000], segDur: 1, windowSegs: 8, segBytes: 50_000, latencyMs: 10 } } as never);
    const stopped: unknown[] = [];
    const rewrite = (txt: string) => txt.replace(/^(?!#)(\S+)$/gm, (u) => `/api/livehls/tok/${b64u(new URL(u, `${origin.url}/good/`).toString())}.m3u8`);
    bff = createServer(async (req, res) => {
      const url = req.url ?? '';
      if (req.headers['x-evsiu-session'] !== 'S') return void res.writeHead(401).end('{}');
      if (url.startsWith('/api/live?')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify([{ id: 'jf-good', name: 'Good', number: '1' }, { id: 'jf-dead', name: 'Dead', number: '2' }]));
      if (url === '/api/play/jf-good') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ itemId: 'jf-good', mediaSourceId: 'm', playSessionId: 'p', protocol: 'hls', url: `/api/livehls/tok/${b64u(`${origin.url}/good/master.m3u8`)}.m3u8` }));
      if (url === '/api/play/jf-dead') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ itemId: 'jf-dead', mediaSourceId: 'm', playSessionId: 'p2', protocol: 'hls', url: '/api/livehls/tok/dead.m3u8' }));
      if (url === '/api/playback/report') { let b = ''; for await (const c of req) b += c; stopped.push(JSON.parse(b)); return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}'); }
      if (url.startsWith('/api/livehls/tok/dead')) return void res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'This channel isn’t on air right now', code: 'channel_unavailable' }));
      const m = /^\/api\/livehls\/tok\/([^/.]+)\.m3u8$/.exec(url);
      if (m) {
        const up = Buffer.from(m[1]!, 'base64url').toString();
        const r = await fetch(up);
        const body = await r.text();
        return void res.writeHead(r.status, { 'content-type': 'application/vnd.apple.mpegurl' }).end(up.endsWith('.ts') ? body : rewrite(body.replace(/^(\S+\.ts)$/gm, (s) => new URL(s, up).toString())));
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => bff.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;
    // segment links in a rendition playlist are relayed as .m3u8-suffixed ids too (the fake does not care): fetch them as segments
    const out = join(mkdtempSync(join(tmpdir(), 'lb-')), 'r.json');
    const logs: string[] = [];
    const orig = console.log;
    const origErr = console.error;
    console.log = (...a) => void logs.push(a.join(' '));
    console.error = () => undefined;
    try {
      expect(await main(['--base', base, '--session', 'S', '--ids', 'jf-good,jf-dead', '--gap-ms', '0', '--window-s', '1', '--out', out])).toBe(0);
    } finally {
      console.log = orig;
      console.error = origErr;
    }
    const j = JSON.parse(readFileSync(out, 'utf8')) as { rows: BenchRow[]; summary: { ok: number; failed: number } };
    const good = j.rows.find((r) => r.id === 'jf-good')!;
    expect(good.failure).toBeUndefined();
    expect(good.rendition).toMatch(/ 4\.5M$/);
    expect(good.stream).toContain(new URL(origin.url).host);
    expect(good.ttfsMs).toBeGreaterThan(0);
    expect(good.firstSegBytes).toBe(50_000);
    expect(good.bps).toBeGreaterThan(0);
    const dead = j.rows.find((r) => r.id === 'jf-dead')!;
    expect(dead.failure).toBe('playlist: channel unavailable (all streams down)');
    expect(j.summary).toMatchObject({ ok: 1, failed: 1 });
    expect(stopped).toHaveLength(2); // every play was ended
    expect(logs.join('\n')).toContain('failures (1)');
    // read-only: only these requests were made against the origin (playlists and segments), nothing else
    expect(origin.hits.every((h) => /\.(m3u8|ts)$/.test(h.path))).toBe(true);
  });
});
