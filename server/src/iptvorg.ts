// Free live TV from iptv-org (github.com/iptv-org): their open channel + stream database becomes ONE curated M3U that
// Jellyfin's Live TV reads as an M3U tuner (so channels, the guide, favourites, recording and the player all work as
// for any other tuner). Nothing is stored beyond one small playlist file: iptv-org only links to public streams.
//   data:  https://iptv-org.github.io/api/{channels,streams}.json  (daily-updated)
//   we:    drop closed / adult channels, keep the chosen countries / languages / categories, take the best stream per
//          channel, skip streams that need a custom user-agent or referrer (Jellyfin's M3U tuner can't send them),
//          probe each playlist (dead links are the norm) and publish only the ones that answered.
//   guide: optional IPTV_EPG_URL (XMLTV, e.g. your own ghcr.io/iptv-org/epg container); channels carry tvg-id so it matches.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface IptvConfig {
  enabled: boolean;
  /** ISO 3166 alpha-2, upper-case ("US,CA,GB"); empty = every country */
  countries: string[];
  /** ISO 639-3 / iptv-org language codes ("eng,spa"); empty = any */
  languages: string[];
  /** categories to leave out (adult is always left out) */
  excludeCategories: string[];
  maxChannels: number;
  /** how the Jellyfin container reaches this server, e.g. http://evsiu-cinema:3000 */
  selfUrl: string;
  epgUrl?: string;
  refreshHours: number;
  probe: boolean;
}

export function iptvConfigFromEnv(env: NodeJS.ProcessEnv, port: number): IptvConfig {
  const list = (v: string | undefined, up = false) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => (up ? s.toUpperCase() : s.toLowerCase()));
  return {
    enabled: /^(1|on|true|yes)$/i.test(env.IPTV_ORG ?? ''),
    countries: list(env.IPTV_COUNTRIES || 'US', true),
    languages: list(env.IPTV_LANGUAGES),
    excludeCategories: list(env.IPTV_EXCLUDE || 'religious,shop,legislative'),
    maxChannels: Math.max(10, Number(env.IPTV_MAX || 700)),
    selfUrl: (env.IPTV_SELF_URL ?? `http://evsiu-cinema:${port}`).replace(/\/$/, ''),
    epgUrl: env.IPTV_EPG_URL || undefined,
    refreshHours: Math.max(1, Number(env.IPTV_REFRESH_HOURS ?? 24)),
    probe: env.IPTV_PROBE !== 'off',
  };
}

export interface IptvChannelRow { id: string; name: string; country: string; categories?: string[]; is_nsfw?: boolean; closed?: string | null; replaced_by?: unknown; network?: string | null }
export interface IptvStreamRow { channel: string | null; feed?: string | null; title?: string; url: string; quality?: string | null; user_agent?: string | null; referrer?: string | null }
export interface IptvFeedRow { channel: string; id: string; is_main?: boolean; languages?: string[] }
export interface IptvLogoRow { channel: string; url: string; in_use?: boolean }

export interface IptvEntry { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string }

const QUALITY_RANK = (q?: string | null) => {
  const n = Number(/^(\d{3,4})/.exec(q ?? '')?.[1] ?? 0);
  return n ? n - (/i$/.test(q ?? '') ? 1 : 0) : 0;
};
const BAD_URL = /^(?!https?:\/\/)|\.(?:mpd|ts|mp4)(?:\?|$)|localhost|127\.0\.0\.1|\/\/10\.|\/\/192\.168\./i;
/** the one group a channel is filed under in Jellyfin (its first meaningful category) */
const GROUP_ORDER = ['news', 'sports', 'movies', 'series', 'kids', 'animation', 'documentary', 'comedy', 'music', 'entertainment', 'lifestyle', 'cooking', 'travel', 'science', 'education', 'culture', 'weather', 'classic', 'outdoor', 'family', 'business', 'auto', 'relax', 'public', 'general'];
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function selectChannels(channels: IptvChannelRow[], streams: IptvStreamRow[], feeds: IptvFeedRow[], logos: IptvLogoRow[], cfg: Pick<IptvConfig, 'countries' | 'languages' | 'excludeCategories' | 'maxChannels'>): IptvEntry[] {
  const logoOf = new Map<string, string>();
  for (const l of logos) if (l.in_use !== false || !logoOf.has(l.channel)) logoOf.set(l.channel, l.url);
  const langsOf = new Map<string, Set<string>>();
  for (const f of feeds) for (const l of f.languages ?? []) langsOf.set(f.channel, (langsOf.get(f.channel) ?? new Set()).add(l.toLowerCase()));
  const best = new Map<string, IptvStreamRow>();
  for (const s of streams) {
    if (!s.channel || !s.url || BAD_URL.test(s.url) || s.user_agent || s.referrer) continue;
    const cur = best.get(s.channel);
    if (!cur || QUALITY_RANK(s.quality) > QUALITY_RANK(cur.quality) || (QUALITY_RANK(s.quality) === QUALITY_RANK(cur.quality) && s.url.startsWith('https') && !cur.url.startsWith('https'))) best.set(s.channel, s);
  }
  const out: IptvEntry[] = [];
  for (const c of channels) {
    const cats = c.categories ?? [];
    if (c.closed || c.replaced_by || c.is_nsfw || cats.includes('xxx')) continue;
    if (cfg.countries.length && !cfg.countries.includes(c.country)) continue;
    if (cats.some((x) => cfg.excludeCategories.includes(x))) continue;
    if (cfg.languages.length) { const ls = langsOf.get(c.id); if (ls && ![...ls].some((l) => cfg.languages.includes(l))) continue; }
    const s = best.get(c.id);
    if (!s) continue;
    const group = titleCase(GROUP_ORDER.find((g) => cats.includes(g)) ?? 'general');
    out.push({ id: c.id, name: c.name, group, country: c.country, url: s.url, quality: QUALITY_RANK(s.quality), logo: logoOf.get(c.id) });
  }
  // best first (HD before SD), stable by name, then trim
  return out.sort((a, b) => b.quality - a.quality || a.name.localeCompare(b.name)).slice(0, cfg.maxChannels).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

const esc = (s: string) => s.replace(/"/g, "'").replace(/[\r\n,]+/g, ' ');
export function buildM3u(entries: IptvEntry[]): string {
  const lines = ['#EXTM3U'];
  entries.forEach((e, i) => {
    lines.push(`#EXTINF:-1 tvg-id="${esc(e.id)}" tvg-name="${esc(e.name)}" tvg-chno="${i + 1}"${e.logo ? ` tvg-logo="${esc(e.logo)}"` : ''} group-title="${esc(e.group)}",${esc(e.name)}`, e.url);
  });
  return `${lines.join('\n')}\n`;
}

type Fetch = typeof fetch;

/** is this stream alive? An HLS playlist must answer 200 with #EXTM3U inside the first few KB (no media is downloaded). */
export async function probeStream(url: string, f: Fetch = fetch, timeoutMs = 6000): Promise<boolean> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow', headers: { range: 'bytes=0-2047', 'user-agent': 'evsiu-cinema/iptv-probe' } });
    if (!r.ok) return false;
    const head = (await r.text()).slice(0, 2048);
    return head.includes('#EXTM3U') || head.includes('#EXT-X-');
  } catch {
    return false;
  }
}

export async function probeAll(entries: IptvEntry[], f: Fetch, concurrency = 24, timeoutMs = 6000): Promise<Set<string>> {
  const alive = new Set<string>();
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
    while (i < entries.length) {
      const e = entries[i++]!;
      if (await probeStream(e.url, f, timeoutMs)) alive.add(e.id);
    }
  }));
  return alive;
}

export interface IptvStatus { enabled: boolean; channels: number; candidates: number; refreshedAt?: number; error?: string; epg: boolean; countries: string[] }

export class IptvOrg {
  private m3u = '';
  private st: IptvStatus;
  private timer?: NodeJS.Timeout;
  private busy?: Promise<IptvStatus>;
  constructor(private cfg: IptvConfig, private dir: string, private secret: string | Buffer, private fetchImpl: Fetch = fetch, private base = 'https://iptv-org.github.io/api', private log: (m: string) => void = () => undefined) {
    this.st = { enabled: cfg.enabled, channels: 0, candidates: 0, epg: !!cfg.epgUrl, countries: cfg.countries };
    try { this.m3u = readFileSync(join(dir, 'playlist.m3u'), 'utf8'); this.st.channels = (this.m3u.match(/^#EXTINF/gm) ?? []).length; } catch { /* first run */ }
  }
  /** shared secret in the playlist URL: Jellyfin reads it over the Docker network, nobody else needs it */
  key(): string { return createHash('sha256').update('iptv:').update(this.secret).digest('hex').slice(0, 24); }
  allows(k: unknown): boolean { return typeof k === 'string' && k === this.key(); }
  playlist(): string { return this.m3u; }
  /** channel name → category, read from the published playlist (Jellyfin doesn't pass the M3U group on) */
  groupOf(name: string): string | undefined {
    if (this.groups?.src !== this.m3u) {
      const map = new Map<string, string>();
      for (const m of this.m3u.matchAll(/group-title="([^"]*)",([^\n]*)/g)) map.set(m[2]!.trim().toLowerCase(), m[1]!);
      this.groups = { src: this.m3u, map };
    }
    return this.groups.map.get(name.trim().toLowerCase());
  }
  private groups?: { src: string; map: Map<string, string> };
  status(): IptvStatus { return { ...this.st }; }
  playlistUrl(): string { return `${this.cfg.selfUrl}/iptv/playlist.m3u?k=${this.key()}`; }

  private async json<T>(name: string): Promise<T> {
    const r = await this.fetchImpl(`${this.base}/${name}.json`, { signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`${name}.json: HTTP ${r.status}`);
    return (await r.json()) as T;
  }

  refresh(): Promise<IptvStatus> {
    return (this.busy ??= this.doRefresh().finally(() => { this.busy = undefined; }));
  }
  private async doRefresh(): Promise<IptvStatus> {
    if (!this.cfg.enabled) return this.st;
    try {
      const [channels, streams, feeds, logos] = await Promise.all([this.json<IptvChannelRow[]>('channels'), this.json<IptvStreamRow[]>('streams'), this.json<IptvFeedRow[]>('feeds').catch(() => [] as IptvFeedRow[]), this.json<IptvLogoRow[]>('logos').catch(() => [] as IptvLogoRow[])]);
      // probe a wider pool than we publish, so dead links don't leave holes
      const pool = selectChannels(channels, streams, feeds, logos, { ...this.cfg, maxChannels: this.cfg.maxChannels * 2 });
      const alive = this.cfg.probe ? await probeAll(pool, this.fetchImpl) : new Set(pool.map((e) => e.id));
      const live = pool.filter((e) => alive.has(e.id)).slice(0, this.cfg.maxChannels);
      if (live.length === 0 && this.m3u) throw new Error('no stream answered; keeping the previous playlist');
      this.m3u = buildM3u(live);
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, 'playlist.m3u'), this.m3u);
      this.st = { ...this.st, channels: live.length, candidates: pool.length, refreshedAt: Date.now(), error: undefined };
      this.log(`iptv-org: ${live.length} live of ${pool.length} candidates`);
    } catch (e) {
      this.st = { ...this.st, error: (e as Error).message };
      this.log(`iptv-org refresh failed: ${(e as Error).message}`);
    }
    return this.st;
  }
  start(after?: () => Promise<void>): void {
    if (!this.cfg.enabled) return;
    const run = () => void this.refresh().then(() => after?.()).catch(() => undefined);
    setTimeout(run, 20_000).unref();
    this.timer = setInterval(run, this.cfg.refreshHours * 3600_000);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  /** make Jellyfin read the playlist (and the guide): idempotent, by URL */
  async register(jfUrl: string, authHeader: string): Promise<void> {
    if (!this.cfg.enabled || !this.m3u) return;
    const h = { 'content-type': 'application/json', authorization: authHeader };
    const got = await this.fetchImpl(`${jfUrl}/System/Configuration/livetv`, { headers: h });
    if (!got.ok) throw new Error(`Jellyfin live TV settings: HTTP ${got.status}`);
    const cfg = (await got.json()) as { TunerHosts?: { Url: string }[]; ListingProviders?: { Type: string; Path?: string }[] };
    const url = this.playlistUrl();
    if (!(cfg.TunerHosts ?? []).some((t) => t.Url === url)) {
      const r = await this.fetchImpl(`${jfUrl}/LiveTv/TunerHosts`, { method: 'POST', headers: h, body: JSON.stringify({ Type: 'm3u', Url: url, FriendlyName: 'iptv-org', ImportFavoritesOnly: false, AllowHWTranscoding: true, AllowStreamSharing: true, TunerCount: 8 }) });
      if (!r.ok) throw new Error(`Jellyfin refused the tuner: HTTP ${r.status}`);
      this.log('iptv-org: tuner registered in Jellyfin');
    }
    if (this.cfg.epgUrl && !(cfg.ListingProviders ?? []).some((p) => p.Type === 'xmltv' && p.Path === this.cfg.epgUrl)) {
      const r = await this.fetchImpl(`${jfUrl}/LiveTv/ListingProviders`, { method: 'POST', headers: h, body: JSON.stringify({ Type: 'xmltv', Path: this.cfg.epgUrl, EnableAllTuners: true }) });
      if (!r.ok) throw new Error(`Jellyfin refused the guide: HTTP ${r.status}`);
    }
  }
}
