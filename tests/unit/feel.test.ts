import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { askOf, buttonOf, cleanEnv, cleanRow, deviceOf, fileKind, fromPlayReport, placeOf, summarise, type FeelRecord } from '../../shared/feel';
import { FeelStore } from '../../server/src/feel';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';

describe('nothing personal in a timing', () => {
  it('a page keeps its kind, not its title, person, code or search', () => {
    expect(placeOf('/title/movie/tmdb-movie-1234?from=home')).toBe('/title/movie/:id');
    expect(placeOf('/play/tmdb-tv-55?episode=9')).toBe('/play/:id');
    expect(placeOf('/invite/ABCD-1234')).toBe('/invite/:id');
    expect(placeOf('/party/eyJhbGciOi')).toBe('/party/:id');
    expect(placeOf('/')).toBe('/');
  });
  it('a button keeps its name, not the item', () => {
    expect(buttonOf('download-delete-tmdb:movie:12')).toBe('download-delete-:id');
    expect(buttonOf('download-delete-confirm')).toBe('download-delete-confirm');
    expect(buttonOf('profile-9f3c')).toBe('profile-:id');
    expect(askOf('https://x.example/api/downloads/tmdb-movie-1?x=1')).toBe('/api/downloads');
    expect(askOf('https://x.example/assets/a.js')).toBeNull();
  });
  it('a row is cut down to the known fields', () => {
    const r = cleanRow({ k: 'skip', what: 'skip', ms: 812.4, loaded: false, by: -30.2, title: 'Ray Gunn', file: { codec: 'hevc<script>', width: 3840, path: '/mnt/x' } });
    expect(r).toEqual({ k: 'skip', what: 'skip', ms: 812, loaded: false, by: -30, file: { codec: 'hevcscript', width: 3840 } });
    expect(cleanRow({ k: 'other', ms: 1 })).toBeNull();
    expect(cleanRow({ k: 'skip', what: 'skip', ms: null })).toBeNull();
    expect(cleanEnv({ form: 'phone', name: 'someone' })).toEqual({ form: 'phone' });
  });
});

describe('which device', () => {
  const cases: Array<[string, string | undefined, string]> = [
    [IPHONE, 'phone', 'iPhone Safari'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', 'tablet', 'iPad Safari'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', 'desktop', 'Mac Safari'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Safari/537.36 Edg/143.0', 'desktop', 'Windows Edge'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0', 'desktop', 'Windows Firefox'],
    ['Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36', 'phone', 'Android phone Chrome'],
    ['Mozilla/5.0 (Linux; Android 11; AFTKM) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 evsiuCinemaTV/1.0', 'tv', 'Fire TV app'],
    ['Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36', 'tv', 'Samsung TV'],
    ['Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0 Safari/537.36', 'tv', 'LG TV'],
  ];
  it.each(cases)('%s', (ua, form, name) => expect(deviceOf(ua, form)).toBe(name));
});

describe('the kind of file', () => {
  it('in a few words', () => {
    expect(fileKind({ codec: 'hevc', width: 3840, range: 'DOVIWithHDR10', audio: 'truehd', decision: 'transcode' })).toBe('4K hevc Dolby Vision, truehd, transcode');
    expect(fileKind({ codec: 'h264', width: 1920, range: 'SDR', audio: 'aac', decision: 'direct' })).toBe('1080p h264, aac, direct');
    expect(fileKind({ live: true, codec: 'h264' })).toBe('live channel');
  });
});

describe('the lines', () => {
  const row = (ms: number | null, over: Partial<FeelRecord> = {}): FeelRecord => ({ at: 1, device: 'iPhone Safari', net: 'home', env: { form: 'phone' }, k: 'skip', what: 'skip', loaded: false, ms, ...(ms === null ? { end: 'left' as const, gaveUpMs: 12_500 } : {}), ...over });
  it('middle, slowest tenth, worst, and the ones that never came', () => {
    const [l] = summarise([100, 200, 300, 400, 500, 600, 700, 800, 900, 9000].map((ms) => row(ms)).concat(row(null)));
    expect(l).toMatchObject({ what: 'to a spot not loaded', n: 11, p50: 500, p90: 900, max: 9000, failed: 1 });
  });
  it('loaded and not loaded, home and away are never mixed', () => {
    expect(summarise([row(10, { loaded: true }), row(20), row(30, { net: 'tailscale' })])).toHaveLength(3);
  });
  it('a press is done when all it changed was changed', () => {
    expect(summarise([row(40, { k: 'press', what: 'download-delete-confirm', doneMs: 7000 })])[0]).toMatchObject({ p50: 7000 });
  });
});

describe('the TV player times itself (PlayReport.kt, SkipTimes.kt)', () => {
  it('its lines become rows', () => {
    const rows = fromPlayReport({ what: 'play-report', firstFrameMs: 1400, video: 'video/hevc hvc1.2.4.L153 3840x1608 23.976fps PQ', audio: 'audio/true-hd 8ch', protocol: 'direct', skips: ['to 1234 s: picture 310, sound 520 + 750', 'to 9 s: picture -1, sound -1', 'nonsense'] });
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ k: 'start', ms: 1400, file: { codec: 'hevc', width: 3840, range: 'HDR', audio: 'true-hd' } });
    expect(rows[1]).toMatchObject({ k: 'skip', ms: 310, soundMs: 1270 });
    expect(rows[2]).toMatchObject({ k: 'skip', ms: null, end: 'left' });
    for (const r of rows) expect(cleanRow(r)).toEqual(r);
  });
});

describe('the store', () => {
  it('keeps rows by day, reads them back, drops old days', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'feel-'));
    let now = Date.UTC(2026, 11, 24, 12);
    await writeFile(join(dir, '2026-12-01.jsonl'), '{}\n');
    const s = new FeelStore(dir, () => now);
    const from = { ua: IPHONE, net: 'tailscale' };
    expect(await s.add({ env: { form: 'phone' }, rows: [{ k: 'start', what: '/play/x', ms: 900 }, { k: 'bad' }] }, from)).toBe(1);
    expect(await readdir(dir)).toEqual(['2026-12-24.jsonl']);
    now += 2 * 86_400_000;
    await s.add({ env: { form: 'phone' }, rows: [{ k: 'page', what: '/movies', ms: 120 }] }, from);
    expect(await s.read()).toHaveLength(2);
    expect(await s.read({ days: 1 })).toHaveLength(1);
    expect((await s.summary({ kind: 'start' })).lines).toMatchObject([{ device: 'iPhone Safari', net: 'tailscale', what: 'play', p50: 900 }]);
    expect(await s.add('nonsense', from)).toBe(0);
  });
});
