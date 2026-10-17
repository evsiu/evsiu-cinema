// Full "live" stack with fake upstreams: fake Jellyfin + fake Seerr + the real BFF (MODE=live) serving the real SPA.
// Used by e2e/live.spec.ts so LiveSource → BFF → (fake) Jellyfin/Seerr is exercised in a real browser, including
// the stream proxy, hls.js, progress reporting and the request → poll → play pipeline.
import { copyFileSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';
import { startFakes } from '../contract/fakes';

const root = new URL('../../', import.meta.url).pathname;
const port = Number(process.env.LIVE_PORT ?? 4319);
// the "remote" mount: the Play-now file lives here, so playback exercises server-side warming (real reads + rates)
const remote = mkdtempSync(join(tmpdir(), 'evsiu-remote-'));
const remoteFile = join(remote, 'reel.webm');
copyFileSync(join(root, 'web/src/assets/media/reel.webm'), remoteFile);
process.env.WARM_ROOTS = remote;
process.env.FFPROBE = process.env.FFPROBE ?? 'ffprobe';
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
const cfg = loadConfig({
  MODE: 'live', JELLYFIN_URL: fakes.jfUrl, JELLYFIN_API_KEY: 'jf-api-key', SEERR_URL: fakes.seerrUrl, SEERR_API_KEY: 'seerr-key',
  TMDB_IMAGE_BASE: `${fakes.seerrUrl}/t/p`, CACHE_DIR: mkdtempSync(join(tmpdir(), 'evsiu-live-')), WEB_DIR: process.env.WEB_DIR ?? join(root, 'dist/web'), PORT: String(port),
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
async function start(): Promise<void> {
  ({ app, catalog } = await buildApp(cfg));
  // test-only introspection of what the BFF sent upstream
  app.get('/__fake/calls', async () => fakes.calls.map((c) => ({ server: c.server, method: c.method, path: c.path, query: c.query, body: c.body })));
  // test-only: Maintainerr deletes Quiet Harbor from the library (round 5 progress-ledger e2e)
  app.post('/__fake/evict', async () => {
    fakes.state.harbor.state = 'evicted';
    catalog?.invalidateIndex();
    await catalog?.tmdbIndex();
    return { ok: true, state: fakes.state.harbor };
  });
  app.get('/__fake/harbor', async () => fakes.state.harbor);
  // test-only (round 10): restart the BFF process state (a container restart / an update), same state dir
  app.post('/__fake/restart', async () => {
    setTimeout(() => void restart(), 50);
    return { ok: true };
  });
  // test-only (round 10): end every session of a profile (signed out elsewhere / password changed)
  app.post<{ Querystring: { profile: string } }>('/__fake/revoke', async (req) => ({ revoked: catalog.sessions.revokeUser(req.query.profile) }));
  await app.listen({ port, host: '127.0.0.1' });
}
async function restart(): Promise<void> {
  await app.close();
  await start();
  console.log('live-fake BFF restarted');
}
await start();
console.log(`live-fake stack on http://127.0.0.1:${port} (jellyfin ${fakes.jfUrl}, seerr ${fakes.seerrUrl})`);
