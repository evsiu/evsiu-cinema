// Round 8 (ops): `evsiu-setup fetch-apk` against a fake GitHub REST API (private-repo release assets: the asset API
// answers 302 to a storage URL that must be fetched WITHOUT the token), SHA256SUMS verification and the healthcheck.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchReleases, kindOf, checkStatus, parseSums, parseInterval, fetchApkMain, type FetchOptions } from '../src/fetch-apk.js';
import { setSink } from '../src/log.js';

const TOKEN = 'github_pat_11AAAAtesttoken0000000000000000';
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

interface FakeAsset {
  name: string;
  body: Buffer;
}
const releases: Record<string, FakeAsset[]> = {};
const seen: { path: string; auth: string | undefined }[] = [];
let server: Server;
let api = '';

function sums(assets: FakeAsset[], name = 'SHA256SUMS-android', tamper?: string): FakeAsset {
  return { name, body: Buffer.from(assets.map((a) => `${a.name === tamper ? '0'.repeat(64) : sha(a.body)}  ${a.name}`).join('\n') + '\n') };
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    seen.push({ path: u.pathname, auth: req.headers.authorization });
    const authed = req.headers.authorization === `Bearer ${TOKEN}`;
    let m = /^\/repos\/evsiu\/evsiu-cinema\/releases\/tags\/([^/]+)$/.exec(u.pathname);
    if (m || u.pathname === '/repos/evsiu/evsiu-cinema/releases/latest') {
      if (!authed) return res.writeHead(401).end('{"message":"Bad credentials"}');
      const tag = m ? decodeURIComponent(m[1]!) : 'v1.2.3';
      const assets = releases[tag];
      if (!assets) return res.writeHead(404).end('{"message":"Not Found"}');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ tag_name: tag, published_at: '2026-10-17T00:00:00Z', prerelease: tag.endsWith('-latest'), assets: assets.map((a, i) => ({ id: i, name: a.name, size: a.body.length, url: `${api}/repos/evsiu/evsiu-cinema/releases/assets/${tag}/${encodeURIComponent(a.name)}` })) }));
    }
    m = /^\/repos\/evsiu\/evsiu-cinema\/releases\/assets\/([^/]+)\/([^/]+)$/.exec(u.pathname);
    if (m) {
      if (!authed || req.headers.accept !== 'application/octet-stream') return res.writeHead(404).end();
      return res.writeHead(302, { location: `${api}/storage/${m[1]}/${m[2]}?sig=abc` }).end();
    }
    m = /^\/storage\/([^/]+)\/([^/]+)$/.exec(u.pathname);
    if (m) {
      // signed storage URLs reject an Authorization header (as S3 does when a second auth method is present)
      if (req.headers.authorization) return res.writeHead(400).end('<Error>Only one auth mechanism allowed</Error>');
      const a = releases[m[1]!]?.find((x) => x.name === decodeURIComponent(m![2]!));
      if (!a) return res.writeHead(404).end();
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(a.body);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const apk = Buffer.from('PK\u0003\u0004 release apk v1');
const debugApk = Buffer.from('PK\u0003\u0004 debug apk v1');
const wgt = Buffer.from('PK\u0003\u0004 tizen wgt');
const ipk = Buffer.from('!<arch>\n webos ipk 1.0.0');

let dir: string;
let opts: FetchOptions;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'evsiu-apk-'));
  opts = { token: TOKEN, repo: 'evsiu/evsiu-cinema', tags: ['android-latest', 'tv-latest'], dir, apiUrl: api, includeDebug: false };
  const a = [{ name: 'evsiu-cinema-androidtv.apk', body: apk }, { name: 'evsiu-cinema-androidtv-debug.apk', body: debugApk }];
  releases['android-latest'] = [...a, sums(a)];
  const t = [{ name: 'evsiu-cinema-tizen-unsigned.wgt', body: wgt }, { name: 'com.evsiu.cinema_1.0.0_all.ipk', body: ipk }];
  releases['tv-latest'] = [...t, sums(t, 'SHA256SUMS-tv')];
  seen.length = 0;
});

describe('fetch-apk', () => {
  it('installs every verified package (not the debug APK), never sends the token to the storage host', async () => {
    const r = await fetchReleases(opts);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.downloaded.sort()).toEqual(['com.evsiu.cinema_1.0.0_all.ipk', 'evsiu-cinema-androidtv.apk', 'evsiu-cinema-tizen-unsigned.wgt']);
    expect(readFileSync(join(dir, 'evsiu-cinema-androidtv.apk'))).toEqual(apk);
    expect(existsSync(join(dir, 'evsiu-cinema-androidtv-debug.apk'))).toBe(false);
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([]);
    const storage = seen.filter((s) => s.path.startsWith('/storage/'));
    expect(storage.length).toBeGreaterThanOrEqual(5);
    expect(storage.every((s) => s.auth === undefined)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(dir, '.evsiu-releases.json'), 'utf8'));
    expect(manifest['android-latest'].files.map((f: any) => f.sha256)).toEqual([sha(apk)]);
    expect(checkStatus(dir, parseInterval('6h')).healthy).toBe(true);
  });

  it('a second pass downloads nothing; a new build replaces the file atomically', async () => {
    await fetchReleases(opts);
    const again = await fetchReleases(opts);
    expect(again.downloaded).toEqual([]);
    expect(again.unchanged.length).toBe(3);
    const apk2 = Buffer.from('PK\u0003\u0004 release apk v2');
    const a = [{ name: 'evsiu-cinema-androidtv.apk', body: apk2 }];
    releases['android-latest'] = [...a, sums(a)];
    const third = await fetchReleases(opts);
    expect(third.downloaded).toEqual(['evsiu-cinema-androidtv.apk']);
    expect(readFileSync(join(dir, 'evsiu-cinema-androidtv.apk'))).toEqual(apk2);
  });

  it('a checksum mismatch (or an asset missing from SHA256SUMS) installs nothing and keeps the old file', async () => {
    await fetchReleases(opts);
    const evil = Buffer.from('PK\u0003\u0004 tampered');
    const a = [{ name: 'evsiu-cinema-androidtv.apk', body: evil }];
    // SHA256SUMS lists the real new build, the asset served is something else (corrupted / swapped in transit)
    releases['android-latest'] = [...a, { name: 'SHA256SUMS-android', body: Buffer.from(`${sha(Buffer.from('the real v2'))}  evsiu-cinema-androidtv.apk\n`) }];
    const r = await fetchReleases(opts);
    expect(r.ok).toBe(false);
    expect(r.problems.join('\n')).toMatch(/evsiu-cinema-androidtv\.apk checksum mismatch/);
    expect(readFileSync(join(dir, 'evsiu-cinema-androidtv.apk'))).toEqual(apk);
    releases['android-latest'] = [{ name: 'extra.apk', body: evil }, ...a, sums(a)];
    const r2 = await fetchReleases(opts);
    expect(r2.problems.join('\n')).toMatch(/extra\.apk is not listed in SHA256SUMS/);
    expect(existsSync(join(dir, 'extra.apk'))).toBe(false);
  });

  it('refuses a release without SHA256SUMS, reports 401 and 404 clearly, and goes unhealthy after missed passes', async () => {
    releases['android-latest'] = [{ name: 'evsiu-cinema-androidtv.apk', body: apk }];
    delete releases['tv-latest'];
    const r = await fetchReleases(opts);
    expect(r.problems).toEqual(['release "android-latest" has no SHA256SUMS asset: nothing is installed without a checksum', 'release "tv-latest" not found (CI has not published it yet, or the token cannot read evsiu/evsiu-cinema)']);
    expect(existsSync(join(dir, 'evsiu-cinema-androidtv.apk'))).toBe(false);
    const bad = await fetchReleases({ ...opts, token: 'expired' });
    expect(bad.problems[0]).toMatch(/HTTP 401 — GITHUB_RELEASE_TOKEN expired or lacks Contents: read/);
    expect(checkStatus(dir, parseInterval('6h')).healthy).toBe(false);
    expect(checkStatus(dir, parseInterval('6h')).reason).toMatch(/no good pass for ever/);
  });

  it('removes a file its release no longer ships (renamed asset), never anything else in the folder', async () => {
    writeFileSync(join(dir, 'hand-copied.apk'), 'x');
    await fetchReleases(opts);
    const t = [{ name: 'evsiu-cinema-tizen-unsigned.wgt', body: wgt }, { name: 'com.evsiu.cinema_1.1.0_all.ipk', body: ipk }];
    releases['tv-latest'] = [...t, sums(t, 'SHA256SUMS-tv')];
    const r = await fetchReleases(opts);
    expect(r.removed).toEqual(['com.evsiu.cinema_1.0.0_all.ipk']);
    expect(existsSync(join(dir, 'com.evsiu.cinema_1.1.0_all.ipk'))).toBe(true);
    expect(existsSync(join(dir, 'hand-copied.apk'))).toBe(true);
  });

  it('a release whose TV apps are not there yet (or whose Android build failed) never takes the working apps away', async () => {
    const pack = (v: string) => [
      { name: `evsiu-cinema-androidtv-${v}.apk`, body: Buffer.from(`PK standard ${v}`) },
      { name: `evsiu-cinema-androidtv-gecko-${v}.apk`, body: Buffer.from(`PK gecko ${v}`) },
      { name: `evsiu-home-${v}.apk`, body: Buffer.from(`PK home ${v}`) },
    ];
    const lg = (v: string) => [{ name: `com.evsiu.cinema_${v}_all.ipk`, body: Buffer.from(`ipk ${v}`) }];
    const o = { ...opts, tags: ['latest'] };
    const apks = () => readdirSync(dir).filter((f) => /\.(apk|ipk)$/.test(f)).sort();
    releases['v1.2.3'] = [...pack('1.2.3'), sums(pack('1.2.3')), ...lg('1.2.3'), sums(lg('1.2.3'), 'SHA256SUMS-tv')];
    expect((await fetchReleases(o)).ok).toBe(true);
    // the next release: LG is built first, no Android package yet
    releases['v1.2.3'] = [...lg('1.2.4'), sums(lg('1.2.4'), 'SHA256SUMS-tv')];
    for (let pass = 0; pass < 2; pass++) {
      const r = await fetchReleases(o);
      expect(r.ok).toBe(false); // the loop looks again within 30 min
      expect(r.problems.join('\n')).toMatch(/no gecko package \(yet\): keeping evsiu-cinema-androidtv-gecko-1\.2\.3\.apk/);
      expect(apks()).toEqual(['com.evsiu.cinema_1.2.4_all.ipk', 'evsiu-cinema-androidtv-1.2.3.apk', 'evsiu-cinema-androidtv-gecko-1.2.3.apk', 'evsiu-home-1.2.3.apk']);
    }
    // then the Android build arrives: the old ones go, each replaced by its own kind
    releases['v1.2.3'] = [...lg('1.2.4'), sums(lg('1.2.4'), 'SHA256SUMS-tv'), ...pack('1.2.4'), sums(pack('1.2.4'))];
    const done = await fetchReleases(o);
    expect(done.ok).toBe(true);
    expect(apks()).toEqual(['com.evsiu.cinema_1.2.4_all.ipk', 'evsiu-cinema-androidtv-1.2.4.apk', 'evsiu-cinema-androidtv-gecko-1.2.4.apk', 'evsiu-home-1.2.4.apk']);
  });

  it('tells every device package apart', () => {
    expect(['evsiu-cinema-androidtv.apk', 'evsiu-cinema-androidtv-gecko-0.1.0-main.287.apk', 'evsiu-home-1.0.9.apk', 'evsiu-home.apk', 'a.wgt', 'b.ipk', 'evsiu-cinema-androidtv-1.2.3-debug.apk'].map(kindOf))
      .toEqual(['standard', 'gecko', 'home', 'home', 'samsung', 'lg', 'standard-debug']);
  });

  it('"latest" follows the newest versioned release; APK_INCLUDE_DEBUG adds the debug build', async () => {
    const a = [{ name: 'evsiu-cinema-androidtv-1.2.3.apk', body: apk }, { name: 'evsiu-cinema-androidtv-1.2.3-debug.apk', body: debugApk }];
    releases['v1.2.3'] = [...a, sums(a)];
    const r = await fetchReleases({ ...opts, tags: ['latest'], includeDebug: true });
    expect(r.downloaded.sort()).toEqual(['evsiu-cinema-androidtv-1.2.3-debug.apk', 'evsiu-cinema-androidtv-1.2.3.apk']);
  });

  it('without a token it is disabled (healthy, no request made); the CLI never prints the token', async () => {
    const r = await fetchReleases({ ...opts, token: '' });
    expect(r.disabled).toBe(true);
    expect(seen).toEqual([]);
    expect(checkStatus(dir, parseInterval('6h'))).toMatchObject({ healthy: true });
    const lines: string[] = [];
    setSink({ write: (l) => lines.push(l) });
    try {
      const code = await fetchApkMain([], { GITHUB_RELEASE_TOKEN: TOKEN, GITHUB_API_URL: api, APK_DIR: dir, APK_RELEASE_TAGS: 'android-latest' });
      expect(code).toBe(0);
      const check = await fetchApkMain(['--check'], { APK_DIR: dir, APK_FETCH_INTERVAL: '6h' });
      expect(check).toBe(0);
    } finally {
      setSink({ write: (l) => process.stdout.write(l + '\n') });
    }
    expect(lines.join('\n')).toContain('evsiu-cinema-androidtv.apk (SHA256 verified)');
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('APK_ANONYMOUS=on (a public repo, home installs): asks without a token, sends no Authorization header', async () => {
    const r = await fetchReleases({ ...opts, token: '', anonymous: true });
    expect(r.disabled).toBe(false);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x) => x.auth === undefined)).toBe(true);
  });

  it('parses sha256sum output (./ prefixes, binary marker) and intervals', () => {
    const h = 'a'.repeat(64);
    expect([...parseSums(`${h}  ./x.apk\n${h} *y.ipk\nnot a line\n`)]).toEqual([['x.apk', h], ['y.ipk', h]]);
    expect(parseInterval('6h')).toBe(21_600_000);
    expect(parseInterval('30m')).toBe(1_800_000);
    expect(parseInterval('5')).toBe(60_000); // floor: one minute
    expect(() => parseInterval('soon')).toThrow(/APK_FETCH_INTERVAL/);
  });
});
