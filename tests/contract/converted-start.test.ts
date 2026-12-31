// The start of a converted film: what the player is told about the stream it gets, and its playlists sent compressed (24 Dec 2026,
// an iPhone away from home: 2.9 MB of piece list took 3 s before the first piece could be asked for).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aimUrl } from '../../shared/seek-aim';
import type { PlaybackSession, WarmInfo } from '../../shared/types';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { IDS, playbackInfoTranscode } from '../fixtures/jellyfin';
import { startFakes } from './fakes';

process.env.NODE_ENV = 'test';
// a 2 h film in 3 s pieces, as Jellyfin writes it
const LIST = `#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:3\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from({ length: 2400 }, (_, i) => `#EXTINF:3.000000, nodesc\nhls1/main/${i}.mp4?DeviceId=evsiu-cinema-bff&MediaSourceId=ms3&VideoCodec=h264&AudioCodec=aac&VideoBitrate=7808000&AudioBitrate=192000&PlaySessionId=ps-2&TranscodingMaxAudioChannels=2&SegmentContainer=mp4&MinSegments=1&BreakOnNonKeyFrames=False&h264-profile=high&h264-level=51&TranscodeReasons=VideoCodecNotSupported&runtimeTicks=${i * 30_000_000}&actualSegmentLengthTicks=30000000`).join('\n')}\n#EXT-X-ENDLIST\n`;

let fakes: Awaited<ReturnType<typeof startFakes>>;
let app: FastifyInstance;
let sid = '';
const ms = playbackInfoTranscode.MediaSources![0];
const play = async (payload: object = {}) => (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900002', headers: { 'x-evsiu-session': sid }, payload: { caps: { h264: true, aac: true }, ...payload } })).json() as PlaybackSession;

beforeAll(async () => {
  Object.assign(ms, { TranscodingUrl: `${ms.TranscodingUrl}&VideoBitrate=7808000&AudioBitrate=192000&TranscodeReasons=ContainerBitrateExceedsLimit`, Path: '/mnt/media/movies/Ashfall.mkv', Size: 12e9, Bitrate: 15_400_000 });
  fakes = await startFakes({ pieceList: LIST });
  ({ app } = await buildApp(loadConfig({ MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key', TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-conv-')), WEB_DIR: '/nonexistent' })));
  await app.ready();
  sid = (await app.inject({ method: 'POST', url: '/api/login', payload: { profileId: IDS.edison, pin: '1234' } })).json().session;
  // the fake library gets the film once it was asked for
  const headers = { 'x-evsiu-session': sid };
  await app.inject({ method: 'POST', url: '/api/request', headers, payload: { titleId: 'tmdb-movie-900002' } });
  for (let i = 0; i < 40 && !(await play()).url; i++) {
    await app.inject({ method: 'GET', url: '/api/status/tmdb-movie-900002', headers });
    await new Promise((r) => setTimeout(r, 100));
  }
});
afterAll(async () => {
  await app?.close();
  await fakes?.close();
});

describe('the piece list of a film', () => {
  const list = (s: PlaybackSession, enc?: string) => app.inject({ method: 'GET', url: s.url.replace(/master\.m3u8.*/, 'main.m3u8?PlaySessionId=ps-2'), headers: enc ? { 'accept-encoding': enc } : {} });
  it('goes out compressed, the same to the last byte, to a player that accepts it', async () => {
    const s = await play();
    for (const [enc, open] of [['gzip, deflate, br', brotliDecompressSync], ['gzip', gunzipSync]] as const) {
      const r = await list(s, enc);
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-encoding']).toBe(enc === 'gzip' ? 'gzip' : 'br');
      expect(r.headers.vary).toMatch(/accept-encoding/i);
      expect(r.headers['content-type']).toMatch(/mpegurl/i);
      expect(r.headers['content-length'] === undefined || Number(r.headers['content-length']) === r.rawPayload.length).toBe(true);
      expect(open(r.rawPayload).toString()).toBe(LIST);
      expect(r.rawPayload.length).toBeLessThan(LIST.length / 10);
    }
  });
  it('goes out as it is to a player that does not ask', async () => {
    const r = await list(await play());
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.body).toBe(LIST);
  });
  it('is not mistaken for a measurement of the link', async () => {
    await list(await play(), 'gzip');
    expect((await app.inject({ method: 'GET', url: '/api/throughput', headers: { 'x-evsiu-session': sid } })).json().samples).toBe(0);
  });
});

describe('the bar rests on a spot', () => {
  it('is told through the play’s own address, answered at once; a wrong spot or a stranger is refused', async () => {
    const s = await play();
    const url = aimUrl(s.url, 3000.7)!;
    expect(url).toMatch(/^\/api\/stream\/[^/]+\/evsiu\/aim\?sec=3000$/);
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: url.replace('sec=3000', 'sec=x') })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/stream/nobody/evsiu/aim?sec=3' })).statusCode).toBe(401);
  });
});

describe('a converted play', () => {
  const warm = async (s: PlaybackSession, rClient: number) => (await app.inject({ method: 'GET', url: `/api/warm/${s.warm!.id}?rClient=${rClient}`, headers: { 'x-evsiu-session': sid } })).json() as WarmInfo;
  it('says what it sends, and its plan holds the link to that and not to the file', async () => {
    const s = await play();
    expect(s.convert).toEqual({ mbps: 8 });
    expect((await warm(s, 12)).plan).toMatchObject({ mode: 'now' });
    expect((await warm(s, 5)).plan).toMatchObject({ mode: 'choice', bottleneck: 'client' });
  });
  it('Original picked: marked, so the player asks before it lowers anything', async () => {
    expect((await play({ original: true })).convert).toEqual({ mbps: 8, fixed: true });
  });
  it('a direct play carries no such mark', async () => {
    const r = (await app.inject({ method: 'POST', url: '/api/play/tmdb-movie-900001', headers: { 'x-evsiu-session': sid }, payload: {} })).json() as PlaybackSession;
    expect(r.protocol).toBe('direct');
    expect(r.convert).toBeUndefined();
  });
});

describe('lower qualities beside the converted one', () => {
  const SEG = '/videos/aaaaaaaabbbbccccddddeeeeeeee0002/hls1/main';
  const list = async (s: PlaybackSession, q = '') => (await app.inject({ method: 'GET', url: s.url + (q ? `${s.url.includes('?') ? '&' : '?'}${q}` : '') })).body;
  const count = (m: string) => m.split('\n').filter((l) => l.startsWith('#EXT-X-STREAM-INF')).length;
  const base = (s: PlaybackSession) => /^\/api\/stream\/[^/]+/.exec(s.url)![0];
  /** counted a moment later: the stop is sent along, nobody waits for it */
  const ended = async () => (await new Promise((r) => setTimeout(r, 60)), fakes.calls.filter((c) => c.path === '/Videos/ActiveEncodings').length);
  it('are listed for a player that asks, not for one that does not, nor when Original was picked', async () => {
    fakes.hls.master = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080\nmain.m3u8?VideoBitrate=7808000&PlaySessionId=ps-2\n`;
    try {
      const s = await play();
      expect(count(await list(s))).toBe(1);
      expect(count(await list(s, 'ladder=1'))).toBeGreaterThan(3);
      expect(count(await list(await play({ original: true }), 'ladder=1'))).toBe(1);
    } finally {
      fakes.hls.master = undefined;
    }
  });
  it('ends the conversion of the quality that was left, and of the last one at the stop', async () => {
    const s = await play();
    const before = await ended();
    await app.inject({ method: 'GET', url: `${base(s)}${SEG}/4.mp4?PlaySessionId=${s.playSessionId}-q2` });
    expect(await ended()).toBe(before + 1);
    await app.inject({ method: 'GET', url: `${base(s)}${SEG}/5.mp4?PlaySessionId=${s.playSessionId}-q2` });
    expect(await ended()).toBe(before + 1);
    await app.inject({ method: 'POST', url: '/api/playback/report', headers: { 'x-evsiu-session': sid }, payload: { event: 'stop', itemId: s.itemId, mediaSourceId: s.mediaSourceId, playSessionId: s.playSessionId, positionSec: 12 } });
    expect(await ended()).toBe(before + 2);
  });
});
