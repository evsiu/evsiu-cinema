// Short install links for the Android TV / Fire TV app, served by the evsiu Media BFF on the LAN:
//
//   GET /get/firetv   → 302 → /get/<newest>.apk     (type this into Downloader on the Fire TV)
//   GET /get/android  → 302 → /get/<newest>.apk     (Google TV / Shield: any browser or "Send Files to TV")
//   GET /get/zidoo    → 302 → /get/<newest gecko>.apk (the build with its own page engine; ?engine=gecko on latest)
//   GET /get/googletv → the same (clients/android-tv/INSTALL-GOOGLETV.md)
//   GET /get/home     → 302 → /get/<newest evsiu-home>.apk (the Zidoo home screen app; ?engine=home on latest)
//   GET /get/<newest>.apk → the APK (application/vnd.android.package-archive)
//   GET /api/app/android/latest → {versionCode, versionName, sha256, size, url, minSdk, package} of that APK, for the app's
//                                 self-updater (docs/app-updates.md); 404 when there is no APK file to describe
//
// The APK comes from ANDROID_APK_PATH (one file) or ANDROID_APK_DIR (newest *.apk by modification time), or the
// routes redirect to ANDROID_APK_URL (e.g. a public GitHub release asset). Requests that arrive through the Cloudflare
// tunnel are refused (Downloader at home uses the LAN address; keeps binaries off the tunnel).
//
// Not registered by default. To enable, in server/src/app.ts (buildApp, before the static/notFound handlers):
//   import { registerApkRoutes } from '../../clients/server/apk-routes';
//   registerApkRoutes(app);
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { apkInfo } from './apk-meta';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface ApkRoutesOptions {
  /** a single APK file */
  apkPath?: string;
  /** a directory of APKs: the newest *.apk (by mtime) is served */
  apkDir?: string;
  /** redirect target instead of serving a file */
  apkUrl?: string;
  /** refuse requests that came through the Cloudflare tunnel (default true) */
  blockTunnel?: boolean;
}

export function apkOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): ApkRoutesOptions {
  return {
    apkPath: env.ANDROID_APK_PATH || undefined,
    apkDir: env.ANDROID_APK_DIR || undefined,
    apkUrl: env.ANDROID_APK_URL || undefined,
    blockTunnel: env.APK_VIA_TUNNEL !== 'allow',
  };
}

interface Apk {
  path: string;
  name: string;
  size: number;
}

const SAFE = /^[A-Za-z0-9._-]+\.apk$/;

/**
 * Two builds of the TV app share a folder: the standard one (system web view) and the one that brings its own page engine
 * ("gecko" in the file name) for boxes whose web view is too old to update (the Zidoo Z9X 8K, web view 83).
 */
export type ApkEngine = 'standard' | 'gecko' | 'home';
/** "home" = evsiu Home (com.evsiu.home, the Zidoo's home screen app), never served in place of the TV app */
export const engineOf = (name: string): ApkEngine =>
  /(^|[-_.])home([-_.]|$)/i.test(name) ? 'home' : /(^|[-_.])gecko([-_.]|$)/i.test(name) ? 'gecko' : 'standard';

/**
 * The APK to serve right now (re-read on every request so a new CI build dropped into the folder is picked up): the newest
 * of the asked engine, and only that engine. The standard build is never the answer to a gecko request: a Zidoo would
 * "update" itself back onto its own web view 83 as soon as the standard build had the higher number (21 Dec 2026).
 */
export function currentApk(o: ApkRoutesOptions, engine: ApkEngine = 'standard'): Apk | null {
  if (engine !== 'standard') return o.apkDir ? newestIn(o.apkDir, engine) : null;
  try {
    if (o.apkPath) {
      const st = statSync(o.apkPath);
      if (!st.isFile()) return null;
      const name = basename(o.apkPath);
      return { path: o.apkPath, name: SAFE.test(name) ? name : 'evsiu-cinema.apk', size: st.size };
    }
    if (o.apkDir) return newestIn(o.apkDir, 'standard');
  } catch {
    return null;
  }
  return null;
}

function newestIn(dir: string, engine: ApkEngine): Apk | null {
  try {
    let best: (Apk & { mtime: number }) | null = null;
    for (const f of readdirSync(dir)) {
      if (!SAFE.test(f) || engineOf(f) !== engine) continue;
      const p = join(dir, f);
      const st = statSync(p);
      if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { path: p, name: f, size: st.size, mtime: st.mtimeMs };
    }
    return best ? { path: best.path, name: best.name, size: best.size } : null;
  } catch {
    return null;
  }
}

const engineParam = (q: unknown): ApkEngine => {
  const e = (q as { engine?: string } | null)?.engine;
  return e === 'gecko' || e === 'home' ? e : 'standard';
};

const viaTunnel = (req: FastifyRequest) => !!(req.headers['cf-ray'] || req.headers['cf-connecting-ip']);

const NOT_CONFIGURED =
  'No Android TV APK is published on this server yet.\n' +
  'Set ANDROID_APK_PATH (one file) or ANDROID_APK_DIR (a folder with the CI-built APKs) on the evsiu Media container,\n' +
  'or ANDROID_APK_URL to redirect to a download elsewhere. See clients/android-tv/INSTALL-FIRETV.md.\n';

export function registerApkRoutes(app: FastifyInstance, opts: ApkRoutesOptions = apkOptionsFromEnv()): void {
  const block = opts.blockTunnel !== false;
  const guard = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (block && viaTunnel(req)) {
      void reply.code(403).type('text/plain; charset=utf-8').send('Install the app from home: use the LAN address (e.g. http://192.168.1.20:8473/get/firetv).\n');
      return false;
    }
    return true;
  };
  const latestOf = (engine: ApkEngine) => async (req: FastifyRequest, reply: FastifyReply) => {
    if (!guard(req, reply)) return reply;
    // (the redirect target is one APK, the standard one)
    if (opts.apkUrl && engine === 'standard') return reply.code(302).header('cache-control', 'no-store').redirect(opts.apkUrl);
    const apk = currentApk(opts, engine);
    if (!apk) return reply.code(404).type('text/plain; charset=utf-8').send(NOT_CONFIGURED);
    return reply.code(302).header('cache-control', 'no-store').redirect(`/get/${encodeURIComponent(apk.name)}`);
  };
  // the self-updater's question: "what is the newest build?" (same LAN-only rule as the download itself)
  app.get('/api/app/android/latest', async (req, reply) => {
    if (!guard(req, reply)) return reply;
    reply.header('cache-control', 'no-store');
    const apk = currentApk(opts, engineParam(req.query));
    const info = apk ? await apkInfo(apk.path) : null;
    if (!apk || !info) return reply.code(404).send({ error: 'No Android app build is published on this server.', code: 'no_apk' });
    return {
      versionCode: info.versionCode,
      versionName: info.versionName,
      sha256: info.sha256,
      size: info.size,
      url: `/get/${encodeURIComponent(apk.name)}`,
      minSdk: info.minSdk,
      package: info.packageName,
      engine: engineOf(apk.name),
    };
  });
  const latest = latestOf('standard');
  app.get('/get/firetv', latest);
  app.get('/get/android', latest);
  app.get('/get/googletv', latest);
  // Zidoo (and any box whose web view can't be updated): the build with its own page engine
  app.get('/get/zidoo', latestOf('gecko'));
  // evsiu Home (the Zidoo's home screen); also what its own updater asks for (?engine=home)
  app.get('/get/home', latestOf('home'));
  app.get<{ Params: { file: string } }>('/get/:file', async (req, reply) => {
    if (!guard(req, reply)) return reply;
    const apk = currentApk(opts, engineOf(req.params.file));
    if (!apk) return reply.code(404).type('text/plain; charset=utf-8').send(NOT_CONFIGURED);
    // only ever the current APK, whatever name was asked for (no paths, no other files)
    if (req.params.file !== apk.name) return reply.code(302).header('cache-control', 'no-store').redirect(`/get/${encodeURIComponent(apk.name)}`);
    return reply
      .header('content-type', 'application/vnd.android.package-archive')
      .header('content-length', String(apk.size))
      .header('content-disposition', `attachment; filename="${apk.name}"`)
      .header('cache-control', 'no-cache')
      .header('x-content-type-options', 'nosniff')
      .send(createReadStream(apk.path));
  });
}
