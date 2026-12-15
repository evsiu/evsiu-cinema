// Pluto TV's own channel list (api.pluto.tv) as a lineup source. The open lists carry only part of Pluto's ~470 US channels, often
// through short-lived redirect links (jmp2.uk) or i.mjh.nz playlists that went 404 in 2026. Pluto's stitcher now wants a session
// token (boot.pluto.tv/v4/start, valid 24 h, refresh every 8 h), so the lineup can't carry a ready stream address. Instead every Pluto
// channel gets a stable address on our own server (`<selfUrl>/iptv/pluto/<id>.m3u8`): plutoFetch() turns it into the stitcher address
// with the current token for the relay, probes, ranking and channel check, and the /iptv/pluto route redirects Jellyfin the same way.
// Measured 12 Dec 2026 from the NAS: token minted through the VPN, streams play both through the VPN and directly (ladder 0.6-3.3 Mbit/s,
// AES-128 segments from siloh-ns1.plutotv.net, which the relay already decrypts).
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

type Fetch = typeof fetch;

export const PLUTO_API = 'https://api.pluto.tv/v2/channels';
const PLUTO_BOOT = 'https://boot.pluto.tv/v4/start';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export interface PlutoTimeline { start: string; stop: string; title?: string; episode?: { name?: string; description?: string; rating?: string; genre?: string } }
export interface PlutoChannel { _id: string; name: string; slug?: string; category?: string; isStitched?: boolean; colorLogoPNG?: { path?: string }; logo?: { path?: string }; timelines?: PlutoTimeline[] }

/** Pluto's categories in our group names */
export function plutoGroup(category = ''): string {
  const c = category.toLowerCase();
  if (/news|weather/.test(c)) return 'News';
  if (/sport/.test(c)) return 'Sports';
  if (/movie/.test(c)) return 'Movies';
  if (/anime/.test(c)) return 'Animation';
  if (/kid/.test(c)) return 'Kids';
  if (/comedy/.test(c)) return 'Comedy';
  if (/classic|western/.test(c)) return 'Classic';
  if (/drama|sci-fi|crime/.test(c)) return 'Series';
  if (/history|science|nature|animal/.test(c)) return 'Documentary';
  if (/home|food/.test(c)) return 'Lifestyle';
  if (/music/.test(c)) return 'Music';
  if (/reality|daytime|game|entertainment|season|pop culture|lifestyle/.test(c)) return 'Entertainment';
  if (/ambiance|relax/.test(c)) return 'Relax';
  if (/auto/.test(c)) return 'Auto';
  return 'General';
}

/** the service files the channel under Spanish ("En Español", "Latino"): its number comes from the en español block (server/src/live/numbering.ts) */
export const spanishCategory = (category = ''): { lang?: string } => (/espa[nñ]ol|latino|latin/i.test(category) ? { lang: 'spa' } : {});

/** shopping and Pluto's own test feeds stay out (the lineup leaves shopping out everywhere) */
export function plutoSkip(c: Pick<PlutoChannel, 'name' | 'category' | 'isStitched'>): boolean {
  if (c.isStitched === false) return true;
  if (/test/i.test(c.category ?? '') || /\btest\b/i.test(c.name)) return true;
  return /^(qvc\d*|hsn\d*|shop lc)\b/i.test(c.name.trim()) || /shop/i.test(c.category ?? '');
}

const PATH = /\/iptv\/pluto\/([0-9a-f]{24})\.m3u8(?:\?|$)/i;
/** our stable address for a Pluto channel */
export function plutoUrl(selfUrl: string, id: string, key: string): string { return `${selfUrl}/iptv/pluto/${id}.m3u8?k=${key}`; }
/** the Pluto channel id inside one of our addresses */
export function plutoIdOf(url: string): string | undefined { return PATH.exec(url)?.[1]?.toLowerCase(); }

/** one Pluto session (token + stitcher host), shared by every channel; minted lazily and kept on disk across restarts */
export class PlutoSession {
  private s?: { token: string; stitcher: string; params: string; refreshAt: number; expAt: number };
  private busy?: Promise<void>;
  private clientId: string;
  constructor(private f: Fetch, file?: string, private now = () => Date.now()) {
    let id = '';
    try { const j = JSON.parse(readFileSync(file ?? '', 'utf8')) as { clientId?: string }; id = j.clientId ?? ''; } catch { /* first run */ }
    this.clientId = /^[0-9a-f-]{36}$/i.test(id) ? id : randomUUID();
    if (file && !id) { try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify({ clientId: this.clientId })); } catch { /* read-only: a new id next start */ } }
  }
  private async boot(): Promise<void> {
    const q = new URLSearchParams({ appName: 'web', appVersion: '9.0.0', deviceVersion: '131.0.0', deviceModel: 'web', deviceMake: 'chrome', deviceType: 'web', clientID: this.clientId, clientModelNumber: '1.0.0', serverSideAds: 'false', drmCapabilities: '' });
    const r = await this.f(`${PLUTO_BOOT}?${q}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`pluto boot: HTTP ${r.status}`);
    const b = (await r.json()) as { sessionToken?: string; stitcherParams?: string; refreshInSec?: number; servers?: { stitcher?: string } };
    if (!b.sessionToken || !b.servers?.stitcher) throw new Error('pluto boot: no session');
    let exp = this.now() + 24 * 3600_000;
    try { const p = JSON.parse(Buffer.from(b.sessionToken.split('.')[1] ?? '', 'base64url').toString()) as { exp?: number }; if (p.exp) exp = p.exp * 1000; } catch { /* keep the default */ }
    const refresh = Math.max(600, Math.min(b.refreshInSec ?? 28_800, 28_800)) * 1000;
    this.s = { token: b.sessionToken, stitcher: b.servers.stitcher.replace(/\/+$/, ''), params: b.stitcherParams ?? '', refreshAt: this.now() + refresh, expAt: exp };
  }
  /** forget the token (the stitcher refused it): the next address mints a new one */
  invalidate(): void { this.s = undefined; }
  async stitchUrl(id: string): Promise<string> {
    const t = this.now();
    if (!this.s || t >= this.s.refreshAt || t >= this.s.expAt - 600_000) {
      // a still-valid token keeps serving while a refresh runs; only a missing or expiring one waits for it
      const run = (this.busy ??= this.boot().finally(() => { this.busy = undefined; }));
      if (!this.s || t >= this.s.expAt - 600_000) await run; else run.catch(() => undefined);
    }
    const s = this.s!;
    return `${s.stitcher}/v2/stitch/hls/channel/${id}/master.m3u8?${s.params ? `${s.params}&` : ''}jwt=${encodeURIComponent(s.token)}&masterJWTPassthrough=true`;
  }
}

/** a fetch that turns our Pluto addresses into the stitcher's, so the relay / probes / ranking / channel check need no Pluto knowledge.
 * `on()` gives the session and our own host once live TV is set up (undefined: every request passes straight through) */
export function plutoFetch(base: Fetch, on: () => { session: PlutoSession; selfHost: string } | undefined): Fetch {
  return (async (input: unknown, init?: unknown) => {
    const p = on();
    const raw = input instanceof URL ? input.toString() : typeof input === 'string' ? input : (input as Request | undefined)?.url;
    const id = p && raw ? plutoIdOf(raw) : undefined;
    let host = '';
    try { host = new URL(raw ?? '').host.toLowerCase(); } catch { /* not a URL */ }
    if (!p || !id || host !== p.selfHost) return base(input as never, init as never);
    const r = await base(await p.session.stitchUrl(id), init as never);
    if (r.status !== 401 && r.status !== 403) return r;
    p.session.invalidate();
    return base(await p.session.stitchUrl(id), init as never);
  }) as Fetch;
}

/** our own Pluto route, the one private-network address the relay may use (it only ever stands for a Pluto stream) */
export function isPlutoSelf(u: URL, selfHost: string | undefined): boolean {
  return !!selfHost && u.host.toLowerCase() === selfHost && /^\/iptv\/pluto\/[0-9a-f]{24}\.m3u8$/i.test(u.pathname);
}

/** Pluto channels as lineup rows: a new channel joins with our address; a channel the lineup already has (by name) gets Pluto's
 * own stream as one more candidate, and the ranker / channel check decide which one plays */
export function mergePluto<E extends { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; alts?: string[] }>(
  pool: E[], chans: PlutoChannel[], urlOf: (id: string) => string, norm: (s: string) => string, make: (row: { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; lang?: string }) => E,
): { pool: E[]; added: number; joined: number } {
  const byName = new Map(pool.map((e, i) => [norm(e.name), i] as const));
  const out = [...pool];
  let added = 0;
  let joined = 0;
  for (const c of chans) {
    if (!c?._id || !c.name || plutoSkip(c)) continue;
    const key = norm(c.name);
    if (!key) continue;
    const url = urlOf(c._id);
    const at = byName.get(key);
    if (at !== undefined) {
      const e = out[at]!;
      if (e.url !== url && !(e.alts ?? []).includes(url)) { out[at] = { ...e, alts: [...(e.alts ?? []), url] }; joined++; }
      continue;
    }
    byName.set(key, out.length);
    out.push(make({ id: `pluto.${c.slug || c._id}`, name: c.name.trim(), group: plutoGroup(c.category), ...spanishCategory(c.category), country: 'US', url, quality: 720, logo: c.colorLogoPNG?.path || c.logo?.path || undefined }));
    added++;
  }
  return { pool: out, added, joined };
}

const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xt = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)} +0000`; };
/** Pluto's own schedule as an XMLTV document (channel ids = Pluto names, which the guide merger matches by name like any feed) */
export function plutoXmltv(chans: PlutoChannel[]): string {
  const ch: string[] = [];
  const pr: string[] = [];
  for (const c of chans) {
    if (!c?._id || !c.name || plutoSkip(c) || !c.timelines?.length) continue;
    const id = `pluto-${c._id}`;
    ch.push(`<channel id="${x(id)}"><display-name>${x(c.name)}</display-name></channel>`);
    for (const t of c.timelines) {
      const st = xt(t.start), en = xt(t.stop);
      if (!st || !en) continue;
      const title = t.title || t.episode?.name || c.name;
      const sub = t.episode?.name && t.episode.name !== title ? `<sub-title>${x(t.episode.name)}</sub-title>` : '';
      const desc = t.episode?.description ? `<desc>${x(t.episode.description)}</desc>` : '';
      pr.push(`<programme start="${st}" stop="${en}" channel="${x(id)}"><title>${x(title)}</title>${sub}${desc}</programme>`);
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n${ch.join('\n')}\n${pr.join('\n')}\n</tv>\n`;
}

/** the channel list, with the next `hours` of schedule when asked */
export async function fetchPluto(f: Fetch, hours = 0, now = Date.now()): Promise<PlutoChannel[]> {
  const q = hours > 0 ? `?start=${encodeURIComponent(new Date(now).toISOString())}&stop=${encodeURIComponent(new Date(now + hours * 3600_000).toISOString())}` : '';
  const r = await f(`${PLUTO_API}${q}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`pluto channels: HTTP ${r.status}`);
  const j = (await r.json()) as unknown;
  return Array.isArray(j) ? (j as PlutoChannel[]) : [];
}

// ---------- Samsung TV Plus ----------
// Samsung's US lineup (590 channels on 12 Dec 2026, 364 of them not in ours) as listed by i.mjh.nz's public channel index. Each plays
// through jmp2.uk/stvp-<id>, a redirect to the channel's own CDN (Google DAI, Amagi, Wurl...): the same kind of link ~420 lineup
// channels already use. The schedule comes from i.mjh.nz/SamsungTVPlus/us.xml.gz (in the default guide list).
export const SAMSUNG_INDEX = 'https://i.mjh.nz/SamsungTVPlus/.channels.json';
export interface SamsungIndex { regions?: Record<string, { channels?: Record<string, { name?: string; logo?: string; group?: string; license_url?: string }> }> }
/** the region's channels as lineup rows (DRM-licensed and shopping channels left out) */
export function samsungRows(idx: SamsungIndex, region = 'us'): { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; lang?: string }[] {
  const out: { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; lang?: string }[] = [];
  for (const [id, c] of Object.entries(idx.regions?.[region]?.channels ?? {})) {
    const name = c?.name?.trim();
    if (!name || !/^[A-Za-z0-9]+$/.test(id) || c.license_url || plutoSkip({ name, category: c.group }) || /amazon live|deal zone/i.test(name)) continue;
    out.push({ id: `stvp.${id}`, name, group: plutoGroup(c.group), ...spanishCategory(c.group), country: region.toUpperCase(), url: `https://jmp2.uk/stvp-${id}`, quality: 720, logo: c.logo || undefined });
  }
  return out;
}
/** rows from another free service: a new channel joins, one we have (by name) gets the row's stream as one more candidate */
export function mergeRows<E extends { name: string; url: string; alts?: string[] }>(pool: E[], rows: E[], norm: (s: string) => string): { pool: E[]; added: number; joined: number } {
  const byName = new Map(pool.map((e, i) => [norm(e.name), i] as const));
  const out = [...pool];
  let added = 0;
  let joined = 0;
  for (const r of rows) {
    const key = norm(r.name);
    if (!key) continue;
    const at = byName.get(key);
    if (at === undefined) { byName.set(key, out.length); out.push(r); added++; continue; }
    const e = out[at]!;
    if (e.url !== r.url && !(e.alts ?? []).includes(r.url)) { out[at] = { ...e, alts: [...(e.alts ?? []), r.url] }; joined++; }
  }
  return { pool: out, added, joined };
}

// ---------- Xumo Play ----------
// Xumo's public channel list (464 channels on 12 Dec 2026, ~310 not in ours, incl. 41 local news stations). Each channel's stream is
// read from what it airs this hour (broadcast -> asset -> provider source): a CloudFront address on Xumo's own CDN, 1080p in the
// samples measured through the VPN. Two small requests per channel, once per daily sweep, 8 at a time.
const XUMO = 'https://valencia-app-mds.xumo.com/v2';
interface XumoChannel { guid?: { value?: string }; title?: string; genre?: { value?: string }[]; properties?: { is_drm?: string } }
export async function fetchXumo(f: Fetch, now = Date.now(), concurrency = 8): Promise<{ id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; lang?: string }[]> {
  const j = (async (u: string) => { const r = await f(u, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<unknown>; });
  const list = ((await j(`${XUMO}/channels/list/10006.json?f=genreId&sort=hybrid&geoId=unknown`)) as { channel?: { item?: XumoChannel[] } }).channel?.item ?? [];
  const hour = new Date(now).getUTCHours();
  const want = list.filter((c) => c.guid?.value && c.title && !/drm/i.test(c.title) && c.properties?.is_drm !== 'true' && !/faith|shop/i.test(c.genre?.[0]?.value ?? '') && !plutoSkip({ name: c.title }) && !/^(jtv|shoplc|qvc|hsn)/i.test(c.title));
  const out: { id: string; name: string; group: string; country: string; url: string; quality: number; logo?: string; lang?: string }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < want.length) {
      const c = want[next++]!;
      const id = c.guid!.value!;
      try {
        const b = (await j(`${XUMO}/channels/channel/${id}/broadcast.json?hour=${hour}`)) as { assets?: { id?: string }[] };
        const asset = b.assets?.[0]?.id;
        if (!asset) continue;
        const a = (await j(`${XUMO}/assets/asset/${asset}.json?f=providers`)) as { providers?: { sources?: { uri?: string; produces?: string }[] }[] };
        const src = a.providers?.flatMap((p) => p.sources ?? []).find((x) => x.uri && /m3u8|mpegurl/i.test(`${x.produces ?? ''} ${x.uri}`))?.uri;
        if (!src || !/^https:\/\//.test(src)) continue;
        out.push({ id: `xumo.${id}`, name: c.title!.trim(), group: plutoGroup(c.genre?.[0]?.value), ...spanishCategory(c.genre?.[0]?.value), country: 'US', url: src, quality: 1080, logo: `https://image.xumo.com/v1/channels/channel/${id}/248x140.png?type=color_onBlack` });
      } catch { /* this channel is skipped this sweep */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, want.length) }, worker));
  return out;
}

/**
 * Xumo's own guide as XMLTV (its channels had none: 13 Dec 2026). Xumo publishes the schedule per day in four blocks
 * (`/epg/10006/<yyyymmdd>/<0-3>.json`, 50 channels a page), with the programme titles in an `assets` map. Today's blocks and tomorrow's
 * first are read, so the guide reaches ~30 h ahead. The channel's display name is its Xumo title: the guide merger matches by name.
 */
export async function xumoXmltv(f: Fetch, now = Date.now(), hours = 30): Promise<string> {
  const j = async (u: string) => {
    const r = await f(u, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<unknown>;
  };
  const list = ((await j(`${XUMO}/channels/list/10006.json?f=genreId&sort=hybrid&geoId=unknown`)) as { channel?: { item?: XumoChannel[] } }).channel?.item ?? [];
  const title = new Map(list.filter((c) => c.guid?.value && c.title).map((c) => [String(c.guid!.value), c.title!.trim()]));
  type Page = { totalChannels?: number; channels?: { channelId?: number | string; schedule?: { assetId?: string; start?: string; end?: string }[] }[]; assets?: Record<string, { title?: string; episodeTitle?: string; descriptions?: Record<string, string> }> };
  const day = (t: number) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
  const blocks = [0, 1, 2, 3].map((b) => `${day(now)}/${b}`).concat(`${day(now + 86_400_000)}/0`);
  const until = now + hours * 3600_000;
  const progs = new Map<string, string>();
  const used = new Set<string>();
  const one = async (block: string, offset: number): Promise<number> => {
    const p = (await j(`${XUMO}/epg/10006/${block}.json?limit=50&offset=${offset}&f=asset.title&f=asset.descriptions`)) as Page;
    for (const c of p.channels ?? []) {
      const cid = String(c.channelId ?? '');
      const name = title.get(cid);
      if (!name) continue;
      for (const s of c.schedule ?? []) {
        const a = p.assets?.[s.assetId ?? ''];
        const st = Date.parse(s.start ?? ''), en = Date.parse(s.end ?? '');
        if (!a?.title || !(en > now) || !(st < until) || !(en > st)) continue;
        const key = `${cid}@${st}`;
        if (progs.has(key)) continue;
        const d = a.descriptions?.medium ?? a.descriptions?.large ?? a.descriptions?.small;
        const sub = a.episodeTitle && a.episodeTitle !== a.title ? `<sub-title>${x(a.episodeTitle)}</sub-title>` : '';
        progs.set(key, `<programme start="${xt(new Date(st).toISOString())}" stop="${xt(new Date(en).toISOString())}" channel="xumo-${x(cid)}"><title>${x(a.title)}</title>${sub}${d ? `<desc>${x(d)}</desc>` : ''}</programme>`);
        used.add(cid);
      }
    }
    return p.totalChannels ?? 0;
  };
  // the first page of each block says how many channels there are; the rest of its pages follow, four requests at a time
  const jobs: [string, number][] = [];
  for (const b of blocks) {
    const total = await one(b, 0).catch(() => 0);
    for (let o = 50; o < total; o += 50) jobs.push([b, o]);
  }
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < jobs.length) { const [b, o] = jobs[next++]!; await one(b, o).catch(() => 0); } }));
  const ch = [...used].map((cid) => `<channel id="xumo-${x(cid)}"><display-name>${x(title.get(cid)!)}</display-name></channel>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<tv>\n${ch.join('\n')}\n${[...progs.values()].join('\n')}\n</tv>\n`;
}
