// `evsiu-setup fetch-apk` — keeps the TV packages that /get/firetv (and friends) serve in step with CI.
// Downloads the assets of this PRIVATE repository's GitHub Releases (the rolling prereleases `android-latest` /
// `tv-latest` that android.yml and tizen-webos.yml publish on every main push, or "latest" = newest versioned release)
// with a fine-grained read-only token, verifies every file against the release's SHA256SUMS, and drops it into APK_DIR
// atomically (".part" then rename, so the app never sees half a file and never serves an unverified one).
//   fetch-apk            one pass (exit 1 on any problem)
//   fetch-apk --loop     a pass every APK_FETCH_INTERVAL (compose service "apk-fetch"); after a pass with a problem (a
//                        release whose TV apps are still being built, GitHub unreachable) the next one comes within 30 min
//   fetch-apk --check    healthcheck: 0 when disabled (no token) or the last good pass is recent enough
// Env: GITHUB_RELEASE_TOKEN, GITHUB_RELEASE_REPO (owner/name), APK_RELEASE_TAGS (comma list), APK_DIR,
//      APK_FETCH_INTERVAL (6h, 30m, 3600), APK_INCLUDE_DEBUG (true → also *-debug.apk), GITHUB_API_URL (tests).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { out, registerSecret } from './log.js';

export interface FetchOptions {
  token: string;
  /** a public repository (home installs): read releases without a token */
  anonymous?: boolean;
  repo: string;
  tags: string[];
  dir: string;
  apiUrl: string;
  includeDebug: boolean;
  fetchImpl?: typeof fetch;
}

export interface FetchReport {
  ok: boolean;
  disabled: boolean;
  downloaded: string[];
  unchanged: string[];
  removed: string[];
  /** packages the release doesn't have (yet): the version we have stays until a newer one of the same kind arrives */
  kept: string[];
  problems: string[];
}

interface Asset {
  name: string;
  url: string;
  size?: number;
}

interface Release {
  tag_name: string;
  name?: string;
  published_at?: string;
  target_commitish?: string;
  prerelease?: boolean;
  assets: Asset[];
}

interface Manifest {
  [tag: string]: { release: string; published_at?: string; files: { name: string; sha256: string; size: number }[] };
}

const MANIFEST = '.evsiu-releases.json';
const STATUS = '.fetch-status.json';
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PACKAGE = /\.(apk|ipk|wgt)$/i;
/** which device's package a file is. A kind is only ever replaced by the same kind, never dropped (see `kept`). */
export function kindOf(name: string): string {
  if (/\.wgt$/i.test(name)) return 'samsung';
  if (/\.ipk$/i.test(name)) return 'lg';
  const debug = /-debug\.apk$/i.test(name) ? '-debug' : '';
  // the same rule the server uses to tell them apart (clients/server/apk-routes.ts engineOf)
  if (/(^|[-_.])home([-_.]|$)/i.test(name)) return `home${debug}`;
  if (/(^|[-_.])gecko([-_.]|$)/i.test(name)) return `gecko${debug}`;
  return `standard${debug}`;
}
const RETRY_MS = 30 * 60_000;
const SUMS_NAME = /^SHA256SUMS(-[a-z0-9]+)?$/;

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): FetchOptions & { intervalMs: number } {
  return {
    token: env.GITHUB_RELEASE_TOKEN ?? '',
    anonymous: env.APK_ANONYMOUS === 'on',
    repo: env.GITHUB_RELEASE_REPO || 'evsiu/evsiu-cinema',
    tags: (env.APK_RELEASE_TAGS || 'android-latest,tv-latest').split(',').map((s) => s.trim()).filter(Boolean),
    dir: env.APK_DIR || '/apk',
    apiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    includeDebug: env.APK_INCLUDE_DEBUG === 'true',
    intervalMs: parseInterval(env.APK_FETCH_INTERVAL || '6h'),
  };
}

export function parseInterval(s: string): number {
  const m = /^(\d+)\s*(s|m|h|d)?$/.exec(s.trim());
  if (!m) throw new Error(`APK_FETCH_INTERVAL: cannot parse "${s}" (use e.g. 6h, 30m, 3600)`);
  const n = Number(m[1]);
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[(m[2] ?? 's') as 's' | 'm' | 'h' | 'd'];
  return Math.max(60, n * unit) * 1000;
}

export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(?:\.\/)?(\S.*)$/i.exec(line.trim());
    if (m) sums.set(m[2]!.trim(), m[1]!.toLowerCase());
  }
  return sums;
}

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

function readJson<T>(path: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** the longest one download may take: the Zidoo's build (about 340 MB) on a slow home line needs far more than 10 minutes */
export const DOWNLOAD_MS = 60 * 60_000;

function writeAtomic(path: string, data: string | Uint8Array, mode = 0o644): void {
  const tmp = `${path}.part`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, path);
}

export async function fetchReleases(o: FetchOptions): Promise<FetchReport> {
  const rep: FetchReport = { ok: true, disabled: false, downloaded: [], unchanged: [], removed: [], kept: [], problems: [] };
  mkdirSync(o.dir, { recursive: true });
  if (!o.token && !o.anonymous) {
    rep.disabled = true;
    writeStatus(o.dir, rep);
    return rep;
  }
  if (o.token) registerSecret(o.token);
  const f = o.fetchImpl ?? fetch;
  const auth: Record<string, string> = { 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'evsiu-apk-fetch', ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) };

  const open = async (asset: Asset): Promise<Response> => {
    // the asset API answers 302 to a short-lived storage URL: follow it WITHOUT the token
    let res = await f(asset.url, { headers: { ...auth, Accept: 'application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`${asset.name}: redirect without Location`);
      res = await f(loc, { headers: { 'User-Agent': 'evsiu-apk-fetch' }, signal: AbortSignal.timeout(DOWNLOAD_MS) });
    }
    if (!res.ok) throw new Error(`${asset.name}: HTTP ${res.status}`);
    return res;
  };
  /** straight to disk, hashed on the way: the Zidoo's build is about 340 MB and this container has 256 MB */
  const downloadTo = async (asset: Asset, path: string): Promise<{ sha256: string; size: number }> => {
    const res = await open(asset);
    if (!res.body) throw new Error(`${asset.name}: empty answer`);
    const h = createHash('sha256');
    let size = 0;
    const count = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        h.update(chunk);
        size += chunk.length;
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), count, createWriteStream(path, { mode: 0o644 }));
    return { sha256: h.digest('hex'), size };
  };

  const manifestPath = join(o.dir, MANIFEST);
  const manifest = readJson<Manifest>(manifestPath, {});
  for (const tag of o.tags) {
    const path = tag === 'latest' ? `/repos/${o.repo}/releases/latest` : `/repos/${o.repo}/releases/tags/${encodeURIComponent(tag)}`;
    let release: Release;
    try {
      const res = await f(`${o.apiUrl}${path}`, { headers: { ...auth, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) throw new Error(`release "${tag}" not found (CI has not published it yet, or the token cannot read ${o.repo})`);
      if (res.status === 401 || res.status === 403) throw new Error(`release "${tag}": HTTP ${res.status} — GITHUB_RELEASE_TOKEN expired or lacks Contents: read on ${o.repo}`);
      if (!res.ok) throw new Error(`release "${tag}": HTTP ${res.status}`);
      release = (await res.json()) as Release;
    } catch (e) {
      rep.problems.push((e as Error).message);
      continue;
    }
    // SHA256SUMS, or one per workflow on a shared versioned release (SHA256SUMS-android, SHA256SUMS-tv)
    const sumsAssets = release.assets.filter((a) => SUMS_NAME.test(a.name));
    if (!sumsAssets.length) {
      rep.problems.push(`release "${tag}" has no SHA256SUMS asset: nothing is installed without a checksum`);
      continue;
    }
    const sums = new Map<string, string>();
    let sumsOk = true;
    for (const sa of sumsAssets) {
      try {
        for (const [k, v] of parseSums(await (await open(sa)).text())) sums.set(k, v);
      } catch (e) {
        rep.problems.push(`release "${tag}": ${sa.name}: ${(e as Error).message}`);
        sumsOk = false;
      }
    }
    if (!sumsOk) continue;
    const files: Manifest[string]['files'] = [];
    let tagOk = true;
    for (const a of release.assets) {
      if (!PACKAGE.test(a.name)) continue;
      if (!o.includeDebug && /-debug\.apk$/i.test(a.name)) continue;
      if (!SAFE_NAME.test(a.name)) {
        rep.problems.push(`release "${tag}": refusing asset name ${JSON.stringify(a.name)}`);
        tagOk = false;
        continue;
      }
      const want = sums.get(a.name);
      if (!want) {
        rep.problems.push(`release "${tag}": ${a.name} is not listed in SHA256SUMS — skipped`);
        tagOk = false;
        continue;
      }
      const dest = join(o.dir, a.name);
      if (existsSync(dest) && (await sha256File(dest)) === want) {
        rep.unchanged.push(a.name);
        files.push({ name: a.name, sha256: want, size: a.size ?? 0 });
        continue;
      }
      const part = `${dest}.part`;
      try {
        const { sha256: got, size } = await downloadTo(a, part);
        if (got !== want) {
          rep.problems.push(`release "${tag}": ${a.name} checksum mismatch (got ${got.slice(0, 12)}…, SHA256SUMS says ${want.slice(0, 12)}…) — not installed`);
          tagOk = false;
          continue;
        }
        renameSync(part, dest);
        rep.downloaded.push(a.name);
        files.push({ name: a.name, sha256: want, size });
      } catch (e) {
        rep.problems.push(`release "${tag}": ${(e as Error).message}`);
        tagOk = false;
      } finally {
        rmSync(part, { force: true });
      }
    }
    if (!files.length) {
      rep.problems.push(`release "${tag}" has no installable package (.apk/.ipk/.wgt) listed in SHA256SUMS`);
      continue;
    }
    // files this tag delivered last time but not any more (a new version's name, a renamed asset) are removed — never other
    // files, and never the last package of a kind: a release appears minutes before its TV apps are built, and one whose
    // Android build failed has none, so the apps we have are served until their successors are here
    {
      const keep = new Set([...files.map((x) => x.name), ...Object.entries(manifest).filter(([t]) => t !== tag).flatMap(([, m]) => m.files.map((x) => x.name))]);
      for (const old of manifest[tag]?.files ?? []) {
        if (keep.has(old.name) || !SAFE_NAME.test(old.name) || !existsSync(join(o.dir, old.name))) continue;
        const kind = kindOf(old.name);
        const replaced = kind.endsWith('-debug') || files.some((x) => kindOf(x.name) === kind);
        if (!tagOk || !replaced) {
          rep.kept.push(old.name);
          files.push(old);
          if (!replaced) rep.problems.push(`release "${tag}" (${release.tag_name}) has no ${kind} package (yet): keeping ${old.name}`);
        } else {
          unlinkSync(join(o.dir, old.name));
          rep.removed.push(old.name);
        }
      }
    }
    manifest[tag] = { release: release.tag_name, published_at: release.published_at, files };
  }
  writeAtomic(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  rep.ok = rep.problems.length === 0;
  writeStatus(o.dir, rep);
  return rep;
}

function writeStatus(dir: string, rep: FetchReport): void {
  const prev = readJson<{ lastOk?: string }>(join(dir, STATUS), {});
  const now = new Date().toISOString();
  writeAtomic(join(dir, STATUS), JSON.stringify({ lastRun: now, lastOk: rep.ok && !rep.disabled ? now : prev.lastOk ?? null, disabled: rep.disabled, problems: rep.problems }, null, 2) + '\n');
}

/** healthcheck: healthy when disabled, or when the last good pass is within two intervals + 1 h */
export function checkStatus(dir: string, intervalMs: number, now = Date.now()): { healthy: boolean; reason: string } {
  const s = readJson<{ lastRun?: string; lastOk?: string | null; disabled?: boolean; problems?: string[] }>(join(dir, STATUS), {});
  if (!s.lastRun) return { healthy: true, reason: 'no pass yet' };
  if (s.disabled) return { healthy: true, reason: 'disabled (GITHUB_RELEASE_TOKEN not set)' };
  const age = s.lastOk ? now - Date.parse(s.lastOk) : Infinity;
  if (age <= 2 * intervalMs + 3600_000) return { healthy: true, reason: `last good pass ${Math.round(age / 60_000)} min ago` };
  return { healthy: false, reason: `no good pass for ${s.lastOk ? Math.round(age / 3600_000) + ' h' : 'ever'}: ${(s.problems ?? []).join('; ')}` };
}

export function printReport(rep: FetchReport): void {
  if (rep.disabled) {
    out('fetch-apk: GITHUB_RELEASE_TOKEN not set — nothing to do (RUNBOOK §11 "TV apps")');
    return;
  }
  for (const n of rep.downloaded) out(`  + ${n} (SHA256 verified)`);
  for (const n of rep.removed) out(`  - ${n} (no longer in its release)`);
  for (const n of rep.kept) out(`  = ${n} (kept)`);
  if (rep.unchanged.length) out(`  = ${rep.unchanged.length} unchanged: ${rep.unchanged.join(', ')}`);
  for (const p of rep.problems) out(`  ! ${p}`);
}

export async function fetchApkMain(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const o = optionsFromEnv(env);
  if (argv.includes('--check')) {
    const r = checkStatus(o.dir, o.intervalMs);
    out(`fetch-apk: ${r.healthy ? 'healthy' : 'UNHEALTHY'} — ${r.reason}`);
    return r.healthy ? 0 : 1;
  }
  const once = async () => {
    const rep = await fetchReleases(o).catch((e: Error) => ({ ok: false, disabled: false, downloaded: [], unchanged: [], removed: [], kept: [], problems: [e.message] }) as FetchReport);
    out(`fetch-apk ${new Date().toISOString()} — ${o.repo} [${o.tags.join(', ')}] → ${o.dir}`);
    printReport(rep);
    return rep;
  };
  if (!argv.includes('--loop')) return (await once()).ok ? 0 : 1;
  for (;;) {
    const rep = await once();
    await new Promise((r) => setTimeout(r, rep.ok || rep.disabled ? o.intervalMs : Math.min(o.intervalMs, RETRY_MS)));
  }
}
