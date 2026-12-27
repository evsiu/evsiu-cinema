// Free live TV from iptv-org (github.com/iptv-org): their open channel + stream database becomes ONE curated M3U that
// Jellyfin's Live TV reads as an M3U tuner (so channels, the guide, favourites, recording and the player all work as
// for any other tuner). Nothing is stored beyond one small playlist file: iptv-org only links to public streams.
//   data:  https://iptv-org.github.io/api/{channels,streams}.json  (daily-updated)
//   we:    drop closed / adult channels, keep the chosen countries / languages / categories, take the best stream per
//          channel, skip streams that need a custom user-agent or referrer (Jellyfin's M3U tuner can't send them),
//          probe each playlist (dead links are the norm) and publish only the ones that answered.
//   guide: optional IPTV_EPG_URL (XMLTV, e.g. your own ghcr.io/iptv-org/epg container); channels carry tvg-id so it matches.
import { hevcOfMaster, rankStreams, topHeightOfMaster } from './streamrank';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchGuide, GuideMerger, normName, type EpgChannelRef } from './epgmap';
import { bestRaster, logoIsWeak, pickBestLogo, probeLogo, type LogoMeta } from '../images/logopick';

type LogoSharp = typeof import('sharp').default;
let logoSharp: Promise<LogoSharp | null> | undefined;
/** sharp, loaded on first use (the BFF already depends on it for artwork); null if its native binary is missing */
const loadLogoSharp = (): Promise<LogoSharp | null> => (logoSharp ??= import('sharp').then((m) => (m.default ?? m) as unknown as LogoSharp).catch(() => null));
import { LiveHistory } from './livestart';
import { fetchPluto, fetchXumo, mergePluto, xumoXmltv, mergeRows, plutoUrl, plutoXmltv, SAMSUNG_INDEX, samsungRows, type SamsungIndex } from './pluto';
import { isPrivateHost } from './livehls';
import { ChannelNumbers } from './numbering';
import { eastFirst, nameLocalNews, otherCoast, wrongGuide } from './truenames';
import { RETRY_WAITS_MS, SourceCopies, withRetry } from './sourcecopy';
import { favKey } from '../../../shared/channel-health';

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
  /** XMLTV guide URLs (.xml or .xml.gz), every one is registered in Jellyfin */
  epgUrls: string[];
  /** extra M3U playlists merged in (Free-TV/IPTV by default); entries are filtered by country like iptv-org's */
  extraPlaylists: string[];
  /** Pluto TV's own channel list + schedule (server/src/live/pluto.ts); IPTV_PLUTO=off leaves it out */
  pluto: boolean;
  refreshHours: number;
  probe: boolean;
  /** which re-streams stay in the lineup: 'espn' (default: ESPN's channels + the pinned live CNN) or 'all' (IPTV_RESTREAMS=all). Every one
   * of them plays only through the VPN (vpnOnly + the play gate), and Jellyfin reaches them only through /iptv/rs (jellyfinPlaylist) */
  restreams?: 'espn' | 'all';
  /** pauses before a failed list is asked again (sourcecopy.ts); unset = asked once */
  retryWaitsMs?: readonly number[];
}

const FREE_TV = 'https://raw.githubusercontent.com/Free-TV/IPTV/master/playlist.m3u8';
/** epgshare01 guides for the US: national networks + cable (US2), sports (US_SPORTS1). US_LOCALS1 is 55 MB: opt in via IPTV_EPG_URL. */
const DEFAULT_EPG = ['https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz', 'https://epgshare01.online/epgshare01/epg_ripper_US_SPORTS1.xml.gz', 'https://epgshare01.online/epgshare01/epg_ripper_DISTROTV1.xml.gz', 'https://epgshare01.online/epgshare01/epg_ripper_PLEX1.xml.gz', 'https://epgshare01.online/epgshare01/epg_ripper_UK1.xml.gz', 'https://epgshare01.online/epgshare01/epg_ripper_AU1.xml.gz', 'https://i.mjh.nz/SamsungTVPlus/us.xml.gz'];

/** channels people expect to find: never cut by the channel limit, and listed first inside their group */
const PRIORITY = /^(cnn|cnn international|hln|fox news|fox business|msnbc|msnow|ms now|cnbc|bloomberg|newsmax|nbc news now|abc news live|cbs news|cbsn|sky news|bbc news|bbc world|al jazeera|dw|france 24|euronews|reuters|nasdaq|the weather channel|weathernation|nasa|c-span|espn|espn2|espnews|espnu|espn deportes|sec network|acc network|fs1|fs2|fox sports|nfl network|nfl redzone|mlb network|nba tv|nhl network|golf channel|tennis channel|cbs sports|nbc sports|big ten network|beIN sports|bein sports|dazn|redbull tv|red bull tv|olympic channel|motortrend|speedvision|fight network|pbs|pluto|tubi|stirr|cbs|nbc|abc|fox|cw|univision|telemundo)\b/i;
const norm = (s: string) => s.toLowerCase().replace(/\b(hd|fhd|sd|uhd|4k|live|tv|channel|usa|us)\b/g, '').replace(/[^a-z0-9]+/g, '');

export function parseM3u(text: string): Array<{ id: string; name: string; group: string; country: string; url: string; logo?: string }> {
  const out: Array<{ id: string; name: string; group: string; country: string; url: string; logo?: string }> = [];
  let cur: { id: string; name: string; group: string; country: string; logo?: string } | null = null;
  let hdr = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF')) {
      const a = (k: string) => new RegExp(`${k}="([^"]*)"`, 'i').exec(line)?.[1] ?? '';
      // the title follows the last attribute's '",'; with no attributes it follows the first comma (a missing '",' used to
      // give slice(1): the whole #EXTINF line as the name)
      const q = line.lastIndexOf('",');
      const name = (q >= 0 ? line.slice(q + 2) : line.slice(line.indexOf(',') + 1)).replace(/\s*[ⓈⒼ]+\s*$/u, '').trim() || a('tvg-name');
      cur = { id: a('tvg-id'), name, group: a('group-title'), country: a('tvg-country').toUpperCase(), logo: a('tvg-logo') || undefined };
      hdr = false;
    } else if (line.startsWith('#EXTVLCOPT') && /user-agent|referrer|referer/i.test(line)) {
      hdr = true;
    } else if (cur && line && !line.startsWith('#')) {
      if (!hdr && !BAD_URL.test(line) && cur.name) out.push({ ...cur, url: line });
      cur = null;
    }
  }
  return out;
}

/** extra-playlist entries become IptvEntry rows (country-filtered, deduped against what iptv-org already supplied) */
export function mergeExtra(base: IptvEntry[], extra: ReturnType<typeof parseM3u>, cfg: Pick<IptvConfig, 'countries'>): IptvEntry[] {
  const seen = new Set(base.map((b) => norm(b.name)));
  const out = [...base];
  for (const e of extra) {
    if (cfg.countries.length && e.country && !cfg.countries.includes(e.country)) continue;
    const key = norm(e.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const g = e.group && e.group.length < 30 && !cfg.countries.length ? e.group : /news/i.test(e.group) ? 'News' : /sport/i.test(e.group) ? 'Sports' : /movie|film/i.test(e.group) ? 'Movies' : /kid|child/i.test(e.group) ? 'Kids' : /music/i.test(e.group) ? 'Music' : /doc/i.test(e.group) ? 'Documentary' : 'General';
    out.push({ id: e.id || `ftv.${key}`, name: e.name, group: g, country: e.country, url: e.url, quality: 480, logo: e.logo });
  }
  return out;
}

/**
 * Two rows with the same channel id are one channel (Bloomberg TV listed once as a Pluto link and once as Bloomberg's own
 * feed): the first row stays, the others' streams join it as failover candidates, so the ranker picks the one that really
 * plays instead of a lineup that shows a dead twin (a black screen).
 */
/** lower = tried first: a broadcaster's own origin, then ordinary CDNs, then links whose address carries a short-lived session (jmp2.uk Pluto redirects) */
export function urlRank(u: string): number {
  if (/^https?:\/\/(?:www\.)?bloomberg\.com\/media-manifest\/streams\/(?:phoenix-)?us\.m3u8/i.test(u)) return -20; // the US feed first (the regional Asia / EU / event feeds are often off air)
  if (/^https?:\/\/(?:www\.)?bloomberg\.com\/media-manifest\/streams\/[a-z-]*event/i.test(u)) return -5;
  if (/^https?:\/\/(?:www\.)?bloomberg\.com\/media-manifest\//i.test(u)) return -10;
  if (/^https?:\/\/jmp2\.uk\//i.test(u)) return 10;
  return 0;
}

export function mergeSameId(pool: IptvEntry[], maxAlts = 8): IptvEntry[] {
  const out: IptvEntry[] = [];
  const at = new Map<string, number>();
  for (const e of pool) {
    const k = e.id && !e.id.startsWith('ftv.') ? e.id : '';
    const i = k ? at.get(k) : undefined;
    if (i === undefined) { if (k) at.set(k, out.length); out.push(e); continue; }
    const base = out[i]!;
    const urls = [base.url, ...(base.alts ?? [])];
    const extra = [e.url, ...(e.alts ?? [])].filter((u) => !urls.includes(u));
    // the channel's own feed leads, a session-bound aggregator link (an expiring token in the address) goes last
    const all = [...urls, ...extra].sort((a, b) => urlRank(a) - urlRank(b));
    out[i] = { ...base, url: all[0]!, alts: all.slice(1, maxAlts + 1), logo: base.logo ?? e.logo };
  }
  return out;
}

/** trim to the limit but never drop a priority channel; priority channels also sort first */
export function limitChannels(all: IptvEntry[], max: number, keep: (name: string) => boolean = () => false): IptvEntry[] {
  const first = (e: IptvEntry) => PRIORITY.test(e.name) || keep(e.name);
  const pri = all.filter(first);
  const rest = all.filter((e) => !first(e));
  return [...pri, ...rest.slice(0, Math.max(0, max - pri.length))];
}

export function iptvConfigFromEnv(env: NodeJS.ProcessEnv, port: number): IptvConfig {
  const list = (v: string | undefined, up = false) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => (up ? s.toUpperCase() : s.toLowerCase()));
  return {
    enabled: /^(1|on|true|yes)$/i.test(env.IPTV_ORG ?? ''),
    countries: list(env.IPTV_COUNTRIES || 'US,GB,CA,AU,NZ,IE,INT', true),
    languages: list(env.IPTV_LANGUAGES),
    excludeCategories: list(env.IPTV_EXCLUDE || 'religious,shop,legislative'),
    maxChannels: Math.max(10, Number(env.IPTV_MAX || 4000)),
    selfUrl: (env.IPTV_SELF_URL ?? `http://evsiu-cinema:${port}`).replace(/\/$/, ''),
    epgUrls: /^(off|0|none|no)$/i.test(env.IPTV_EPG ?? '') ? [] : (env.IPTV_EPG_URL ?? '').split(',').map((u) => u.trim()).filter(Boolean).concat((env.IPTV_EPG_URL ?? '').trim() ? [] : DEFAULT_EPG),
    extraPlaylists: [...(/^(off|0|none|no)$/i.test(env.IPTV_FREETV ?? '') ? [] : [FREE_TV]), ...(env.IPTV_EXTRA ?? '').split(',').map((u) => u.trim()).filter(Boolean)],
    pluto: !/^(off|0|none|no)$/i.test(env.IPTV_PLUTO ?? ''),
    refreshHours: Math.max(1, Number(env.IPTV_REFRESH_HOURS ?? 24)),
    probe: env.IPTV_PROBE !== 'off',
    restreams: /^all$/i.test((env.IPTV_RESTREAMS ?? '').trim()) ? 'all' : 'espn',
    retryWaitsMs: RETRY_WAITS_MS,
  };
}

export interface IptvChannelRow { id: string; name: string; country: string; categories?: string[]; is_nsfw?: boolean; closed?: string | null; replaced_by?: unknown; network?: string | null }
export interface IptvStreamRow { channel: string | null; feed?: string | null; title?: string; url: string; quality?: string | null; user_agent?: string | null; referrer?: string | null }
export interface IptvFeedRow { channel: string; id: string; is_main?: boolean; languages?: string[]; alt_names?: string[]; format?: string | null }
export interface IptvLogoRow { channel: string; feed?: string | null; url: string; in_use?: boolean; tags?: string[]; width?: number; height?: number; format?: string | null }

/** a 4K feed (iptv-org feeds.json: format 2160p, or named / also called 4K or UHD) */
export const isUhdFeed = (f: Pick<IptvFeedRow, 'id' | 'alt_names' | 'format'> | undefined): boolean =>
  !!f && (/^(2160|4320)p?$/i.test(f.format ?? '') || [f.id, ...(f.alt_names ?? [])].some((n) => /^(4k|uhd|8k)$/i.test(n.trim())));

/**
 * The logos that fit the stream we publish. iptv-org files a 4K feed's own logo under the channel (ESPN.us has a feed "UHD" whose logo
 * reads "ESPN 4K", and it is the largest file, so the size ranking picked it): the tile then promised 4K for a 1080p stream (14 Dec 2026,
 * Edison: "ESPN 4K live channel"). A logo of a 4K feed is used only when the stream is that feed; when nothing else is listed the channel
 * shows its name rather than a wrong badge.
 */
export function logosForStream(rows: IptvLogoRow[], feeds: Map<string, IptvFeedRow>, streamFeed: string | null | undefined): IptvLogoRow[] {
  return rows.filter((r) => !r.feed || r.feed === streamFeed || !isUhdFeed(feeds.get(`${r.channel}@${r.feed}`) ?? { id: r.feed }));
}

/** index of the tv-logo/tv-logos repository (transparent PNG per channel): normalised name -> raw url */
export function indexTvLogos(paths: string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of paths) {
    if (!/^countries\/[a-z-]+\/[^/]+\.png$/i.test(p) || /\/(vod|2)\//i.test(p)) continue;
    const base = p.split('/').pop()!.replace(/\.png$/i, '').replace(/-(us|uk|ca|gb|au)$/i, '');
    const k = normName(base.replace(/-int$/i, '-international').replace(/-/g, ' '));
    if (!k) continue;
    // "-int" marks a different channel (CNN International is not CNN): it keeps its own key, never the main channel's
    const us = /countries\/united-states\//.test(p);
    if (!m.has(k) || us) m.set(k, `https://raw.githubusercontent.com/tv-logo/tv-logos/main/${p.split('/').map(encodeURIComponent).join('/')}`);
  }
  return m;
}

export interface IptvEntry { id: string; name: string; group: string; country: string; url: string; quality: number; /** ISO 639-3 language when the source lists one ('eng', 'spa'): picks the number block */ lang?: string; /** the lasting channel number (server/src/live/numbering.ts) */ number?: number; logo?: string; /** best raster stand-in when `logo` is a vector that cannot be rendered */ logoAlt?: string; /** false: `logo` is already as good as a curated tv-logos PNG, so that never replaces it */ logoWeak?: boolean; /** other streams of the same channel, tried when `url` is dead */ alts?: string[] }

const QUALITY_RANK = (q?: string | null) => {
  const n = Number(/^(\d{3,4})/.exec(q ?? '')?.[1] ?? 0);
  return n ? n - (/i$/.test(q ?? '') ? 1 : 0) : 0;
};
const BAD_URL = /^(?!https?:\/\/)|\.(?:mpd|ts|mp4)(?:\?|$)|localhost|127\.0\.0\.1|\/\/10\.|\/\/192\.168\./i;
/** the one group a channel is filed under in Jellyfin (its first meaningful category) */
const GROUP_ORDER = ['news', 'sports', 'movies', 'series', 'kids', 'animation', 'documentary', 'comedy', 'music', 'entertainment', 'lifestyle', 'cooking', 'travel', 'science', 'education', 'culture', 'weather', 'classic', 'outdoor', 'family', 'business', 'auto', 'relax', 'public', 'general'];
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** request headers some origins insist on (iptv-org lists a user agent / referrer per stream); kept per host so the relay can send them for the playlist and its segments */
export type HostHeaders = Map<string, { ua?: string; referer?: string }>;
export const hostOf = (u: string): string => { try { return new URL(u).host.toLowerCase(); } catch { return ''; } };
/** a fetch that adds the host's required headers (unless the caller set them) */
export function withHostHeaders(f: Fetch, hosts: () => HostHeaders): Fetch {
  return ((input: Parameters<Fetch>[0], init?: Parameters<Fetch>[1]) => {
    const h = hosts().get(hostOf(String(input instanceof Request ? input.url : input)));
    if (!h) return f(input, init);
    const headers = new Headers(init?.headers);
    if (h.ua) headers.set('user-agent', h.ua);
    if (h.referer) headers.set('referer', h.referer);
    return f(input, { ...init, headers });
  }) as Fetch;
}
const MAX_ALTS = 8;

/**
 * Streams the free lists no longer carry (or never carried with their required headers) but that measure best. They join the
 * channel's candidates; the ranker still decides by real segment speed, so a dead pinned link costs nothing.
 * Measured 2026-10-29 through the VPN: CNN p13.usnlive.com 0.45 s playlist, 3 s segments (needs this Referer),
 * against tvsen6.aynaott.com at 0.38x real time (the pause).
 */
const PINNED_STREAMS: { id: string; url: string; referer?: string }[] = [
  { id: 'CNN.us', url: 'https://p13.usnlive.com/stream/cnn.m3u8', referer: 'https://usnewson.com' },
];

/**
 * Feeds filed under a channel that are really a different channel get one of their own. CNN FAST (CloudFront, 1080p ladder) mostly
 * replays CNN shows hours later (12 Dec 2026: a Kyiv clock in its picture read 1:13 AM at 19:47 Kyiv time), while "CNN" carries CNN's
 * live US guide. Edison (12 Dec) wants the real live CNN as CNN and the sharper replay feed kept beside it, so it is "CNN FAST".
 */
export const SPLIT_CHANNELS: { from: string; match: RegExp; id: string; name: string; url: string }[] = [
  { from: 'CNN.us', match: /\/CNNFAST_[A-Z]+\.m3u8/i, id: 'CNNFAST.us', name: 'CNN FAST', url: 'https://d2sybdl23b9psq.cloudfront.net/v1/master/3722c60a815c199d9c0ef36c5b73da68a62b09d1/cc-bocx3i7bjz0dg/CNNFAST_GB.m3u8' },
];
/** move each split feed off its parent channel (url or alternates) into its own entry, placed right after the parent */
export function splitChannels(pool: IptvEntry[], rules = SPLIT_CHANNELS): IptvEntry[] {
  let out = pool;
  for (const r of rules) {
    const i = out.findIndex((e) => e.id === r.from);
    if (i < 0 || out.some((e) => e.id === r.id)) continue;
    const parent = out[i]!;
    const all = [parent.url, ...(parent.alts ?? [])];
    const keep = all.filter((u) => !r.match.test(u));
    const own: IptvEntry = { id: r.id, name: r.name, group: parent.group, country: parent.country, url: all.find((u) => r.match.test(u)) ?? r.url, quality: 1080, ...(parent.logo ? { logo: parent.logo, logoWeak: parent.logoWeak } : {}), ...(parent.logoAlt ? { logoAlt: parent.logoAlt } : {}) };
    const rest = keep.length ? [{ ...parent, url: keep[0]!, alts: keep.length > 1 ? keep.slice(1) : undefined }] : [];
    out = [...out.slice(0, i), ...rest, own, ...out.slice(i + 1)];
  }
  return out;
}
/**
 * Re-streams of paid channels (Edison, 12 Dec 2026: "drop all pirate restreams except espn"). A stream counts as one when its host is a
 * bare IP address (nobody answers for it) or a site known for re-broadcasting cable channels. Such a stream is dropped from every
 * channel; a channel whose only streams were re-streams leaves the lineup. ESPN's channels keep theirs (no free ESPN exists), and so do
 * the pinned streams (the real live CNN). Measured 12 Dec: 99 raw-IP channels, 29 tvzamora, aynaott/aynascope, freem3u, antik.sk...
 */
const RESTREAM_HOSTS = /(^|\.)(tvzamora\.com|boldmss\.com|aynascope\.net|aynaott\.com|tvnow247\.today|iptvperu\.tv|freem3u\.xyz|antik\.sk|wonvt\.st|indevs\.in|cammonitorplus\.net|305streamhd\.com|usnlive\.com|omxx\.net|onnethn\.com|nxplay\.com\.br|netplaygo\.com\.br|pontiscloud\.com|rundle\.tv|(yaskar661|keralive)\.workers\.dev|livehub-voidnet\.onrender\.com|tinyurl\.com)$/i;
/**
 * New re-broadcast hosts turn up faster than a list is edited (24 Dec 2026: edge02.cdn.omxx.net carried ESPN, HBO, the NFL Network and 50
 * more as if it were an official feed, so ESPN counted as "also plays without a VPN" and lost its VPN mark). What gives one away: no real
 * service carries the pay channels of three rival companies on one address. Checked that day against all 18,700 iptv-org streams: every host
 * with three or more was a re-broadcaster, and the official ones (Pluto, Amagi, broadcasters' own) stopped at two.
 */
const PAY_OWNERS: RegExp[] = [
  /^(espn(?!8)[a-z0-9]*|secnetwork|accnetwork|disney(channel|junior|xd)|freeform|fxx?|fxm|nationalgeographic|natgeowild)$/,
  /^(hbo[a-z0-9]*|cinemax|tnt|tbs|tcm|cnn|cartoonnetwork|discoverychannel|tlc|hgtv|foodnetwork|animalplanet|investigationdiscovery|travelchannel|discoveryfamily|sciencechannel)$/,
  /^(mtv2?|vh1|bet|cmt|comedycentral|nickelodeon|nickjr|nicktoons|paramountnetwork|showtime[a-z0-9]*|themoviechannel|tvland|cbssportsnetwork)$/,
  /^(usanetwork|syfy|bravo|e|eentertainment|oxygen(truecrime)?|golfchannel|msnbc|msnow|cnbc(world)?|universaltv)$/,
  /^(foxnews(channel)?|foxbusiness|foxsports[12]|fs[12]|bigtennetwork)$/,
  /^(ae|history2?|lifetime|lifetimemovienetwork|fyi)$/,
  /^(amc|amcseries|ifc|sundancetv|wetv|bbcamerica)$/,
  /^starz[a-z]*$/,
  /^(nflnetwork|nflredzone|nbatv|mlbnetwork|nhlnetwork|yesnetwork|nesn|tennischannel)$/,
  /^(axn|axnwhite|sonychannel|sonymovies)$/,
  /^(skysports[a-z0-9]*|tntsports[a-z0-9]*|premiersports[0-9]*|skycinema[a-z0-9]*)$/,
  /^(tsn[0-9]?|sportsnet[a-z0-9]*)$/,
];
/** the hosts that carry pay channels of three or more rival companies; `channel` is an iptv-org id ("HBOLatinAmerica.us") */
export function rebroadcastHosts(streams: Pick<IptvStreamRow, 'channel' | 'url'>[]): Set<string> {
  const owners = new Map<string, Set<number>>();
  for (const s of streams) {
    const id = (s.channel ?? '').replace(/\.[a-z]+$/i, '').replace(/(LatinAmerica|MiddleEast|Arabia|Europe|EMEA|Asia|Canada|UK)$/, '').toLowerCase();
    const o = id ? PAY_OWNERS.findIndex((r) => r.test(id)) : -1;
    if (o < 0) continue;
    let h = '';
    try { h = new URL(s.url).hostname.toLowerCase(); } catch { continue; }
    const set = owners.get(h);
    if (set) set.add(o); else owners.set(h, new Set([o]));
  }
  return new Set([...owners].filter(([, o]) => o.size >= 3).map(([h]) => h));
}
/** what the last sweep found with rebroadcastHosts (kept on disk with the sweep's other results) */
let foundHosts: ReadonlySet<string> = new Set();
export const setRebroadcastHosts = (hosts: Iterable<string>): void => { foundHosts = new Set(hosts); };
export function isRestream(url: string): boolean {
  if (/\/iptv\/pluto\/[0-9a-f]{24}\.m3u8/i.test(url)) return false; // our own Pluto address (server/src/live/pluto.ts)
  let h = '';
  try { h = new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
  // a bare public address (a private / loopback one is a test stand-in or the LAN, never a channel host)
  return ((/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) && !isPrivateHost(h)) || RESTREAM_HOSTS.test(h) || foundHosts.has(h.toLowerCase());
}
export const RESTREAM_KEEP = /^espn/i;
export function dropRestreams(pool: IptvEntry[], keep = RESTREAM_KEEP, pinned = PINNED_STREAMS): { pool: IptvEntry[]; dropped: number; channels: number } {
  const pin = new Set(pinned.map((p) => p.url));
  let dropped = 0;
  let channels = 0;
  const out: IptvEntry[] = [];
  for (const e of pool) {
    if (keep.test(e.name.trim())) { out.push(e); continue; }
    const all = [e.url, ...(e.alts ?? [])];
    const ok = all.filter((u) => pin.has(u) || !isRestream(u));
    dropped += all.length - ok.length;
    if (!ok.length) { channels++; continue; }
    out.push(ok.length === all.length ? e : { ...e, url: ok[0]!, alts: ok.length > 1 ? ok.slice(1) : undefined });
  }
  return { pool: out, dropped, channels };
}
export function applyPinned(pool: IptvEntry[], hdrs: HostHeaders, pinned = PINNED_STREAMS): IptvEntry[] {
  let out = pool;
  for (const p of pinned) {
    const i = out.findIndex((e) => e.id === p.id);
    if (i < 0) continue;
    const host = hostOf(p.url);
    if (host && p.referer && !hdrs.has(host)) hdrs.set(host, { referer: p.referer });
    const e = out[i]!;
    if (e.url === p.url || e.alts?.includes(p.url)) continue;
    out = out.map((x, j) => (j === i ? { ...x, alts: [p.url, ...(x.alts ?? [])].slice(0, MAX_ALTS) } : x));
  }
  return out;
}

/**
 * A stream filed under the wrong channel: iptv-org lists Cartoon Network's West feed (turnerlive .../toonwest/...) as CNN, so CNN played
 * Cartoon Network's "we'll be right back" card (found 8 Dec 2026). Regional twins of one channel share an address that differs only in an
 * east / west / pacific ending and numbers, so streams are grouped by that address with those parts taken out; when two channels claim one
 * group, the channel with fewer streams in it is the misfiled one and loses them (a tie keeps both: no evidence either way). Data-driven, no list.
 */
export function feedFamily(url: string): string | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  let twin = false;
  const path = u.pathname.toLowerCase().split('/').map((seg) => {
    const m = /^([a-z]+?)[-_]?(east|west|pacific|central|mountain|atlantic)$/.exec(seg);
    if (m) { twin = true; return m[1]; }
    return seg.replace(/\d+/g, '#');
  }).join('/');
  return twin ? `${u.host.toLowerCase()}${path}` : undefined;
}
export function misfiledStreams(streams: Pick<IptvStreamRow, 'channel' | 'url'>[]): Set<string> {
  const fam = new Map<string, Map<string, string[]>>();
  for (const s of streams) {
    const k = s.channel && s.url ? feedFamily(s.url) : undefined;
    if (!k) continue;
    const by = fam.get(k) ?? fam.set(k, new Map()).get(k)!;
    (by.get(s.channel!) ?? by.set(s.channel!, []).get(s.channel!)!).push(s.url);
  }
  const out = new Set<string>();
  for (const by of fam.values()) {
    if (by.size < 2) continue;
    const top = Math.max(...[...by.values()].map((v) => v.length));
    if ([...by.values()].filter((v) => v.length === top).length > 1) continue;
    for (const urls of by.values()) if (urls.length < top) for (const u of urls) out.add(u);
  }
  return out;
}

export function selectChannels(channels: IptvChannelRow[], streams: IptvStreamRow[], feeds: IptvFeedRow[], logos: IptvLogoRow[], cfg: Pick<IptvConfig, 'countries' | 'languages' | 'excludeCategories' | 'maxChannels'>, hostHdrs?: HostHeaders): IptvEntry[] {
  const logosOf = new Map<string, IptvLogoRow[]>();
  for (const l of logos) { const a = logosOf.get(l.channel); if (a) a.push(l); else logosOf.set(l.channel, [l]); }
  const feedOf = new Map(feeds.map((f) => [`${f.channel}@${f.id}`, f]));
  const langsOf = new Map<string, Set<string>>();
  for (const f of feeds) for (const l of f.languages ?? []) langsOf.set(f.channel, (langsOf.get(f.channel) ?? new Set()).add(l.toLowerCase()));
  // the language of the channel's main feed (a channel with one language feed only has that one): where its number comes from
  const mainLang = new Map<string, string>();
  for (const f of feeds) { const l = f.languages?.[0]?.toLowerCase(); if (l && (f.is_main || !mainLang.has(f.channel))) mainLang.set(f.channel, l); }
  // every usable stream per channel, best first (higher quality, https before http): the first that answers is published
  const rank = (a: IptvStreamRow, b: IptvStreamRow) => QUALITY_RANK(b.quality) - QUALITY_RANK(a.quality) || Number(b.url.startsWith('https')) - Number(a.url.startsWith('https'));
  const all = new Map<string, IptvStreamRow[]>();
  const misfiled = misfiledStreams(streams);
  for (const s of streams) {
    if (!s.channel || !s.url || BAD_URL.test(s.url) || misfiled.has(s.url)) continue;
    if (s.user_agent || s.referrer) {
      // only usable when we can send those headers (relay + probe); one header set per host
      const host = hostOf(s.url);
      if (!hostHdrs || !host || (hostHdrs.has(host) && (hostHdrs.get(host)!.ua !== (s.user_agent ?? undefined) || hostHdrs.get(host)!.referer !== (s.referrer ?? undefined)))) continue;
      hostHdrs.set(host, { ua: s.user_agent ?? undefined, referer: s.referrer ?? undefined });
    }
    (all.get(s.channel) ?? all.set(s.channel, []).get(s.channel)!).push(s);
  }
  const best = new Map<string, IptvStreamRow[]>();
  // best-labelled first, but two slots are kept for streams with no quality label: the ranker measures the real picture, and many
  // unlabelled feeds are sharper than their listing says
  for (const [id, list] of all) {
    const uniq = [...new Map(list.sort(rank).map((x) => [x.url, x])).values()];
    const head = uniq.slice(0, MAX_ALTS - 2);
    const spare = uniq.slice(MAX_ALTS - 2).filter((x) => QUALITY_RANK(x.quality) === 0).slice(0, 2);
    const fill = uniq.slice(MAX_ALTS - 2).filter((x) => !spare.includes(x)).slice(0, 2 - spare.length);
    best.set(id, [...head, ...spare, ...fill]);
  }
  const out: IptvEntry[] = [];
  for (const c of channels) {
    const cats = c.categories ?? [];
    if (c.closed || c.replaced_by || c.is_nsfw || cats.includes('xxx')) continue;
    if (cfg.countries.length && !cfg.countries.includes(c.country)) continue;
    if (cats.some((x) => cfg.excludeCategories.includes(x))) continue;
    if (cfg.languages.length) { const ls = langsOf.get(c.id); if (ls && ![...ls].some((l) => cfg.languages.includes(l))) continue; }
    const list = best.get(c.id);
    const s = list?.[0];
    if (!list || !s) continue;
    const group = titleCase(GROUP_ORDER.find((g) => cats.includes(g)) ?? 'general');
    const rows = logosForStream(logosOf.get(c.id) ?? [], feedOf, s.feed);
    const lg = pickBestLogo(rows);
    const alt = lg && /svg/i.test(lg.format ?? '') ? bestRaster(rows)?.url : undefined;
    const lang = mainLang.get(c.id);
    out.push({ id: c.id, name: c.name, group, country: c.country, ...(lang ? { lang } : {}), url: s.url, quality: QUALITY_RANK(s.quality), ...(lg ? { logo: lg.url, logoWeak: logoIsWeak(lg), ...(alt ? { logoAlt: alt } : {}) } : {}), ...(list.length > 1 ? { alts: list.slice(1).map((x) => x.url) } : {}) });
  }
  // best first (HD before SD), stable by name, then trim
  return limitChannels(out.sort((a, b) => b.quality - a.quality || a.name.localeCompare(b.name)), cfg.maxChannels);
}

const byGroup = (a: IptvEntry, b: IptvEntry) => a.group.localeCompare(b.group) || Number(PRIORITY.test(b.name)) - Number(PRIORITY.test(a.name)) || a.name.localeCompare(b.name);
const esc = (s: string) => s.replace(/"/g, "'").replace(/[\r\n,]+/g, ' ');
/** the first line of a playlist whose numbers come from the lasting number book (a playlist without it is renumbered at the next start) */
export const NUMBERED_HEADER = '#EXTM3U x-evsiu-numbers="1"';
/**
 * The playlist Jellyfin reads. Entries with a lasting `number` (numbering.ts) are written in number order with that number; without one
 * (tests, an old caller) they are numbered by place, grouped by category.
 */
export function buildM3u(entries: IptvEntry[]): string {
  const numbered = entries.length > 0 && entries.every((e) => Number.isInteger(e.number));
  const lines = [numbered ? NUMBERED_HEADER : '#EXTM3U'];
  const list = numbered ? [...entries].sort((a, b) => a.number! - b.number!) : [...entries].sort(byGroup);
  list.forEach((e, i) => {
    lines.push(`#EXTINF:-1 tvg-id="${esc(e.id)}" tvg-name="${esc(e.name)}" tvg-chno="${numbered ? e.number : i + 1}"${e.logo ? ` tvg-logo="${esc(e.logo)}"` : ''} group-title="${esc(e.group)}",${esc(e.name)}`, e.url);
  });
  return `${lines.join('\n')}\n`;
}

type Fetch = typeof fetch;

/**
 * is this stream alive? The playlist must answer 200 with #EXTM3U, and when it is a master list its first rendition must answer too with
 * real segments (#EXTINF): a master that answers while every rendition is gone (or expired) used to count as a working channel and
 * then sat on a spinner for the viewer. No media is downloaded.
 */
export async function probeStream(url: string, f: Fetch = fetch, timeoutMs = 6000): Promise<boolean> {
  try {
    const r = await f(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow', headers: { 'user-agent': 'evsiu-cinema/iptv-probe' } });
    if (!r.ok) return false;
    const text = (await r.text()).slice(0, 200_000);
    if (!(text.includes('#EXTM3U') || text.includes('#EXT-X-'))) return false;
    if (!text.includes('#EXT-X-STREAM-INF')) return true;
    const lines = text.split(/\r?\n/);
    const vs: { bw: number; url: string }[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.startsWith('#EXT-X-STREAM-INF')) continue;
      const next = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      if (!next) continue;
      try { vs.push({ bw: Number(/BANDWIDTH=(\d+)/.exec(lines[i]!)?.[1] ?? 0), url: new URL(next, r.url || url).toString() }); } catch { /* skip */ }
    }
    if (!vs.length) return true;
    vs.sort((a, b) => a.bw - b.bw);
    const v = vs[Math.floor((vs.length - 1) / 2)]!;
    const r2 = await f(v.url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow', headers: { 'user-agent': 'evsiu-cinema/iptv-probe' } });
    if (!r2.ok) return false;
    const t2 = (await r2.text()).slice(0, 200_000);
    return t2.includes('#EXTINF') || t2.includes('#EXT-X-PART');
  } catch {
    return false;
  }
}

async function probeAll(entries: IptvEntry[], f: Fetch, concurrency = 24, timeoutMs = 6000, provenAlive: (url: string) => boolean = () => false): Promise<Set<string>> {
  const alive = new Set<string>();
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, async () => {
    while (i < entries.length) {
      const e = entries[i++]!;
      if (provenAlive(e.url) || (await probeStream(e.url, f, timeoutMs))) alive.add(e.url);
    }
  }));
  return alive;
}

export interface IptvStatus { enabled: boolean; channels: number; candidates: number; refreshedAt?: number; error?: string; epg: boolean; countries: string[]; /** the channel check's tally (playing / hidden) */ check?: unknown }

interface RefreshState { refreshedAt?: number; candidates?: number; alts?: [string, string[]][]; kicked?: { hash: string; at: number }; /** rebroadcastHosts of the last sweep */ rebroadcast?: string[] }

export class IptvOrg {
  private m3u = '';
  private st: IptvStatus;
  private timer?: NodeJS.Timeout;
  private busy?: Promise<IptvStatus>;
  private rankCache = new Map<string, { score: number; at: number }>();
  /** which stream last delivered per channel (survives restarts) and which failed lately: the relay starts the proven one at once */
  readonly history: LiveHistory;
  /** streams a real play proved alive lately: the next sweep does not probe them again */
  private healthy = new Map<string, number>();
  private hostHdrs: HostHeaders = new Map();
  /** headers this stream's host requires (user agent / referer), for the relay */
  headersFor(url: string): { 'user-agent'?: string; referer?: string } | undefined {
    const h = this.hostHdrs.get(hostOf(url));
    return h ? { ...(h.ua ? { 'user-agent': h.ua } : {}), ...(h.referer ? { referer: h.referer } : {}) } : undefined;
  }
  private hf: Fetch = withHostHeaders((i, o) => this.fetchImpl(i, o), () => this.hostHdrs);
  private saveRank(): void {
    try { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, 'rank2.json'), JSON.stringify([...this.rankCache].slice(-4000))); } catch { /* best effort */ }
  }
  /** the lasting channel -> number book (numbering.ts), kept beside the playlist */
  private numbers: ChannelNumbers;
  /** the last good answer of each channel list, for a sweep that finds the list down */
  private copies: SourceCopies;
  constructor(private cfg: IptvConfig, private dir: string, private secret: string | Buffer, private fetchImpl: Fetch = fetch, private base = 'https://iptv-org.github.io/api', private log: (m: string) => void = () => undefined, private lan: Fetch = fetchImpl) {
    this.copies = new SourceCopies(dir, cfg.retryWaitsMs ?? [], log);
    this.numbers = new ChannelNumbers(join(dir, 'channel-numbers.json'), log);
    this.history = new LiveHistory({
      read: () => { try { return readFileSync(join(dir, 'live-history.json'), 'utf8'); } catch { return undefined; } },
      write: (t) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'live-history.json'), t); },
    });
    try { for (const [k, v] of JSON.parse(readFileSync(join(dir, 'hevc.json'), 'utf8')) as [string, { hevc: boolean; at: number; top?: number }][]) this.hevcSeen.set(k, v); } catch { /* none yet */ }
    this.st = { enabled: cfg.enabled, channels: 0, candidates: 0, epg: cfg.epgUrls.length > 0, countries: cfg.countries };
    try { for (const [k, v] of JSON.parse(readFileSync(join(dir, 'rank2.json'), 'utf8')) as [string, { score: number; at: number }][]) this.rankCache.set(k, v); } catch { /* none yet */ }
    try { this.hostHdrs = new Map(JSON.parse(readFileSync(join(dir, 'headers.json'), 'utf8')) as [string, { ua?: string; referer?: string }][]); } catch { /* none yet */ }
    try { this.guideXml = readFileSync(join(dir, 'guide.xml'), 'utf8'); } catch { /* none yet */ }
    try { this.m3u = readFileSync(join(dir, 'playlist.m3u'), 'utf8'); this.st.channels = (this.m3u.match(/^#EXTINF/gm) ?? []).length; } catch { /* first run */ }
    try {
      const k = JSON.parse(readFileSync(join(dir, 'refresh-state.json'), 'utf8')) as RefreshState;
      if (this.m3u && typeof k.refreshedAt === 'number') this.st = { ...this.st, refreshedAt: k.refreshedAt, candidates: k.candidates ?? 0 };
      if (this.m3u && Array.isArray(k.alts)) this.altMap = new Map(k.alts);
      this.kicked = k.kicked;
      if (Array.isArray(k.rebroadcast)) setRebroadcastHosts(k.rebroadcast);
    } catch { /* none yet: the first sweep writes it */ }
  }
  /** what a restart needs to skip a sweep that ran lately: when it ran, its alternative streams, and what Jellyfin was last told to read */
  private kicked?: RefreshState['kicked'];
  private saveState(): void {
    const k: RefreshState = { refreshedAt: this.st.refreshedAt, candidates: this.st.candidates, alts: [...this.altMap], kicked: this.kicked, rebroadcast: [...foundHosts] };
    try { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, 'refresh-state.json'), JSON.stringify(k)); } catch { /* best effort */ }
  }
  /** ms until the next sweep is due: a playlist swept less than refreshHours ago is not swept again just because the server restarted */
  dueIn(now = Date.now()): number {
    const every = this.cfg.refreshHours * 3600_000;
    const at = this.st.refreshedAt;
    if (!this.m3u || !at || at > now) return 0;
    // a playlist from before the lasting channel numbers (15 Dec 2026): sweep now, so the guide is renumbered right after the update
    if (!this.m3u.startsWith(NUMBERED_HEADER)) return 0;
    return Math.max(0, at + every - now);
  }
  /** shared secret in the playlist URL: Jellyfin reads it over the Docker network, nobody else needs it */
  key(): string { return createHash('sha256').update('iptv:').update(this.secret).digest('hex').slice(0, 24); }
  allows(k: unknown): boolean { return typeof k === 'string' && k === this.key(); }
  playlist(): string { return this.m3u; }
  /**
   * the playlist as Jellyfin gets it: every re-stream address is swapped for `wrap(url)` (our /iptv/rs route), so a play or recording that
   * Jellyfin starts on its own is fetched by this server through the VPN and refused while the VPN is down, never from the home address
   */
  jellyfinPlaylist(wrap: (url: string) => string): string {
    return this.m3u.replace(/^(https?:\/\/\S+)$/gm, (u) => (isRestream(u) ? wrap(u) : u));
  }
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
  /** the channel's own HLS URL (what the published playlist holds), unless the relay found it dead recently */
  urlFor(name: string): string | undefined {
    if (this.urls?.src !== this.m3u) {
      const map = new Map<string, string>();
      const lines = this.m3u.split('\n');
      for (let i = 0; i < lines.length - 1; i++) {
        const m = /^#EXTINF[^,]*,(.*)$/.exec(lines[i]!);
        const u = lines[i + 1]!.trim();
        const k = m?.[1]?.trim().toLowerCase();
        if (k && /^https?:\/\//.test(u) && !map.has(k)) map.set(k, u);
      }
      // Jellyfin reads a leading number in a channel's name as its channel number and drops it from the name ("21 Jump Street" is listed
      // as "Jump Street", "60 Days In by A&E" as "Days In by A&E"; 12 channels on 13 Dec 2026), so those names are found by the rest too.
      // A shortened name two channels share stays unmatched.
      const alias = new Map<string, string | null>();
      for (const k of map.keys()) {
        const short = k.replace(/^\d[\d./:-]*\s+/, '');
        if (short === k || !short || map.has(short)) continue;
        alias.set(short, alias.has(short) ? null : k);
      }
      this.urls = { src: this.m3u, map, alias };
    }
    const k = this.keyOf(name);
    if ((this.bad.get(k) ?? 0) > Date.now()) return undefined;
    const first = this.urls.map.get(k);
    // the channel check saw the first stream blank or dead and another of the channel's streams playing: that one leads
    const w = first ? this.preferUrl?.(this.nameOf(k)) : undefined;
    // (never the other coast's feed: TNT's East feed on its "commercial break" card looks still, and its West feed is three hours off the guide)
    return w && w !== first && !otherCoast(first ?? '', w) && this.altMap.get(k)?.includes(w) ? w : first;
  }
  /**
   * The channel's name as the lineup spells it, from the name Jellyfin lists and the number it was given (tvg-chno, the channel's
   * lasting number). Jellyfin drops a leading number from a name ("48 Hours" is listed as "Hours"), and two lineup channels can then share the
   * shortened name ("5 Cops" and "Cops" were both "Cops" on 13 Dec 2026: both rows played Cops). The entry at that place is trusted only
   * when its name is the listed one or shortens to it (Jellyfin's copy of the lineup can be a sweep older, with the places shifted).
   */
  realName(listed: string, number?: string | null): string | undefined {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 1) return undefined;
    if (this.entries?.src !== this.m3u) {
      const names = new Map<number, string>();
      [...this.m3u.matchAll(/^#EXTINF[^,\n]*,(.*)$/gm)].forEach((m, i) => { const c = /tvg-chno="(\d+)"/.exec(m[0]); names.set(c ? Number(c[1]) : i + 1, m[1]!.trim()); });
      this.entries = { src: this.m3u, names };
    }
    const e = this.entries.names.get(n);
    if (!e) return undefined;
    const want = listed.trim().toLowerCase();
    const k = e.toLowerCase();
    return k === want || k.replace(/^\d[\d./:-]*\s+/, '') === want ? e : undefined;
  }
  private entries?: { src: string; names: Map<number, string> };
  /** the lineup's key (lower case) for a channel name as Jellyfin lists it (see the alias note in urlFor) */
  private keyOf(name: string): string {
    const k = name.trim().toLowerCase();
    if (this.urls?.src !== this.m3u) this.urlFor('');
    return this.urls!.map.has(k) ? k : (this.urls!.alias.get(k) ?? k);
  }
  /** the channel's name as the lineup (and the channel check) spell it */
  private nameOf(key: string): string {
    const m = new RegExp(`^#EXTINF[^,\\n]*,(.*)$`, 'gm');
    if (this.names?.src !== this.m3u) this.names = { src: this.m3u, map: new Map([...this.m3u.matchAll(m)].map((x) => [x[1]!.trim().toLowerCase(), x[1]!.trim()])) };
    return this.names.map.get(key) ?? key;
  }
  private names?: { src: string; map: Map<string, string> };
  /** set by the channel check (server/src/live/channelcheck.ts): the stream it last saw playing, when that is not the first one */
  preferUrl?: (name: string) => string | undefined;
  /** somebody starred this channel: it stays in the lineup whatever a sweep finds (its tile says when it is off air) */
  starred?: (name: string) => boolean;
  /** the channel check saw no programme on this stream of the channel while another of its streams plays */
  badStream?: (name: string, url: string) => boolean;
  /** the channel check retired this channel (dead for a week): leave it out of the lineup */
  retired?: (name: string) => boolean;
  /** every published channel with its streams in play order, for the channel check */
  channelStreams(): { name: string; urls: string[] }[] {
    const out: { name: string; urls: string[] }[] = [];
    const lines = this.m3u.split('\n');
    for (let i = 0; i < lines.length - 1; i++) {
      const m = /^#EXTINF[^,]*,(.*)$/.exec(lines[i]!);
      const u = lines[i + 1]!.trim();
      const name = m?.[1]?.trim();
      if (!name || !/^https?:\/\//.test(u)) continue;
      const urls = [u, ...(this.altMap.get(name.toLowerCase()) ?? [])];
      // without a VPN a re-stream must not be fetched at all, so the check leaves it alone (it is not counted dead either)
      if (this.vpnUp && !this.vpnUp() && urls.every(isRestream)) continue;
      out.push({ name, urls });
    }
    return out;
  }
  /** the fetch the relay uses for third-party hosts (VPN egress + each host's required headers) */
  streamFetch(): Fetch { return this.hf; }
  /** the relay couldn't read this channel's playlist: use Jellyfin for it for a few minutes */
  private hevcSeen = new Map<string, { hevc: boolean; at: number; /** tallest rendition; absent in entries saved by an older build */ top?: number }>();
  /** is this stream HEVC-only? (master playlist CODECS, cached 6 h, kept across restarts) */
  async isHevc(url: string): Promise<boolean> {
    const hit = this.hevcSeen.get(url);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.hevc;
    // the codec check IS a master-playlist fetch: it is shared with the relay's start-up resolve (sharedMaster), which would otherwise
    // fetch the same playlist a moment later (one origin round trip, 150-1500 ms on a first tune-in)
    const m = await this.fetchMaster(url);
    const hevc = m ? hevcOfMaster(m.text, m.url) : false;
    if (hit?.hevc !== hevc) this.playVersion++;
    this.hevcSeen.set(url, { hevc, at: Date.now(), top: m ? topHeightOfMaster(m.text, m.url) : 0 });
    // (every stream of a 2,000+ channel lineup with its alternatives: the hevcOnly() mark below needs them all)
    if (this.hevcSeen.size > 10_000) this.hevcSeen.delete(this.hevcSeen.keys().next().value as string);
    this.hevcDirty = true;
    return hevc;
  }
  private masters = new Map<string, { p: Promise<{ text: string; url: string } | null>; at: number }>();
  private fetchMaster(url: string): Promise<{ text: string; url: string } | null> {
    const have = this.sharedMaster(url);
    if (have) return have;
    const p = (async () => {
      try {
        const r = await this.hf(url, { signal: AbortSignal.timeout(8000), redirect: 'follow', headers: { 'user-agent': 'evsiu-cinema/iptv-rank' } });
        if (!r.ok) return null;
        const text = await r.text();
        // only a MASTER playlist is shared: a media playlist is polled and must always be read fresh
        return { text, url: r.url || url };
      } catch {
        return null;
      }
    })();
    this.masters.set(url, { p, at: Date.now() });
    if (this.masters.size > 64) this.masters.delete(this.masters.keys().next().value as string);
    void p.then((m) => { if (!m || !m.text.includes('#EXT-X-STREAM-INF')) this.masters.delete(url); });
    return p;
  }
  /** the master playlist the codec check fetched (or is fetching) in the last 8 s, for the relay's resolve to use instead of fetching it again */
  sharedMaster(url: string): Promise<{ text: string; url: string } | null> | undefined {
    const e = this.masters.get(url);
    return e && Date.now() - e.at < 8_000 ? e.p : undefined;
  }
  private hevcDirty = false;
  /** write the little state the relay learns (winners, codec checks) to disk; called on a timer and at shutdown */
  saveLearned(): void {
    this.history.flush();
    if (!this.hevcDirty) return;
    this.hevcDirty = false;
    try { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, 'hevc.json'), JSON.stringify([...this.hevcSeen].slice(-3000))); } catch { /* best effort */ }
  }
  /** a real play proved this stream alive: the sweep skips re-probing it for a few hours */
  noteHealthy(url: string): void {
    this.healthy.delete(url);
    this.healthy.set(url, Date.now());
    if (this.healthy.size > 4000) this.healthy.delete(this.healthy.keys().next().value as string);
  }
  /**
   * the channel's first stream that is not HEVC-only (the device can't decode HEVC); undefined when every source is HEVC.
   * The codec check of a stream not seen before is a full master-playlist fetch; on a slow origin that used to hold the tune-in for up
   * to 8 s before the relay even started. It now gets `budgetMs`: past that the stream is taken as H.264 for this play (the check
   * goes on in the background and is remembered, and the player's no-picture fallback still covers a wrong guess).
   */
  async avcUrlFor(name: string, budgetMs = 2500): Promise<string | undefined> {
    const first = this.urlFor(name);
    for (const u of [first, ...this.altsFor(name)]) {
      if (!u) continue;
      const quick = await Promise.race([this.isHevc(u), new Promise<boolean>((res) => setTimeout(() => res(false), budgetMs).unref())]);
      if (!quick) return u;
    }
    return undefined;
  }
  /**
   * the channel's 4K stream: an HEVC-only source whose tallest rendition is 2160p or more (Bloomberg TV and Love Nature carry one beside
   * their 1080p H.264 feed). Only for a device whose player decodes HEVC in MPEG-TS HLS at 4K (the Fire TV / Android TV app, catalog.ts);
   * undefined when there is none or its codec check doesn't answer inside `budgetMs`.
   */
  async uhdUrlFor(name: string, budgetMs = 900): Promise<string | undefined> {
    const first = this.urlFor(name);
    const cands = [first, ...this.altsFor(name)].filter((u, i, a): u is string => !!u && a.indexOf(u) === i && !this.history.failedRecently(u));
    for (const u of cands) {
      const hit = this.hevcSeen.get(u);
      if (hit && Date.now() - hit.at < 6 * 3600_000 && hit.top !== undefined) {
        if (hit.hevc && hit.top >= 2160) return u;
        continue;
      }
      // an entry saved by an older build has no height: check it again
      if (hit && hit.top === undefined) this.hevcSeen.delete(u);
      const hevc = await Promise.race([this.isHevc(u), new Promise<undefined>((res) => setTimeout(() => res(undefined), budgetMs).unref())]);
      if (hevc && (this.hevcSeen.get(u)?.top ?? 0) >= 2160) return u;
    }
    return undefined;
  }
  /** bumped whenever what hevcOnly() answers may have changed (a codec check flipped, a new lineup): callers cache against it */
  playVersion = 0;
  /**
   * every stream of this channel is HEVC-only (a codec check saw it; the answer is kept however old, a channel's codec rarely changes). No
   * browser shows a picture for HEVC in MPEG-TS HLS, so such a channel cannot play on the web app (it used to fall to a Jellyfin transcode
   * that failed: "This channel is unavailable right now", 14 Dec 2026: Samsung TV Plus channels such as The Try Guys and Mark Rober TV);
   * the Fire TV / Android TV app plays it (hevcUrlFor)
   */
  hevcOnly(name: string): boolean {
    const u = this.urlFor(name);
    return !!u && [u, ...this.altsFor(name)].every((x) => this.hevcSeen.get(x)?.hevc === true);
  }
  /** the channel's HEVC stream for a player that decodes HEVC in MPEG-TS (the TV app), when it has no H.264 one: the first that didn't fail lately */
  hevcUrlFor(name: string): string | undefined {
    const u = this.urlFor(name);
    const all = [u, ...this.altsFor(name)].filter((x): x is string => !!x);
    return all.find((x) => this.hevcSeen.get(x)?.hevc === true && !this.history.failedRecently(x)) ?? all.find((x) => this.hevcSeen.get(x)?.hevc === true);
  }
  markBad(name: string, ms = 5 * 60_000): void { this.bad.set(this.keyOf(name), Date.now() + ms); }
  private urls?: { src: string; map: Map<string, string>; alias: Map<string, string | null> };
  private altMap = new Map<string, string[]>();
  /** other live streams of the same channel, tried by the relay when the first doesn't answer */
  altsFor(name: string): string[] {
    const k = this.keyOf(name);
    const alts = this.altMap.get(k) ?? [];
    const w = this.preferUrl?.(this.nameOf(k));
    const first = this.urls?.map.get(k);
    // when the check promoted an alternative to lead (urlFor), the playlist's first stream takes its place among the fallbacks
    const all = w && first && w !== first && !otherCoast(first, w) && alts.includes(w) ? [first, ...alts.filter((u) => u !== w)] : alts;
    // a stream that showed only a "not available" card (or nothing) answers fast, so it could win the start-up race against the one that plays
    const good = this.badStream ? all.filter((u) => !this.badStream!(this.nameOf(k), u)) : all;
    return good.length ? good : all;
  }
  /** is the VPN up (egress.ts VpnCheck)? unset = no gate (tests, mock) */
  vpnUp?: () => boolean;
  /** every stream of this channel is a re-stream (isRestream): it plays only through a VPN */
  vpnOnly(name: string): boolean {
    const u = this.urlFor(name);
    return !!u && [u, ...this.altsFor(name)].every(isRestream);
  }
  private bad = new Map<string, number>();
  /** the channel check's tally, for /healthz */
  checkSummary?: () => unknown;
  status(): IptvStatus { return { ...this.st, ...(this.checkSummary ? { check: this.checkSummary() } : {}) }; }
  private guideXml = '';
  guideUrl(): string { return `${this.cfg.selfUrl}/iptv/guide.xml?k=${this.key()}`; }
  guide(): string { return this.guideXml; }
  /** our playlist ids + names, read back from the published playlist */
  private refs(): EpgChannelRef[] {
    return [...this.m3u.matchAll(/^#EXTINF:[^\n]*?tvg-id="([^"]*)"[^\n]*?,(.*)\n(.*)$/gm)].map((m) => {
      const not = wrongGuide(m[2]!.trim(), isRestream(m[3]!.trim()));
      return { id: m[1]!, name: m[2]!.trim(), ...(not ? { not } : {}) };
    });
  }
  /** download the XMLTV feeds and publish ONE guide keyed by our channel ids (best-effort; the old one stays if it fails) */
  async buildGuide(): Promise<void> {
    if (!this.cfg.epgUrls.length) return;
    try {
      const merger = new GuideMerger(this.refs());
      let got = 0;
      // one feed at a time: each is tens of MB of XML and only the matched part is kept
      for (const u of this.cfg.epgUrls) { try { merger.add(await withRetry(() => fetchGuide(u, this.fetchImpl), this.cfg.retryWaitsMs ?? [])); got++; } catch (e) { this.log(`iptv: guide ${u}: ${(e as Error).message}`); } }
      // Pluto's own schedule last: a channel another feed already matched keeps that feed, Pluto's channels get Pluto's
      if (this.cfg.pluto) { try { merger.add(plutoXmltv(await fetchPluto(this.fetchImpl, 30))); got++; } catch (e) { this.log(`iptv: Pluto TV guide: ${(e as Error).message}`); } }
      try { merger.add(await xumoXmltv(this.fetchImpl)); got++; } catch (e) { this.log(`iptv: Xumo guide: ${(e as Error).message}`); }
      if (!got) return;
      const g = merger.finish();
      if (g.matched < 20) { this.log(`iptv: guide matched only ${g.matched} channels; keeping the previous one`); return; }
      this.guideXml = g.xml;
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, 'guide.xml'), g.xml);
      this.log(`iptv: guide built: ${g.matched}/${this.refs().length} channels, ${g.programmes} programmes`);
    } catch (e) { this.log(`iptv: guide build failed: ${(e as Error).message}`); }
  }
  playlistUrl(): string { return `${this.cfg.selfUrl}/iptv/playlist.m3u?k=${this.key()}`; }
  /** what Jellyfin reads from us: the playlist and the matched guide */
  contentHash(): string { return createHash('sha1').update(this.m3u).update('\0').update(this.guideXml).digest('hex'); }

  // Channel logos live on third-party hosts (Wikimedia answers 429 to hundreds of hotlinks per guide refresh, and Jellyfin
  // refuses SVGs). So the playlist points at our own cache: each logo is fetched once, politely, and served from disk.
  private logoSrc = new Map<string, string>();
  /** id -> the best raster picture of the same channel, tried when the vector (SVG) cannot be rendered */
  private logoAlt = new Map<string, string>();
  private logoMiss = new Map<string, number>();
  private logoQ: Promise<unknown> = Promise.resolve();
  /** starred channels the sources no longer list come back from the lineup published last, with the streams they had */
  private keepStarred(pool: IptvEntry[]): IptvEntry[] {
    if (!this.starred || !this.m3u) return pool;
    const have = new Set(pool.map((e) => favKey(e.name)));
    // (a channel that only changed its name is not lost)
    const ids = new Set(pool.map((e) => e.id));
    const lost = parseM3u(this.m3u).filter((e) => !have.has(favKey(e.name)) && !(e.id && ids.has(e.id)) && this.starred!(e.name));
    if (lost.length) this.log(`iptv: kept ${lost.length} starred channels the sources no longer list: ${lost.map((e) => e.name).join(', ')}`);
    return [...pool, ...lost.map((e): IptvEntry => {
      const h = /\/iptv\/logo\/([0-9a-f]+)/.exec(e.logo ?? '')?.[1];
      return { ...e, quality: 0, logo: h ? this.logoSrc.get(h) : e.logo, logoAlt: h ? this.logoAlt.get(h) : undefined, alts: this.altMap.get(e.name.trim().toLowerCase()) ?? [] };
    })];
  }
  private proxyLogo(u: string, alt?: string): string | undefined {
    if (!/^https?:\/\//i.test(u)) return undefined;
    const h = createHash('sha1').update(u).digest('hex').slice(0, 16);
    this.logoSrc.set(h, u);
    if (alt && alt !== u) this.logoAlt.set(h, alt); else this.logoAlt.delete(h);
    return `${this.cfg.selfUrl}/iptv/logo/${h}?k=${this.key()}`;
  }
  /**
   * cached logo bytes, or null (unknown id, upstream refused, or recently failed: retried after an hour). A vector logo (SVG) is
   * rendered once to a 1024-px-wide PNG here (Jellyfin refuses SVG, and the browser must never be handed script-capable markup);
   * if that is impossible the channel's best raster logo is used instead. The first time a logo is cached it is also measured
   * (real pixel size + tile ground, see logoMetaFor).
   */
  async logo(id: string): Promise<{ type: string; body: Buffer } | null> {
    if (!/^[0-9a-f]{16}$/.test(id)) return null;
    const file = join(this.dir, 'logos', id);
    try {
      const hit = { type: readFileSync(`${file}.type`, 'utf8'), body: readFileSync(file) };
      if (!this.logoMeta.has(id)) void this.measureLogo(id, hit.body);
      return hit;
    } catch { /* not cached yet */ }
    const src = this.logoSrc.get(id) ?? this.loadLogoIndex().get(id);
    if (!src || (this.logoMiss.get(id) ?? 0) > Date.now()) return null;
    const alt = this.logoAlt.get(id) ?? this.loadLogoAlt().get(id);
    for (const u of alt && alt !== src ? [src, alt] : [src]) {
      try {
        const got = await this.fetchLogo(u);
        mkdirSync(join(this.dir, 'logos'), { recursive: true });
        writeFileSync(file, got.body);
        writeFileSync(`${file}.type`, got.type);
        await this.measureLogo(id, got.body);
        return got;
      } catch (e) {
        this.log(`iptv: logo ${u}: ${(e as Error).message}`);
      }
    }
    this.logoMiss.set(id, Date.now() + 3600_000);
    return null;
  }
  private async fetchLogo(src: string): Promise<{ type: string; body: Buffer }> {
    // one at a time, with a gap: that's what keeps Wikimedia and friends from answering 429
    const turn = this.logoQ.then(() => new Promise<void>((res) => setTimeout(res, 250)));
    this.logoQ = turn.catch(() => undefined);
    await turn;
    const r = await this.fetchImpl(src, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'evsiu-cinema/1.0 (self-hosted media front end; logo cache)' } });
    const type = r.headers.get('content-type')?.split(';')[0] ?? '';
    if (!r.ok || !type.startsWith('image/')) throw new Error(`HTTP ${r.status} ${type}`);
    const body = Buffer.from(await r.arrayBuffer());
    if (!type.includes('svg')) return { type, body };
    const sharp = await loadLogoSharp();
    if (!sharp) throw new Error('SVG logo and no renderer');
    const m = await sharp(body, { failOn: 'none' }).metadata();
    const w = Math.max(1, m.width ?? 512);
    // density scales the vector so its width lands near 1024 px (never above 2400 dpi: a runaway viewBox stays bounded)
    const png = await sharp(body, { failOn: 'none', density: Math.min(2400, Math.max(72, Math.round((72 * 1024) / w))), limitInputPixels: 64e6 }).resize({ width: 1024, withoutEnlargement: false }).png({ compressionLevel: 9 }).toBuffer();
    return { type: 'image/png', body: png };
  }

  // ---- what we know about each cached logo: real pixel size + the tile ground (computed once, kept beside the file) ----
  private logoMeta = new Map<string, LogoMeta | null>();
  private measuring = new Set<string>();
  private async measureLogo(id: string, body: Buffer): Promise<void> {
    if (this.logoMeta.has(id) || this.measuring.has(id)) return;
    this.measuring.add(id);
    try {
      const file = join(this.dir, 'logos', `${id}.meta4.json`);
      try { this.logoMeta.set(id, JSON.parse(readFileSync(file, 'utf8')) as LogoMeta); return; } catch { /* not measured yet */ }
      const sharp = await loadLogoSharp();
      const m = sharp ? await probeLogo(body, sharp) : null;
      this.logoMeta.set(id, m);
      if (m) writeFileSync(file, JSON.stringify(m));
    } catch { /* optional: the guide falls back to its neutral ground */ } finally { this.measuring.delete(id); }
  }
  /** channel name -> the id of its cached logo, read from the published playlist */
  private logoIds?: { src: string; map: Map<string, string> };
  /** a channel's logo size + ground, from the cache. Answers from memory; a logo cached before measuring existed is measured in the background (the next guide load has it). */
  logoMetaFor(name: string): { logoW: number; logoH: number; logoBg: string; logoBg2: string; logoFill: number } | undefined {
    if (this.logoIds?.src !== this.m3u) {
      const map = new Map<string, string>();
      for (const m of this.m3u.matchAll(/tvg-logo="[^"]*\/iptv\/logo\/([0-9a-f]{16})\?[^"]*"[^\n]*?group-title="[^"]*",([^\n]*)/g)) map.set(m[2]!.trim().toLowerCase(), m[1]!);
      this.logoIds = { src: this.m3u, map };
    }
    const id = this.logoIds.map.get(name.trim().toLowerCase());
    if (!id) return undefined;
    let m = this.logoMeta.get(id);
    if (m === undefined) {
      const file = join(this.dir, 'logos', id);
      try { m = JSON.parse(readFileSync(`${file}.meta4.json`, 'utf8')) as LogoMeta; this.logoMeta.set(id, m); } catch {
        try { void this.measureLogo(id, readFileSync(file)); } catch { /* not cached yet */ }
        return undefined;
      }
    }
    return m ? { logoW: m.logoW, logoH: m.logoH, logoBg: m.logoBg, logoBg2: m.logoBg2, logoFill: m.logoFill } : undefined;
  }
  private loadLogoIndex(): Map<string, string> {
    if (this.logoSrc.size === 0) {
      try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(join(this.dir, 'logos.json'), 'utf8')) as Record<string, string>)) this.logoSrc.set(k, v); } catch { /* none yet */ }
    }
    return this.logoSrc;
  }
  private loadLogoAlt(): Map<string, string> {
    if (this.logoAlt.size === 0) {
      try { for (const [k, v] of Object.entries(JSON.parse(readFileSync(join(this.dir, 'logos-alt.json'), 'utf8')) as Record<string, string>)) this.logoAlt.set(k, v); } catch { /* none yet */ }
    }
    return this.logoAlt;
  }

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
      const [channels, streams, feeds, logos] = await Promise.all([
        // (without these two the sweep stops and the whole lineup stays as it was, so they need no copy)
        withRetry(() => this.json<IptvChannelRow[]>('channels'), this.cfg.retryWaitsMs ?? []),
        withRetry(() => this.json<IptvStreamRow[]>('streams'), this.cfg.retryWaitsMs ?? []),
        this.copies.rows('iptv-org feeds', () => this.json<IptvFeedRow[]>('feeds')).catch(() => [] as IptvFeedRow[]),
        this.copies.rows('iptv-org logos', () => this.json<IptvLogoRow[]>('logos')).catch(() => [] as IptvLogoRow[]),
      ]);
      setRebroadcastHosts(rebroadcastHosts(streams));
      // probe a wider pool than we publish, so dead links don't leave holes
      this.hostHdrs = new Map();
      let pool = selectChannels(channels, streams, feeds, logos, { ...this.cfg, maxChannels: this.cfg.maxChannels * 2 }, this.hostHdrs);
      for (const u of this.cfg.extraPlaylists) {
        try {
          pool = mergeExtra(pool, await this.copies.rows(`extra playlist ${u}`, async () => {
            const r = await this.fetchImpl(u, { signal: AbortSignal.timeout(60_000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return parseM3u(await r.text());
          }), this.cfg);
        } catch (e) { this.log(`iptv: extra playlist ${u}: ${(e as Error).message}`); }
      }
      if (this.cfg.pluto) {
        try {
          const m = mergePluto(pool, await this.copies.rows('Pluto TV list', () => fetchPluto(this.fetchImpl)), (id) => plutoUrl(this.cfg.selfUrl, id, this.key()), norm, (r) => r as IptvEntry);
          pool = m.pool;
          this.log(`iptv: Pluto TV: ${m.added} channels added, ${m.joined} joined as another stream of a channel we had`);
        } catch (e) { this.log(`iptv: Pluto TV list: ${(e as Error).message}`); }
      }
      if (this.cfg.pluto) {
        // Samsung TV Plus (same switch: the big free services' own lineups)
        try {
          const rows = await this.copies.rows('Samsung TV Plus list', async () => {
            const r = await this.fetchImpl(SAMSUNG_INDEX, { signal: AbortSignal.timeout(60_000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return samsungRows((await r.json()) as SamsungIndex) as IptvEntry[];
          });
          const m = mergeRows(pool, rows, norm);
          pool = m.pool;
          this.log(`iptv: Samsung TV Plus: ${m.added} channels added, ${m.joined} joined as another stream of a channel we had`);
        } catch (e) { this.log(`iptv: Samsung TV Plus list: ${(e as Error).message}`); }
      }
      if (this.cfg.pluto) {
        // Xumo Play (same switch)
        try {
          const m = mergeRows(pool, (await this.copies.rows('Xumo list', () => fetchXumo(this.fetchImpl))) as IptvEntry[], norm);
          pool = m.pool;
          this.log(`iptv: Xumo: ${m.added} channels added, ${m.joined} joined as another stream of a channel we had`);
        } catch (e) { this.log(`iptv: Xumo list: ${(e as Error).message}`); }
      }
      pool = splitChannels(mergeSameId(applyPinned(pool, this.hostHdrs)));
      const rs = this.cfg.restreams === 'all' ? { pool, dropped: 0, channels: 0 } : dropRestreams(pool);
      // the ones that stay (ESPN, the live CNN) play only through a VPN: vpnOnly() below, checked before every play
      pool = rs.pool;
      this.log(`iptv: ${rs.dropped} re-streams dropped, ${rs.channels} channels had nothing else`);
      // curated transparent logos (tv-logo/tv-logos, ~512 px PNG) replace the database's pick only where that pick is weak (none, JPEG, or a small raster):
      // they used to replace it unconditionally, which swapped CNN's 960-px logo for a 512-px one
      try {
        const tree = (await (await this.fetchImpl('https://api.github.com/repos/tv-logo/tv-logos/git/trees/main?recursive=1', { signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'evsiu-cinema' } })).json()) as { tree?: { path: string }[] };
        const idx = indexTvLogos((tree.tree ?? []).map((x) => x.path));
        let swapped = 0;
        pool = pool.map((e) => { const u = idx.get(normName(e.name)); if (u && u !== e.logo && (!e.logo || e.logoWeak !== false)) { swapped++; return { ...e, logo: u, logoAlt: undefined, logoWeak: false }; } return e; });
        this.log(`iptv: tv-logos index ${idx.size} names, ${swapped} channel logos swapped`);
      } catch (e) { this.log(`iptv: tv-logos index unavailable: ${(e as Error).message}`); }
      pool = this.keepStarred(nameLocalNews(pool)); // (after the logos, which are found by the network's name)
      // ids can repeat across sources; probe by url
      const proven = (u: string) => Date.now() - (this.healthy.get(u) ?? 0) < 3 * 3600_000;
      // without a VPN the re-streams are not probed (nothing may fetch them): they stay listed, and the play gate explains why they won't start
      const noVpn = !!this.vpnUp && !this.vpnUp();
      const blind = (u: string) => noVpn && isRestream(u);
      const alive = this.cfg.probe ? await probeAll(pool.filter((e) => !blind(e.url)), this.hf, undefined, undefined, proven) : new Set(pool.map((e) => e.url));
      for (const e of pool) for (const u of [e.url, ...(e.alts ?? [])]) if (blind(u)) alive.add(u);
      // a channel whose best stream is dead gets its other streams tried (Fox News, BBC News, Cartoon Network... often are)
      if (this.cfg.probe) {
        const retry = pool.filter((e) => e.alts?.length).flatMap((e) => e.alts!.filter((u) => !blind(u)).map((u) => ({ ...e, url: u })));
        for (const u of await probeAll(retry, this.hf, undefined, undefined, proven)) alive.add(u);
      }
      // channels with several working streams: download a segment of each and put the one that really delivers first
      const cands = pool.map((e) => [e.url, ...(e.alts ?? [])].filter((u) => alive.has(u)));
      if (this.cfg.probe) {
        try {
          const rk = await rankStreams(cands, this.hf, { cache: this.rankCache, budgetMs: 8 * 60_000, first: new Set(pool.flatMap((e, i) => (PRIORITY.test(e.name) ? [i] : []))) });
          cands.splice(0, cands.length, ...rk.ranked);
          // (no pinned-source override any more: the score already weighs delivery speed first, then bitrate and resolution, so a sharper
          // source with ads beats a softer steady one, and a source slower than real time still loses)
          // whatever the scores say, a broadcaster's own feed leads and a session-bound aggregator link (jmp2.uk) goes last: that link
          // answers a probe and then dies on a player (Bloomberg TV stayed on one for days)
          for (const c of cands) c.sort((a, b) => urlRank(a) - urlRank(b));
          // the East feed before the West one: the guide is East's
          cands.splice(0, cands.length, ...cands.map((c) => eastFirst(c, (u) => rk.scores.get(u) !== 0)));
          this.saveRank();
          this.log(`iptv: ranked ${cands.filter((c) => c.length > 1).length} multi-stream channels (${rk.measured} segments measured)`);
        } catch (e) { this.log(`iptv: ranking skipped: ${(e as Error).message}`); }
      }
      const live = limitChannels(
        pool.flatMap((e, i) => {
          const c = cands[i]!;
          // starred: kept with the streams it has, even when none answered just now (21 Dec 2026)
          const star = !!this.starred?.(e.name);
          if (!c.length && star) return [{ ...e, alts: e.alts ?? [] }];
          const url = c[0];
          // dead for a week on every check (channelcheck.ts retired): out of the lineup, so its place goes to a channel that plays
          return url && (star || !this.retired?.(e.name)) ? [{ ...e, url, alts: c.slice(1) }] : [];
        }),
        this.cfg.maxChannels,
        (n) => !!this.starred?.(n),
      );
      // (starred channels are kept without an answer, so they don't count as one)
      if ((live.length === 0 || (this.cfg.probe && !cands.some((c) => c.length))) && this.m3u) throw new Error('no stream answered; keeping the previous playlist');
      this.altMap = new Map(live.filter((e) => e.alts?.length).map((e) => [e.name.trim().toLowerCase(), e.alts!]));
      this.playVersion++;
      // every channel keeps the number it had; new ones take the next free number of their block (numbering.ts)
      const nums = this.numbers.assign(live);
      this.numbers.save();
      this.m3u = buildM3u(live.map((e, i) => ({ ...e, number: nums[i], logo: e.logo ? this.proxyLogo(e.logo, e.logoAlt) : undefined })));
      mkdirSync(this.dir, { recursive: true });
      writeFileSync(join(this.dir, 'playlist.m3u'), this.m3u);
      writeFileSync(join(this.dir, 'headers.json'), JSON.stringify([...this.hostHdrs]));
      writeFileSync(join(this.dir, 'logos.json'), JSON.stringify(Object.fromEntries(this.logoSrc)));
      writeFileSync(join(this.dir, 'logos-alt.json'), JSON.stringify(Object.fromEntries(this.logoAlt)));
      this.st = { ...this.st, channels: live.length, candidates: pool.length, refreshedAt: Date.now(), error: undefined };
      this.saveState();
      this.log(`iptv-org: ${live.length} live of ${pool.length} candidates`);
    } catch (e) {
      this.st = { ...this.st, error: (e as Error).message };
      this.log(`iptv-org refresh failed: ${(e as Error).message}`);
    }
    return this.st;
  }
  start(after?: () => Promise<void>): void {
    if (!this.cfg.enabled) return;
    const run = () => void this.refresh().then(() => this.buildGuide()).then(() => after?.()).then(() => this.checkCodecs()).catch(() => undefined);
    // A sweep probes ~3,600 stream URLs, measures segments of multi-stream channels for up to 8 minutes, downloads tens of MB of
    // guide XML and (through `after`) has Jellyfin re-read the lineup. It used to run 20 s after EVERY restart, i.e. after every
    // deploy, several times a day, competing with playback. Now a restart within refreshHours of the last sweep keeps the saved
    // playlist, guide and alternative streams and only re-checks the Jellyfin registration (which kicks nothing when unchanged).
    const due = Math.max(20_000, this.dueIn());
    if (due > 20_000) setTimeout(() => void after?.().catch(() => undefined).then(() => new Promise((r) => setTimeout(r, 120_000).unref())).then(() => this.checkCodecs()).catch(() => undefined), 20_000).unref();
    this.first = setTimeout(() => {
      run();
      this.timer = setInterval(run, this.cfg.refreshHours * 3600_000);
      this.timer.unref();
    }, due);
    this.first.unref();
    this.learnTimer = setInterval(() => this.saveLearned(), 30_000);
    this.learnTimer.unref();
  }
  private first?: NodeJS.Timeout;
  private learnTimer?: NodeJS.Timeout;
  private codecRun?: Promise<number>;
  /**
   * the codec of every published stream not checked yet (one master playlist each, 2-3 KB, four at a time, through the same egress as
   * every stream request, so a re-stream waits for the VPN like everything else). hevcOnly() can then leave the HEVC-only channels out
   * of a browser's list before anyone presses one (14 Dec 2026: only the channels someone had tried were known). Runs after each sweep.
   */
  checkCodecs(concurrency = 4): Promise<number> {
    return (this.codecRun ??= (async () => {
      const todo = [...new Set(this.channelStreams().flatMap((c) => c.urls))].filter((u) => !this.hevcSeen.has(u));
      let i = 0;
      const work = async () => {
        while (i < todo.length) {
          const u = todo[i++]!;
          await this.isHevc(u).catch(() => false);
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, work));
      if (todo.length) this.log(`iptv: codecs checked for ${todo.length} streams, ${this.channelStreams().filter((c) => this.hevcOnly(c.name)).length} channels are HEVC-only`);
      return todo.length;
    })().finally(() => { this.codecRun = undefined; }));
  }
  stop(): void { if (this.first) clearTimeout(this.first); if (this.timer) clearInterval(this.timer); if (this.learnTimer) clearInterval(this.learnTimer); this.saveLearned(); }

  /** make Jellyfin read the playlist (and the guide): idempotent, by URL */
  async register(jfUrl: string, authHeader: string): Promise<void> {
    if (!this.cfg.enabled || !this.m3u) return;
    const h = { 'content-type': 'application/json', authorization: authHeader };
    const got = await this.lan(`${jfUrl}/System/Configuration/livetv`, { headers: h });
    if (!got.ok) throw new Error(`Jellyfin live TV settings: HTTP ${got.status}`);
    const cfg = (await got.json()) as { TunerHosts?: { Url: string }[]; ListingProviders?: { Type: string; Path?: string }[] };
    const url = this.playlistUrl();
    if (!(cfg.TunerHosts ?? []).some((t) => t.Url === url)) {
      const r = await this.lan(`${jfUrl}/LiveTv/TunerHosts`, { method: 'POST', headers: h, body: JSON.stringify({ Type: 'm3u', Url: url, FriendlyName: 'iptv-org', ImportFavoritesOnly: false, AllowHWTranscoding: true, AllowStreamSharing: true, TunerCount: 8 }) });
      if (!r.ok) throw new Error(`Jellyfin refused the tuner: HTTP ${r.status}`);
      this.log('iptv-org: tuner registered in Jellyfin');
    }
    // Jellyfin re-reads the M3U only when the guide refreshes: kick that task so a bigger/changed lineup shows up now
    // instead of at the next daily run (best-effort; the playlist URL is unchanged so nothing else tells Jellyfin).
    // Only when the playlist or guide differs from what Jellyfin was last told to read: a guide refresh costs Jellyfin minutes at
    // 80-100 % CPU (1,500 channels, their logos and the XMLTV), and it used to run after every BFF restart for an unchanged lineup.
    const hash = this.contentHash();
    if (this.kicked?.hash !== hash) {
      try {
        const tasks = (await (await this.lan(`${jfUrl}/ScheduledTasks`, { headers: h })).json()) as { Id: string; Key: string; State?: string }[];
        const t = tasks.find((x) => x.Key === 'RefreshGuide');
        if (t && t.State !== 'Running') await this.lan(`${jfUrl}/ScheduledTasks/Running/${t.Id}`, { method: 'POST', headers: h });
        if (t) { this.kicked = { hash, at: Date.now() }; this.saveState(); }
      } catch { /* best-effort */ }
    }
    // the raw epgshare feeds are replaced by our matched guide (their channel ids never matched the playlist)
    type LP = { Id?: string; Type: string; Path?: string };
    const providers = (cfg.ListingProviders ?? []) as LP[];
    if (this.guideXml) {
      const mine = this.guideUrl();
      for (const p of providers) if (p.Type === 'xmltv' && p.Id && p.Path !== mine && (this.cfg.epgUrls.includes(p.Path ?? '') || /\/iptv\/guide\.xml/.test(p.Path ?? ''))) await this.lan(`${jfUrl}/LiveTv/ListingProviders?id=${encodeURIComponent(p.Id)}`, { method: 'DELETE', headers: h }).catch(() => undefined);
      if (!providers.some((p) => p.Type === 'xmltv' && p.Path === mine)) {
        const r = await this.lan(`${jfUrl}/LiveTv/ListingProviders`, { method: 'POST', headers: h, body: JSON.stringify({ Type: 'xmltv', Path: mine, EnableAllTuners: true }) });
        if (!r.ok) this.log(`iptv: Jellyfin refused the guide: HTTP ${r.status}`);
        else this.log('iptv: matched guide registered');
      }
    }
  }
}
