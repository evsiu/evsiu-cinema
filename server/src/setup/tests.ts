// Settings > Setup "Test" buttons: one quick read-only call per service with the values given. The answer is ours
// (worked / wrong key / not reachable), never the upstream body, and never contains a value.
// Addresses come from an admin, but are still fenced: http(s) only, no redirects, no link-local / metadata hosts,
// 6 s timeout. TMDB always goes to TMDB's own API host.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { NntpClient, nntpConfigFromEnv, redactor } from '../usenet/nntp';
import { addIndexer, indexerWant, testIndexer } from './indexer';

export interface TestResult {
  ok: boolean;
  /** short, plain words for the page */
  detail: string;
  /** works, but not all of it (one of two indexers paused) */
  warn?: boolean;
}

type Get = (name: string) => string | undefined;

const TIMEOUT = 6000;

/** 169.254/16, fe80::/10, 0.0.0.0, ::, and the cloud metadata names: never a media server */
export function blockedAddress(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v === '0.0.0.0' || v === '::' || v.startsWith('169.254.') || /^fe[89ab][0-9a-f]:/.test(v) || v.startsWith('::ffff:169.254.')) return true;
  return false;
}

export async function guardUrl(raw: string): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad scheme');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^metadata(\.google\.internal)?$/i.test(host)) throw new Error('blocked');
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (!ips.length || ips.some(blockedAddress)) throw new Error('blocked');
  return u;
}

const words = (status: number): TestResult =>
  status === 401 || status === 403 ? { ok: false, detail: 'Wrong key' } : status === 404 ? { ok: false, detail: 'Not this service at that address' } : { ok: false, detail: `Answered ${status}` };

async function call(fetchImpl: typeof fetch, base: string, path: string, headers: Record<string, string>): Promise<Response | TestResult> {
  let u: URL;
  try {
    u = await guardUrl(base);
  } catch (e) {
    return { ok: false, detail: (e as Error).message === 'blocked' ? 'That address isn’t allowed' : 'Can’t find that address' };
  }
  try {
    const r = await fetchImpl(new URL(path.replace(/^\//, ''), u.href.endsWith('/') ? u.href : `${u.href}/`), { headers, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
    if (r.status >= 300 && r.status < 400) return { ok: false, detail: 'It redirects: use the final address' };
    return r;
  } catch {
    return { ok: false, detail: 'Not reachable' };
  }
}

/** a GET that only has to answer 2xx with the key */
async function simple(fetchImpl: typeof fetch, base: string | undefined, path: string, headers: Record<string, string>, good: string): Promise<TestResult> {
  if (!base) return { ok: false, detail: 'Add the address' };
  const r = await call(fetchImpl, base, path, headers);
  if (!(r instanceof Response)) return r;
  await r.body?.cancel().catch(() => undefined);
  return r.ok ? { ok: true, detail: good } : words(r.status);
}

const arr = (url: string, apiKey: string, v: 'v1' | 'v3' = 'v3') => ({ url, path: `/api/${v}/system/status`, headers: { 'X-Api-Key': apiKey } });

/** save: for the indexer, add it to Prowlarr instead of only testing it */
export async function runSetupTest(group: string, get: Get, fetchImpl: typeof fetch = fetch, save = false): Promise<TestResult> {
  const need = (...names: string[]) => names.find((n) => !get(n));
  const keyed = async (urlName: string, keyName: string, v: 'v1' | 'v3' = 'v3'): Promise<TestResult> => {
    const missing = need(urlName, keyName);
    if (missing) return { ok: false, detail: missing === urlName ? 'Add the address' : 'Add the key' };
    const a = arr(get(urlName)!, get(keyName)!, v);
    return simple(fetchImpl, a.url, a.path, a.headers, 'Connected');
  };
  switch (group) {
    case 'jellyfin': {
      if (!get('JELLYFIN_URL')) return { ok: false, detail: 'Add the address' };
      if (!get('JELLYFIN_API_KEY')) return { ok: false, detail: 'Add the key' };
      // the Authorization header, not X-Emby-Token: a new Jellyfin (EnableLegacyAuthorization false) refuses the old headers
      return simple(fetchImpl, get('JELLYFIN_URL'), '/System/Info', { Authorization: `MediaBrowser Token="${get('JELLYFIN_API_KEY')!}"` }, 'Connected');
    }
    case 'seerr': {
      if (!get('SEERR_URL')) return { ok: false, detail: 'Add the address' };
      if (!get('SEERR_API_KEY')) return { ok: false, detail: 'Add the key' };
      return simple(fetchImpl, get('SEERR_URL'), '/api/v1/settings/main', { 'X-Api-Key': get('SEERR_API_KEY')! }, 'Connected');
    }
    case 'tmdb': {
      const t = get('TMDB_READ_TOKEN');
      if (!t) return { ok: false, detail: 'Add the token' };
      // fixed host: the token only ever goes to TMDB
      try {
        const r = await fetchImpl('https://api.themoviedb.org/3/configuration', { headers: { Authorization: `Bearer ${t}` }, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
        await r.body?.cancel().catch(() => undefined);
        return r.ok ? { ok: true, detail: 'Connected' } : r.status === 401 ? { ok: false, detail: 'Wrong token (use the long read access token)' } : words(r.status);
      } catch {
        return { ok: false, detail: 'TMDB not reachable' };
      }
    }
    case 'radarr': return keyed('RADARR_URL', 'RADARR_API_KEY');
    case 'sonarr': return keyed('SONARR_URL', 'SONARR_API_KEY');
    case 'sportarr': return keyed('SPORTARR_URL', 'SPORTARR_API_KEY');
    case 'prowlarr': {
      const missing = need('PROWLARR_URL', 'PROWLARR_API_KEY');
      if (missing) return { ok: false, detail: missing === 'PROWLARR_URL' ? 'Add the address' : 'Add the key' };
      const r = await call(fetchImpl, get('PROWLARR_URL')!, '/api/v1/indexer', { 'X-Api-Key': get('PROWLARR_API_KEY')! });
      if (!(r instanceof Response)) return r;
      if (!r.ok) return words(r.status);
      const list = (await r.json().catch(() => [])) as Array<{ id?: number; name?: string; enable?: boolean }>;
      const enabled = Array.isArray(list) ? list.filter((x) => x?.enable !== false) : [];
      if (!enabled.length) return { ok: false, detail: 'No Usenet indexer yet: add it in Setup › Usenet indexer' };
      // an indexer Prowlarr has paused (wrong API key, the daily limit of a free plan, the site down) finds nothing until it is back
      const st = await call(fetchImpl, get('PROWLARR_URL')!, '/api/v1/indexerstatus', { 'X-Api-Key': get('PROWLARR_API_KEY')! });
      const status = st instanceof Response && st.ok ? ((await st.json().catch(() => [])) as Array<{ indexerId?: number; disabledTill?: string }>) : [];
      const now = Date.now();
      const paused = enabled.filter((x) => Array.isArray(status) && status.some((s) => s?.indexerId === x.id && s.disabledTill && Date.parse(s.disabledTill) > now));
      if (paused.length === enabled.length) return { ok: false, detail: `${paused.map((x) => x.name ?? 'Indexer').join(', ')} paused by Prowlarr after errors (its connection, API key or daily limit)` };
      const on = enabled.length - paused.length;
      return { ok: true, detail: `${on} indexer${on === 1 ? '' : 's'} on${paused.length ? ` (${paused.length} paused)` : ''}`, ...(paused.length ? { warn: true } : {}) };
    }
    case 'indexer': {
      const missing = need('PROWLARR_URL', 'PROWLARR_API_KEY');
      if (missing) return { ok: false, detail: 'Set up the Prowlarr row first' };
      if (!get('USENET_INDEXER_NAME')) return { ok: false, detail: 'Add the indexer name' };
      if (!get('USENET_INDEXER_API_KEY')) return { ok: false, detail: 'Add the key' };
      try {
        await guardUrl(get('PROWLARR_URL')!);
      } catch {
        return { ok: false, detail: 'Prowlarr address isn’t allowed' };
      }
      return (save ? addIndexer : testIndexer)(fetchImpl, { url: get('PROWLARR_URL')!, key: get('PROWLARR_API_KEY')! }, indexerWant(get('USENET_INDEXER_NAME')!, get('USENET_INDEXER_API_KEY')!));
    }
    case 'altmount': {
      const missing = need('ALTMOUNT_URL', 'ALTMOUNT_API_KEY');
      if (missing) return { ok: false, detail: missing === 'ALTMOUNT_URL' ? 'Add the address' : 'Add the key' };
      // its SABnzbd API: the one route where upstream AltMount takes the API key (/api/* wants a signed-in user)
      const r = await call(fetchImpl, get('ALTMOUNT_URL')!, `/sabnzbd/api?mode=queue&output=json&apikey=${encodeURIComponent(get('ALTMOUNT_API_KEY')!)}`, {});
      if (!(r instanceof Response)) return r;
      if (!r.ok) return words(r.status);
      const j = (await r.json().catch(() => null)) as { status?: boolean; error?: string } | null;
      if (!j) return { ok: false, detail: 'Not this service at that address' };
      return j.status === false ? { ok: false, detail: /key/i.test(j.error ?? '') ? 'Wrong key' : (j.error ?? 'Refused').slice(0, 80) } : { ok: true, detail: 'Connected' };
    }
    case 'usenet': {
      const env: NodeJS.ProcessEnv = { NNTP_HOST: get('NNTP_HOST'), NNTP_PORT: get('NNTP_PORT'), NNTP_USER: get('NNTP_USER'), NNTP_PASS: get('NNTP_PASS'), NNTP_TLS: get('NNTP_TLS') ?? 'on', NNTP_RETRIES: '0', NNTP_PROBE_CONNS: '1' };
      const cfg = nntpConfigFromEnv(env);
      if (!cfg) return { ok: false, detail: 'Add the server' };
      try {
        await guardUrl(`http://${cfg.host.includes(':') ? `[${cfg.host}]` : cfg.host}/`);
      } catch (e) {
        return { ok: false, detail: (e as Error).message === 'blocked' ? 'That address isn’t allowed' : 'Can’t find that server' };
      }
      const c = new NntpClient({ ...cfg, connectTimeoutMs: TIMEOUT, cmdTimeoutMs: TIMEOUT });
      const redact = redactor(cfg);
      try {
        const r = await c.ping();
        if (r.ok) return { ok: true, detail: 'Signed in' };
        const d = redact(r.detail ?? '');
        return { ok: false, detail: /48[12]|auth/i.test(d) ? 'Wrong user or password' : /too many/i.test(d) ? 'Too many connections in use' : 'Not reachable' };
      } catch {
        return { ok: false, detail: 'Not reachable' };
      } finally {
        await c.close().catch(() => undefined);
      }
    }
    default:
      return { ok: false, detail: 'Nothing to test' };
  }
}
