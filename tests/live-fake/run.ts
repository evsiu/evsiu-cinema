// Full "live" stack with fake upstreams: fake Jellyfin + fake Seerr + the real BFF (MODE=live) serving the real SPA.
// Used by e2e/live.spec.ts so LiveSource → BFF → (fake) Jellyfin/Seerr is exercised in a real browser, including
// the stream proxy, hls.js, progress reporting and the request → poll → play pipeline.
import { copyFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { harborId } from '../fixtures/jellyfin';
import { fakeArrMovie, startFakeArrs, startFakes } from '../contract/fakes';
import { fileURLToPath } from 'node:url';

// the full clear's second key (FULL_CLEAR_DELETE, off by default in production) is on here: this stack only talks to the fake Radarr / Sonarr
process.env.FULL_CLEAR_DELETE ??= 'on';
// Playwright's browser says it is automated, so its plays would not be recorded (PlayOptions.automated); here resume itself is under test
process.env.TRACK_AUTOMATED ??= 'on';
const root = fileURLToPath(new URL('../../', import.meta.url));
const port = Number(process.env.LIVE_PORT ?? 4319);
// the "remote" mount: the Play-now file lives here, so playback exercises server-side warming (real reads + rates)
const remote = mkdtempSync(join(tmpdir(), 'evsiu-remote-'));
const remoteFile = join(remote, 'reel.webm');
copyFileSync(join(root, 'web/src/assets/media/reel.webm'), remoteFile);
process.env.WARM_ROOTS = remote;
process.env.FFPROBE = process.env.FFPROBE ?? 'ffprobe';
// round 11: server-direct previews — a fake yt-dlp whose "googlevideo" URLs are the test reel served by this BFF.
// Playwright's Chromium has no H.264 / AAC decoder, so the browser e2e serves the VP9 + Opus reel (ffmpeg copy-muxes
// it into the same fragmented MP4); the contract test (tests/contract/preview.test.ts) uses the H.264 + AAC one.
process.env.YTDLP_BIN = join(root, 'tests/fixtures/fake-yt-dlp.mjs');
process.env.FAKE_YTDLP_MEDIA = `http://127.0.0.1:${port}/__fake/yt/reel`;
process.env.PREVIEW_YTDLP_AUTOUPDATE = '0';
// the fake trailers are the test reel, a big centred timecode: the server's look would read it as burned-in subtitles and drop every
// preview (unit tests cover the look)
process.env.PREVIEW_LOOK = '0';
process.env.FAKE_YTDLP_ACODEC = process.env.FAKE_YT_H264 === '1' ? 'mp4a.40.2' : 'opus';
const reelMp4 = readFileSync(join(root, process.env.FAKE_YT_H264 === '1' ? 'web/src/assets/media/reel.mp4' : 'web/src/assets/media/reel.webm'));
const fakes = await startFakes({
  warmFile: { path: remoteFile, size: statSync(remoteFile).size },
  // Quiet Harbor (round 5 eviction flow) is the same 60 s reel on the remote mount
  harborFile: { path: remoteFile, size: statSync(remoteFile).size },
  media: { body: readFileSync(join(root, 'web/src/assets/media/reel.webm')), type: 'video/webm' },
  hlsDir: join(root, 'web/public/media/hls/vp9'),
  realisticImages: process.env.REAL_IMAGES === '1',
  // TTFF measurements (scripts/ttff.mjs) give the fake Jellyfin realistic latencies
  latency: process.env.FAKE_LAT_PBI || process.env.FAKE_LAT_STREAM || process.env.FAKE_LAT_API ? { playbackInfo: Number(process.env.FAKE_LAT_PBI ?? 0), stream: Number(process.env.FAKE_LAT_STREAM ?? 0), api: Number(process.env.FAKE_LAT_API ?? 0) } : undefined,
});
// the ephemeral-library janitor's Radarr / Sonarr (injected into the janitor only: the rest of the stack runs without
// arrs, as before). /__fake/janitor/seed puts a known library on them (e2e/r12-janitor.live.spec.ts)
const arrs = await startFakeArrs();
const janitorArrs = [
  { name: 'radarr', kind: 'radarr' as const, e: { url: arrs.radarrUrl, apiKey: 'rk' } },
  { name: 'sonarr', kind: 'sonarr' as const, e: { url: arrs.sonarrUrl, apiKey: 'sk' } },
];
const seedArrs = () => {
  const now = Date.now();
  // nobody started it, imported 9 days ago → due; The Long Meridian imported 6 hours ago → on the NAS (unstarted titles stay 24 h: JANITOR_UNSTARTED_H)
  arrs.state.movies = [fakeArrMovie(61, 990006, 'Family Animated Feature', now - 9 * 86_400_000, 3.2e9), fakeArrMovie(62, 900001, 'The Long Meridian', now - 6 * 3_600_000, 21e9)];
  arrs.state.series = [];
  arrs.state.episodes = [];
  arrs.state.episodeFiles = [];
  arrs.calls.length = 0;
  arrs.problems.length = 0;
};
seedArrs();
const cfg = loadConfig({
  MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
  TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, TMDB_READ_TOKEN: 'tmdb-test-token', TMDB_API_BASE: `${fakes.seerrUrl}/3`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-live-')), WEB_DIR: process.env.WEB_DIR ?? join(root, 'dist/web'), PORT: String(port),
  CORS_ORIGINS: 'null', // the packaged TV app (file://) — e2e/tizen.spec.ts
  // Netflix's official Top 10 from the fake (fixture TSVs with the real 2026-10-04 titles), never netflix.com
  ...(process.env.HEADSTORE ? { HEADSTORE: process.env.HEADSTORE } : {}),
  ...(process.env.HEADSTORE_DIR ? { HEADSTORE_DIR: process.env.HEADSTORE_DIR } : {}),
  ...(process.env.FIRST_RANGE_MB ? { FIRST_RANGE_MB: process.env.FIRST_RANGE_MB } : {}),
  NETFLIX_TOP10: 'on', NETFLIX_TOP10_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-countries.tsv`, NETFLIX_TOP10_GLOBAL_URL: `${fakes.seerrUrl}/tudum/top10/data/all-weeks-global.tsv`,
});
// the BFF can be restarted in place (round 10: sessions survive a restart / an update) — same STATE / CACHE dir
let app: Awaited<ReturnType<typeof buildApp>>['app'];
let catalog: Awaited<ReturnType<typeof buildApp>>['catalog'];
let deaf = false;
let lastStartSec = -1;
const reports = { page: 0, app: 0 };
async function start(): Promise<void> {
  ({ app, catalog } = await buildApp(cfg, { janitorArrs }));
  // test-only (ephemeral library): a known Radarr library again, and what the janitor sent the fake arrs
  app.addHook('preHandler', async (req, reply) => {
    if (req.method !== 'POST' || !req.url.startsWith('/api/playback/report')) return;
    const b = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as { backup?: boolean };
    reports[b.backup ? 'app' : 'page']++;
    if (deaf && !b.backup) return reply.send({ ok: true });
  });
  app.addHook('onSend', async (req, _reply, payload) => {
    const m = req.method === 'POST' && /^\/api\/play\//.test(req.url) && typeof payload === 'string' ? /"startSec":([\d.]+)/.exec(payload) : null;
    if (m) lastStartSec = Number(m[1]);
  });
  app.post('/__fake/janitor/seed', async () => (seedArrs(), { ok: true }));
  app.get('/__fake/janitor/calls', async () => ({ calls: arrs.calls.filter((c) => c.method !== 'GET'), problems: arrs.problems, movies: arrs.state.movies.map((m) => m.title) }));
  // test-only introspection of what the BFF sent upstream
  app.get('/__fake/calls', async () => fakes.calls.map((c) => ({ server: c.server, method: c.method, path: c.path, query: c.query, body: c.body })));
  // test-only: Maintainerr deletes Quiet Harbor from the library (round 5 progress-ledger e2e)
  app.post('/__fake/evict', async () => {
    fakes.state.harbor.state = 'evicted';
    catalog?.invalidateIndex();
    await catalog?.tmdbIndex();
    return { ok: true, state: fakes.state.harbor };
  });
  app.get('/__fake/harbor', async () => ({ ...fakes.state.harbor, itemId: harborId(fakes.state.harbor.generation) }));
  // test-only: put one fixture film's play state back (Jellyfin UserData + the BFF's progress ledger) after a spec played
  // it, so the next spec on this shared server sees the fixture's own resume point again (e.g. Meridian at 30:00)
  app.post<{ Querystring: { item: string; tmdb: string } }>('/__fake/progress/reset', async (req) => {
    for (const m of fakes.state.userData.values()) m.delete(req.query.item);
    const n = catalog.state.db.prepare('DELETE FROM progress WHERE key = ?').run(`movie:tmdb:${Number(req.query.tmdb)}`).changes;
    catalog.invalidateIndex();
    // the app keeps a film's details for 30 s per person: with the last spec's position in them, the next Play started at 0:00
    catalog.jf.invalidate('itemc:');
    return { ok: true, ledgerRows: n };
  });
  // round 11: the "googlevideo" CDN for the fake yt-dlp (H.264 + AAC test reel, Range-capable)
  app.get('/__fake/yt/reel', async (req, reply) => {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    const s = m ? Number(m[1]) : 0;
    const e = m && m[2] ? Number(m[2]) : reelMp4.length - 1;
    if (m) reply.code(206).header('content-range', `bytes ${s}-${e}/${reelMp4.length}`);
    return reply.header('accept-ranges', 'bytes').type('application/octet-stream').send(reelMp4.subarray(s, e + 1));
  });
  // round 11: preview test hooks — resolution delay, forget resolutions / clips, the preview state
  app.post<{ Querystring: { delayMs?: string } }>('/__fake/previews/reset', async (req) => {
    process.env.FAKE_YTDLP_DELAY_MS = req.query.delayMs ?? '0';
    const p = (app as unknown as { previews?: import('../../server/src/playback/previews').PreviewService }).previews;
    p?.resolver.clear();
    p?.muxer.clips.delete('');
    return { ok: true };
  });
  app.get('/__fake/previews', async () => (app as unknown as { previews?: { health(): unknown } }).previews?.health() ?? null);
  // test-only (round 10): restart the BFF process state (a container restart / an update), same state dir
  app.post('/__fake/restart', async () => {
    setTimeout(() => void restart(), 50);
    return { ok: true };
  });
  // test-only (round 10): end every session of a profile (signed out elsewhere / password changed)
  app.post<{ Querystring: { profile: string } }>('/__fake/revoke', async (req) => ({ revoked: catalog.sessions.revokeUser(req.query.profile) }));
  // test-only: a TV app whose page is deaf (22 Dec 2026): the page's reports never arrive, the app's own do (clients/android-tv SpotSender.kt)
  app.post<{ Querystring: { on: string } }>('/__fake/deaf', async (req) => ({ deaf: (deaf = req.query.on === '1') }));
  app.get('/__fake/place', async () => ({ rows: catalog.state.ledger.all().map((r) => ({ key: r.key, positionSec: r.positionSec, updatedAt: r.updatedAt })), lastStartSec, reports }));
  await app.listen({ port, host: '127.0.0.1' });
}
async function restart(): Promise<void> {
  await app.close();
  await start();
  console.log('live-fake BFF restarted');
}
await start();
console.log(`live-fake stack on http://127.0.0.1:${port} (jellyfin ${fakes.jfUrl}, seerr ${fakes.seerrUrl})`);
