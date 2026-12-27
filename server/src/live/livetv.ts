// Live TV over Jellyfin's Live TV (source-agnostic): whatever tuners Jellyfin has — an HDHomeRun on an antenna,
// M3U playlists of free ad-supported streaming channels — with an XMLTV / Schedules Direct guide, and DVR
// recordings through Jellyfin timers. Every endpoint used is a @jellyfin/sdk LiveTvApi call (paths verified in
// tests/contract/livetv.test.ts):
//   GET  /LiveTv/Channels            channels (+ user favourites)
//   POST /LiveTv/Programs            the guide window (POST: hundreds of channel ids don't fit a query string)
//   GET  /LiveTv/Timers/Defaults     defaults for a recording of a programme
//   POST /LiveTv/Timers              record one airing          DELETE /LiveTv/Timers/{id}
//   POST /LiveTv/SeriesTimers        record a series            DELETE /LiveTv/SeriesTimers/{id}
//   GET  /LiveTv/Timers, /LiveTv/SeriesTimers, /LiveTv/Recordings
//   POST/DELETE /UserFavoriteItems/{channelId}                  channel favourites
//   POST /Items/{channelId}/PlaybackInfo (AutoOpenLiveStream) to tune; POST /LiveStreams/Close on stop frees the tuner
// Channel numbers like 3.1 are ATSC virtual channels from the antenna (HDHomeRun); plain numbers come from the free
// streaming (FAST) playlist (e.g. FastChannels' M3U + XMLTV). ATSC 3.0 channels with DRM can't be tuned by anything
// Jellyfin talks to, so the antenna lineup is the unencrypted ATSC 1.0 simulcast.
import type { BaseItemDto, SeriesTimerInfoDto, TimerInfoDto } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { orderByNumber } from '../../../shared/live/channelOrder';
import { favKey } from '../../../shared/channel-health';
import { ItemFields, ItemSortBy, SortOrder } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import type { LiveChannel, LiveInfo, LiveProgram, Recording, RecordingsData, SeriesTimer, SportsEvent, Timer } from '../../../shared/types';
import { linkSportsToGuide, tidyPrograms } from '../../../shared/live/guide';
import type { SwrCache } from '../../../shared/swr';
import type { JellyfinAdapter } from '../upstream/jellyfin';
import { jfChannelLogo, jfImg, recStillImg } from '../catalog/map';
import { HttpError } from '../errors';
import type { GuideDiskCopy } from './guidedisk';
import { starsToMove } from './truenames';

export interface LiveSession {
  token: string;
  userId: string;
  isKids?: boolean;
}

const jfId = (id: string) => id.replace(/^jf-/, '');

/** "7.1" style numbers are ATSC virtual channels (antenna via HDHomeRun); plain numbers come from M3U playlists */
function channelSource(number: string | null | undefined, tunerHint?: string | null): LiveChannel['source'] {
  if (/hdhomerun|hdhr/i.test(tunerHint ?? '')) return 'antenna';
  if (/m3u/i.test(tunerHint ?? '')) return 'streaming';
  return /^\d+\.\d+$/.test(number ?? '') ? 'antenna' : 'streaming';
}

/** "2026-10-29T15:00:00.0000000Z" -> "2026-10-29T15:00:00Z": same instant, 5 bytes less, x ~10k programmes */
const shortTime = (t: string | null | undefined): string => (t ?? '').replace(/\.0+Z$/, 'Z');

/**
 * One guide cell. The guide is ~10k of these, so the payload is the page-load cost: false flags are omitted (every flag
 * is optional and read as truthy) and `overview` is left out unless asked for: it was a third of the bytes and is only
 * shown for the one focused / opened programme, which fetches it on demand (GET /api/live/program/:id).
 */
/** guide genres that mean "not a live game" even under Sports (seen in Edison's real guide, 15 Dec 2026) */
const SPORT_TALK = new Set(['sports talk', 'talk show', 'classic sport event', 'documentary', 'anthology', 'news']);
/** what the guide's genres say about a sports programme (see LiveProgram.sportKind) */
export function sportKindOf(genres: readonly (string | null | undefined)[] | null | undefined): LiveProgram['sportKind'] {
  const g = (genres ?? []).map((x) => (x ?? '').toLowerCase());
  if (g.some((x) => SPORT_TALK.has(x))) return 'talk';
  return g.includes('sports') ? 'event' : undefined;
}

export function programFrom(p: BaseItemDto, withOverview = false): LiveProgram {
  const ep = p.EpisodeTitle ? `${p.ParentIndexNumber && p.IndexNumber ? `S${p.ParentIndexNumber} · E${p.IndexNumber} · ` : ''}${p.EpisodeTitle}` : undefined;
  return {
    id: p.Id!, title: p.Name ?? '', start: shortTime(p.StartDate), end: shortTime(p.EndDate), genre: p.Genres?.[0] ?? undefined, episode: ep,
    ...(withOverview && p.Overview ? { overview: p.Overview } : {}),
    ...(p.IsSports ? { isSports: true } : {}), ...(p.IsNews ? { isNews: true } : {}), ...(p.IsKids ? { isKids: true } : {}), ...(p.IsMovie ? { isMovie: true } : {}),
    ...(p.IsPremiere || (p.IsSeries === true && p.IsRepeat === false) ? { isNew: true } : {}),
    ...(p.IsRepeat ? { isRepeat: true } : {}), ...(p.IsPremiere ? { isPremiere: true } : {}),
    // sports listings only (news and talk channels would otherwise all carry it: the guide payload is the page-load cost)
    ...(p.IsSports && sportKindOf(p.Genres) ? { sportKind: sportKindOf(p.Genres) } : {}),
    seriesId: p.SeriesId ?? undefined, timerId: p.TimerId ?? undefined, seriesTimerId: p.SeriesTimerId ?? undefined,
  };
}

export interface MergedChannel { c: BaseItemDto; number: string; alts: string[]; programs: LiveProgram[] }

/**
 * One row per channel. Jellyfin lists a channel once per tuner / playlist that carries it (Bloomberg TV from the iptv-org
 * playlist AND from a FAST playlist, both number 43): same normalised name + same kind of source = the same channel. The
 * best copy leads (it has a logo, then the longer guide, then comes first), the others' ids are kept as `alts` (playback
 * is resolved by channel name, so every copy's streams stay failover candidates), and a missing logo / guide is filled from a twin.
 */
export function mergeDuplicateChannels(channels: BaseItemDto[], byChannel: Map<string, LiveProgram[]>, keyOf: (name: string | null | undefined) => string): MergedChannel[] {
  const groups = new Map<string, BaseItemDto[]>();
  const order: Array<BaseItemDto[]> = [];
  channels.forEach((c, i) => {
    const k = keyOf(c.Name);
    const gk = k ? `${k}|${channelSource(c.ChannelNumber)}` : `#${i}`;
    const g = groups.get(gk);
    if (g) g.push(c);
    else { const n = [c]; groups.set(gk, n); order.push(n); }
  });
  const progs = (c: BaseItemDto) => byChannel.get(c.Id ?? '') ?? [];
  return order.map((g) => {
    const lead = g.find((c) => c.ImageTags?.Primary) ?? g[0]!;
    const withProgs = progs(lead).length ? lead : g.reduce((a, b) => (progs(b).length > progs(a).length ? b : a), lead);
    const first = g[0]!;
    const number = first.ChannelNumber ?? String(channels.indexOf(first) + 1);
    const merged: BaseItemDto = g.some((c) => c.UserData?.IsFavorite) && !lead.UserData?.IsFavorite ? { ...lead, UserData: { ...(lead.UserData ?? {}), IsFavorite: true } as BaseItemDto['UserData'] } : lead;
    return { c: merged, number: lead.ChannelNumber ?? number, alts: g.filter((c) => c !== lead && c.Id).map((c) => c.Id!), programs: progs(withProgs) };
  });
}

// How long the guide's upstream answers are reused. The programme query is the heaviest call the app makes to Jellyfin (live NAS,
// 9 Dec 2026: 17,890 programmes, 16 MB of JSON, ~10 s and ~10 CPU-seconds in Jellyfin per call), and the Live keep-warm
// (app.ts, every 25 s for 3 h after a Live visit) used to repeat it every 2 minutes per profile. Its content only changes when
// Jellyfin refreshes its guide (daily, or when the playlist changes) or a recording changes (invalidated below), and the window
// itself moves every half hour (a new cache key), so it is kept for that half hour. The channel list changes even more rarely;
// a favourite toggled here invalidates it at once.
export const PROGRAMMES_TTL_MS = 30 * 60_000;
export const CHANNELS_TTL_MS = 5 * 60_000;
/** how long a star / unstar press outranks what Jellyfin's channel list says (a list fetched before the press can land after it) */
export const FAV_INTENT_MS = 2 * CHANNELS_TTL_MS;
/**
 * at a half-hour rollover the new window gets this long before the last window's programmes answer instead. 0: the query is never
 * that fast (live NAS: 10-13 s quiet, 20 s+ busy), so any wait was only added to every Live open at the half hour (was 1.5 s).
 */
export const ROLLOVER_WAIT_MS = 0;
/**
 * The programme query's own time limit. Jellyfin's shared 20 s (JELLYFIN_TIMEOUT_MS) was too short for it: 15 Dec 2026 on the live
 * NAS it was ~30k programmes, 26 MB and 12.8 s when quiet, and right after a restart (Jellyfin busy) it ran past 20 s, so /api/live
 * answered 502 "Live TV unavailable". Nobody waits on it any more once an earlier guide exists (that one answers), so it may take longer.
 */
export const GUIDE_QUERY_TIMEOUT_MS = 90_000;
/** an earlier guide still answers while it reaches at least this far past the window's start (now - 30 min .. +1 h: what the page opens on) */
const STALE_MIN_AHEAD_MS = 90 * 60_000;

/** the id of a starred channel that is not in Jellyfin's list: this + its favKey */
const GONE = 'gone-';

export class LiveTvService {
  /** programme id -> overview, filled as the guide loads (ids are global; bounded) so the lazy endpoint costs no upstream call */
  private overviews = new Map<string, string>();
  private assembled = new Map<string, { channels: unknown; progs: unknown; out: LiveChannel[] }>();
  /** per user: the newest window's programmes that loaded, and a programme query still running (see guide(): the half-hour rollover) */
  private progsLast = new Map<string, { start: number; end: number; items: BaseItemDto[]; disk?: true }>();
  /** users whose guide copy on disk was already read (once per process) */
  private diskRead = new Map<string, Promise<void>>();
  private progsPending = new Map<string, { start: number; end: number; p: Promise<BaseItemDto[]> }>();

  private loadProgs(uid: string, start: number, end: number, load: () => Promise<BaseItemDto[]>): Promise<BaseItemDto[]> {
    const pend = this.progsPending.get(uid);
    if (pend && pend.start === start && pend.end === end) return pend.p;
    const p = load().then((items) => {
      const l = this.progsLast.get(uid);
      if (!l || l.start <= start) {
        this.progsLast.set(uid, { start, end, items });
        // the copy a restart starts from (a restart used to wait 13-20 s+ for the first guide, and could fail outright)
        if (this.disk && (!l || l.start !== start || l.disk)) void this.disk.write(uid, { start, end, items }).catch(() => undefined);
      }
      return items;
    }).finally(() => { if (this.progsPending.get(uid)?.p === p) this.progsPending.delete(uid); });
    this.progsPending.set(uid, { start, end, p });
    return p;
  }

  constructor(private jf: JellyfinAdapter, private cache: SwrCache, private now: () => number = Date.now, private favs?: { get(user: string): Map<string, string>; set(user: string, key: string, name: string, on: boolean): void }, private disk?: GuideDiskCopy) {}

  /** after a restart: the user's last guide from disk, so the first guide answers at once (read once; never newer than what loaded) */
  private fromDisk(uid: string): Promise<void> {
    if (!this.disk) return Promise.resolve();
    let p = this.diskRead.get(uid);
    if (!p) {
      p = this.disk.read(uid).then((v) => {
        if (v && !this.progsLast.has(uid)) this.progsLast.set(uid, { ...v, disk: true });
      }).catch(() => undefined);
      this.diskRead.set(uid, p);
    }
    return p;
  }

  /** a channel's stable identity for favourites: its name, lower-cased, letters and digits only (Jellyfin's channel ids change when the list is rebuilt) */
  private chNames = new Map<string, Map<string, string>>();
  /** the profile's latest star / unstar presses by favKey: they win over a channel list that was read before them */
  private favIntent = new Map<string, Map<string, { on: boolean; at: number }>>();
  // ("+" counts: "News12+ New York" is another channel than "News12 New York", 13 Dec 2026; they were merged into one row)
  private favKey = favKey;
  /** the channel's real name from the lineup (IptvOrg.realName): Jellyfin drops a leading number from a name. Set by app.ts. */
  realName?: (listed: string, number?: string | null) => string | undefined;

  /** the synopsis of one guide programme (the guide itself ships without them); '' when unknown */
  async overview(s: LiveSession, programId: string): Promise<string> {
    const hit = this.overviews.get(programId);
    if (hit !== undefined) return hit;
    await this.guide(s, 24).catch(() => []);
    // (an earlier guide answered while the new one loads: the disk copy carries no synopses, the running query does)
    if (!this.overviews.has(programId)) await this.progsPending.get(s.userId)?.p.catch(() => undefined);
    return this.overviews.get(programId) ?? '';
  }

  /** Channels + guide: from 30 min before the current half hour, `hours` long. */
  async guide(s: LiveSession, hours = 24): Promise<LiveChannel[]> {
    const api = this.jf.liveTv(s.token);
    const start = Math.floor(this.now() / 1800_000) * 1800_000 - 1800_000;
    const want = Math.min(48, Math.max(1, hours));
    // one upstream query serves every guide length: Sports/Live/the player bar ask for 36 / 24 / 3 h, and each used to cost its own
    // ~6 s Jellyfin programme query. The window is bucketed (<=36 h -> 36, else 48) and each request slices its own length from it.
    const end = start + (want <= 36 ? 36 : 48) * 3600_000;
    const cut = start + want * 3600_000;
    // hours <= 0: just the channel list (search, the channel picker): no programme query at all
    let channels = await this.cache.get(`live:ch:${s.userId}`, CHANNELS_TTL_MS, async () =>
      (await api.getLiveTvChannels({ userId: s.userId, enableUserData: true, enableImages: true, imageTypeLimit: 1, sortBy: [ItemSortBy.SortName], sortOrder: SortOrder.Ascending, isKids: s.isKids || undefined, limit: 5000 })).data.Items ?? [],
    );
    const pgKey = `live:pg:${s.userId}:${start}:${end}`;
    // a new half-hour window: the user's older windows (16 MB of programmes each on the NAS) are dropped, not left to age out of the cache
    if (hours > 0 && !this.cache.peek(pgKey)) this.cache.invalidateWhere((k) => k.startsWith(`live:pg:${s.userId}:`) && !k.startsWith(`live:pg:${s.userId}:${start}:`));
    const load = () => this.cache.get(pgKey, PROGRAMMES_TTL_MS, async () =>
      // POST /LiveTv/Programs: hundreds of channel ids would make a GET query string too long
      (await api.getPrograms({
        getProgramsDto: {
          UserId: s.userId, ChannelIds: channels.map((c) => c.Id!).filter(Boolean), MinEndDate: new Date(start).toISOString(), MaxStartDate: new Date(end).toISOString(),
          SortBy: [ItemSortBy.StartDate], SortOrder: [SortOrder.Ascending], Fields: [ItemFields.Overview, ItemFields.Genres], EnableImages: false, Limit: 60_000, EnableTotalRecordCount: false,
        },
      }, { timeout: GUIDE_QUERY_TIMEOUT_MS })).data.Items ?? [],
    );
    let progs: BaseItemDto[];
    if (hours <= 0) progs = [];
    else {
      // The half hour moved: the new window's programme query is ~10 s and 16 MB in Jellyfin. The last window's programmes cover this
      // one (it starts 30 min earlier and runs 36 h), so they answer at once while the new query runs, and a query still running for the
      // last window is waited on instead of a second one started beside it (13 Dec 2026: right after a restart, at the half hour, a
      // guide asked during the first build failed with "Live TV unavailable" four times in 20 s).
      //
      // An earlier guide answers even when it stops short of this request's end (15 Dec 2026, live: the Sports dock and the keep-warm
      // ask 36 h, the last window ends 30 min before that, so it was never used and every half hour waited on Jellyfin's 13 s+ query;
      // when that ran past its time limit /api/live was a 502 "Bad Gateway" on the Live page). Its last half hour is simply missing
      // for a few seconds, 36 h out. After a restart the copy on disk is that earlier guide.
      const uid = s.userId;
      if (!this.progsLast.has(uid)) await this.fromDisk(uid);
      const last = this.progsLast.get(uid);
      const pend = this.progsPending.get(uid);
      const ahead = start + STALE_MIN_AHEAD_MS;
      const older = this.cache.peek(pgKey) ? null
        : last && (last.start < start || last.disk) && last.end >= ahead ? Promise.resolve<BaseItemDto[] | null>(last.items)
          : pend && pend.start < start && pend.end >= ahead ? pend.p.catch(() => null) : null;
      // the new window's query failed (Jellyfin slow or restarting): any earlier guide still covering now answers instead of a 502
      const orLast = (e: unknown): BaseItemDto[] => {
        const l = this.progsLast.get(uid);
        if (l && l.end >= ahead) return l.items;
        throw e;
      };
      if (!older) progs = await this.loadProgs(uid, start, end, load).catch(orLast);
      else {
        const before = pend && pend.start < start ? pend.p.catch(() => undefined) : Promise.resolve(undefined);
        const fresh = before.then(() => this.loadProgs(uid, start, end, load));
        void fresh.catch(() => undefined);
        const quick = await Promise.race([fresh.catch(() => null), older.then(() => new Promise<null>((r) => setTimeout(() => r(null), ROLLOVER_WAIT_MS)))]);
        progs = quick ?? (await older) ?? (await fresh.catch(orLast));
      }
    }
    // same inputs (the SWR cache hands back the same arrays) -> the same assembled guide, so everything downstream that
    // keys on its identity (the serialised /api/live body, its ETag, its brotli) is reused instead of rebuilt per request
    const memoKey = `${s.userId}:${hours <= 0 ? 0 : `${start}:${cut}`}`;
    const memo = this.assembled.get(memoKey);
    if (memo && memo.channels === channels && memo.progs === progs) return memo.out;
    const raw = channels;
    const rn = this.realName;
    channels = rn ? raw.map((c) => { const n = rn(c.Name ?? '', c.ChannelNumber); return n && n !== c.Name ? { ...c, Name: n } : c; }) : raw;
    const byChannel = new Map<string, LiveProgram[]>();
    if (this.overviews.size > 60_000) this.overviews.clear();
    for (const p of progs) {
      if (!p.ChannelId) continue;
      if (p.Id && p.Overview) this.overviews.set(p.Id, p.Overview);
      if (p.StartDate && new Date(p.StartDate).getTime() >= cut) continue;
      // (the last window's list, answering at a rollover, starts 30 min earlier: what ended before this window is left out)
      if (p.EndDate && new Date(p.EndDate).getTime() < start) continue;
      const list = byChannel.get(p.ChannelId);
      if (list) list.push(programFrom(p));
      else byChannel.set(p.ChannelId, [programFrom(p)]);
    }
    // overlapping guide feeds (two schedules on one channel) would draw cells on top of each other: one clean timeline per channel
    for (const [id, list] of byChannel) byChannel.set(id, tidyPrograms(list));
    // favourites survive a rebuilt channel list: ours (by stable name) OR Jellyfin's; Jellyfin-only ones are copied here, ours missing on Jellyfin are re-applied there
    this.chNames.set(s.userId, new Map(channels.filter((c) => c.Id).map((c) => [c.Id!, c.Name ?? ''])));
    const mine = this.favs?.get(s.userId);
    const intent = this.freshIntents(s.userId);
    if (this.favs && mine) {
      // a channel the lineup renamed (truenames.ts) keeps its star
      for (const r of starsToMove(mine, new Set(channels.map((c) => this.favKey(c.Name))), (n) => this.favKey(n))) {
        this.favs.set(s.userId, r.to, r.name, true); mine.set(r.to, r.name);
        this.favs.set(s.userId, r.from, '', false); mine.delete(r.from);
      }
      for (const c of channels) {
        const k = this.favKey(c.Name);
        if (!k || intent?.has(k)) continue;
        const jfFav = !!c.UserData?.IsFavorite;
        if (jfFav && !mine.has(k)) { this.favs.set(s.userId, k, c.Name ?? '', true); mine.set(k, c.Name ?? ''); }
        else if (!jfFav && mine.has(k) && c.Id) void this.jf.setFavorite(s.token, s.userId, c.Id, true).catch(() => {});
      }
    }
    // by channel number and nothing else (shared/live/channelOrder.ts): favourites, channels without a guide and channels that are down stay at their number
    const out = orderByNumber(mergeDuplicateChannels(channels, byChannel, this.favKey).map(({ c, number, alts, programs }): LiveChannel => ({
      id: `jf-${c.Id}`, number, name: c.Name ?? '', logoSeed: c.Id ?? '', logo: jfChannelLogo(c.Id, c.ImageTags?.Primary),
      source: channelSource(c.ChannelNumber), favorite: intent?.get(this.favKey(c.Name))?.on ?? (!!c.UserData?.IsFavorite || (!!mine && mine.has(this.favKey(c.Name)))), hd: !!c.IsHD, programs,
      ...(alts.length ? { altIds: alts.map((a) => `jf-${a}`) } : {}),
    })).concat(this.missingStarred(s, channels, mine, intent)));
    if (this.assembled.size >= 24) this.assembled.delete(this.assembled.keys().next().value as string);
    this.assembled.set(memoKey, { channels: raw, progs, out });
    return out;
  }

  /**
   * Starred channels Jellyfin does not list right now (their source left the lineup, or Jellyfin is between two lineups): they keep their place,
   * marked off air, until they are back or un-starred (Edison, 21 Dec 2026: "shouldnt they always be up there").
   */
  private missingStarred(s: LiveSession, channels: BaseItemDto[], mine: Map<string, string> | undefined, intent: Map<string, { on: boolean }> | undefined): LiveChannel[] {
    if (!mine?.size || !channels.length || s.isKids) return [];
    const here = new Set(channels.map((c) => this.favKey(c.Name)));
    const names = this.chNames.get(s.userId);
    const out: LiveChannel[] = [];
    for (const [k, name] of mine) {
      if (here.has(k) || intent?.get(k)?.on === false) continue;
      const id = `${GONE}${k}`;
      names?.set(id, name || k);
      out.push({ id: `jf-${id}`, number: '', name: name || k, logoSeed: k, favorite: true, dead: true, programs: [] });
    }
    return out;
  }
  /** the name of a starred channel that is not in the lineup right now, from its stand-in id */
  goneName(user: string, titleId: string): string | undefined {
    if (!titleId.startsWith(`jf-${GONE}`)) return undefined;
    return this.chNames.get(user)?.get(jfId(titleId)) ?? this.favs?.get(user).get(titleId.slice(3 + GONE.length)) ?? '';
  }

  /** the presses still inside FAV_INTENT_MS (older ones are dropped); undefined when there are none */
  private freshIntents(user: string): Map<string, { on: boolean; at: number }> | undefined {
    const m = this.favIntent.get(user);
    if (!m) return undefined;
    const t = this.now();
    for (const [k, v] of m) if (t - v.at > FAV_INTENT_MS) m.delete(k);
    if (!m.size) this.favIntent.delete(user);
    return m.size ? m : undefined;
  }

  /** the user's assembled guides: rebuilt on the next ask (a star changes them even when Jellyfin's arrays are the same objects) */
  private dropAssembled(user: string): void {
    for (const k of [...this.assembled.keys()]) if (k.startsWith(`${user}:`)) this.assembled.delete(k);
  }

  /**
   * Star / unstar a channel, so that it holds every time (Edison, 14 Dec 2026: "the favorite system needs to work every time"):
   *  - the channel's name is looked up even when no guide was built since a restart (the press came from the player first),
   *  - the press is remembered for FAV_INTENT_MS and wins over a channel list read before it (an in-flight Jellyfin read that lands
   *    after the press used to re-star an unstarred channel through the "Jellyfin-only favourite" copy below),
   *  - our stored favourite is the truth: when it was written, a Jellyfin write that fails is put right by the next guide build.
   */
  async favorite(s: LiveSession, channelId: string, on: boolean): Promise<void> {
    const jid = jfId(channelId);
    if (!this.chNames.get(s.userId)?.has(jid)) await this.guide(s, 0).catch(() => []);
    const names = this.chNames.get(s.userId);
    const name = names?.get(jid) ?? '';
    const key = this.favKey(name);
    if (key) {
      const m = this.favIntent.get(s.userId) ?? new Map<string, { on: boolean; at: number }>();
      m.set(key, { on, at: this.now() });
      this.favIntent.set(s.userId, m);
    }
    const stored = !!(this.favs && name);
    if (stored) this.favs!.set(s.userId, key, name, on);
    this.cache.invalidate(`live:ch:${s.userId}`);
    this.dropAssembled(s.userId);
    // a channel listed twice (same name) is one channel: star / unstar every copy, so none of them contradicts the stored favourite
    const ids = new Set<string>([jid]);
    if (key && names) for (const [id, n] of names) if (this.favKey(n) === key) ids.add(id);
    try {
      for (const id of ids) {
        if (id.startsWith(GONE)) continue; // (not on Jellyfin: the stored favourite is the only one)
        if (id === jid && !stored) await this.jf.setFavorite(s.token, s.userId, id, on);
        else await this.jf.setFavorite(s.token, s.userId, id, on).catch(() => undefined);
      }
    } finally {
      this.cache.invalidate(`live:ch:${s.userId}`);
      this.dropAssembled(s.userId);
    }
  }

  /** Record one airing (POST /LiveTv/Timers) or its series (POST /LiveTv/SeriesTimers), from Jellyfin's defaults. */
  async record(s: LiveSession, programId: string, series = false): Promise<Timer | SeriesTimer> {
    if (s.isKids) throw new HttpError(403, 'Kids profiles can’t schedule recordings');
    const api = this.jf.liveTv(s.token);
    const defaults = (await api.getDefaultTimer({ programId })).data;
    this.invalidate(s);
    if (series) {
      const body: SeriesTimerInfoDto = { ...defaults, RecordNewOnly: true, RecordAnyChannel: false, RecordAnyTime: true };
      await api.createSeriesTimer({ seriesTimerInfoDto: body });
      return { id: defaults.Id ?? `series-${programId}`, title: defaults.Name ?? '', channelId: defaults.ChannelId ? `jf-${defaults.ChannelId}` : undefined, channelName: defaults.ChannelName ?? undefined, newOnly: true, anyChannel: false };
    }
    const timer: TimerInfoDto = { ...defaults, ProgramId: programId };
    await api.createTimer({ timerInfoDto: timer });
    // Jellyfin assigns its own id on create: the one in `defaults` is a throwaway, and cancelling with it is a 404
    const real = await this.findTimer(s, programId).catch(() => undefined);
    return timerFrom(real ?? timer);
  }

  /** a timer by its id or by the programme it records, running ones included (isScheduled hides those) */
  private async findTimer(s: LiveSession, idOrProgram: string): Promise<TimerInfoDto | undefined> {
    const items = (await this.jf.liveTv(s.token).getTimers({})).data.Items ?? [];
    return items.find((x) => x.Id === idOrProgram) ?? items.find((x) => x.ProgramId === idOrProgram || x.ProgramInfo?.Id === idOrProgram);
  }

  async cancel(s: LiveSession, timerId: string, series = false): Promise<void> {
    const api = this.jf.liveTv(s.token);
    if (series) await api.cancelSeriesTimer({ timerId });
    else {
      try { await api.cancelTimer({ timerId }); }
      catch (e) {
        if ((e as { response?: { status?: number } }).response?.status !== 404) throw e;
        const real = await this.findTimer(s, timerId);   // a stale or programme id: stop the timer it really means
        if (!real?.Id || real.Id === timerId) throw e;
        await api.cancelTimer({ timerId: real.Id });
      }
    }
    this.invalidate(s);
  }

  /**
   * delete a finished (or running) recording AND its file. Jellyfin's own DELETE /LiveTv/Recordings/{id} only drops the
   * library entry (the .ts file stays on the NAS and a running ffmpeg keeps writing it), so: stop the timer that is
   * recording it, then remove the item through /Items/{id} (server key), which deletes the file location too.
   */
  async deleteRecording(s: LiveSession, recordingId: string): Promise<void> {
    const id = recordingId.replace(/^jf-/, '');
    if (!/^[0-9a-f]{32}$/i.test(id.replace(/-/g, ''))) throw new HttpError(400, 'Unknown recording');
    const item = await this.jf.item(s.token, s.userId, id).catch(() => null);
    if (item?.TimerId) await this.jf.liveTv(s.token).cancelTimer({ timerId: item.TimerId }).catch(() => undefined);
    try {
      await this.jf.deleteItem(id);
    } catch (e) {
      // only "not in the library" (404) falls back to the Live TV call; any other failure is reported, never a silent success that
      // leaves the file on the NAS (12 Dec 2026: recordings "deleted" on 9 Dec were still there)
      const st = (e as { response?: { status?: number } }).response?.status;
      if (st !== 404) throw new HttpError(502, `The recording couldn’t be deleted (${(e as Error).message.slice(0, 120)})`);
      await this.jf.liveTv(s.token).deleteRecording({ recordingId: id }).catch((x: { response?: { status?: number } }) => (x.response?.status === 404 ? undefined : Promise.reject(x)));
    }
    this.invalidate(s);
    // read it back: a recording that is still listed was not deleted
    const still = await this.jf.item(s.token, s.userId, id).catch(() => null);
    if (still?.Id) throw new HttpError(502, 'The recording is still there. Try again.');
  }

  private invalidate(s: LiveSession) {
    this.cache.invalidate(`live:pg:${s.userId}:`);
    this.cache.invalidate(`live:rec:${s.userId}`);
  }

  async recordings(s: LiveSession): Promise<RecordingsData> {
    return this.cache.get(`live:rec:${s.userId}`, 15_000, async () => {
      const api = this.jf.liveTv(s.token);
      const [rec, timers, series] = await Promise.all([
        api.getRecordings({ userId: s.userId, enableUserData: true, enableImages: true, imageTypeLimit: 1, fields: [ItemFields.Overview], limit: 200 }).then((r) => r.data.Items ?? []),
        api.getTimers({}).then((r) => r.data.Items ?? []),
        api.getSeriesTimers({}).then((r) => r.data.Items ?? []),
      ]);
      return {
        recordings: rec.map(recordingFrom),
        scheduled: timers.map(timerFrom),
        series: series.map((t) => ({ id: t.Id ?? '', title: t.Name ?? '', channelId: t.ChannelId ? `jf-${t.ChannelId}` : undefined, channelName: t.ChannelName ?? undefined, newOnly: !!t.RecordNewOnly, anyChannel: !!t.RecordAnyChannel })),
      };
    });
  }

  /** what the player overlay needs for a channel: now / next, and a recording of the current programme (Start over) */
  async liveInfo(s: LiveSession, channelItemId: string): Promise<LiveInfo> {
    const [guide, rec] = await Promise.all([this.guide(s, 4).catch(() => [] as LiveChannel[]), this.recordings(s).catch(() => null)]);
    // (a channel listed twice plays from either copy: its other ids are altIds)
    const ch = guide.find((c) => c.id === `jf-${channelItemId}` || !!c.altIds?.includes(`jf-${channelItemId}`));
    const t = this.now();
    const idx = ch ? ch.programs.findIndex((p) => Date.parse(p.start) <= t && Date.parse(p.end) > t) : -1;
    const now = idx >= 0 ? ch!.programs[idx] : undefined;
    const startOver = now && rec ? rec.recordings.find((r) => r.channelId === `jf-${channelItemId}` && (r.programId === now.id || (Date.parse(r.start) <= Date.parse(now.start) + 60_000 && Date.parse(r.end) >= Date.parse(now.end) - 60_000))) : undefined;
    return { channelId: `jf-${channelItemId}`, number: ch?.number ?? '', name: ch?.name ?? '', ...(ch?.logo ? { logo: ch.logo } : {}), now, next: idx >= 0 ? ch!.programs[idx + 1] : undefined, startOverId: startOver?.id, ...(ch?.favorite ? { favorite: true } : {}) };
  }

  /** Sportarr events (library) → the live channel airing them */
  async linkSports(s: LiveSession, events: SportsEvent[]): Promise<SportsEvent[]> {
    const guide = await this.guide(s, 24).catch(() => [] as LiveChannel[]);
    return linkSportsToGuide(events, guide, this.now());
  }
}

function recStatus(x?: string | null): Recording['status'] {
  return x === 'InProgress' ? 'recording' : x === 'Error' || x === 'Cancelled' ? 'failed' : 'completed';
}

export function recordingFrom(r: BaseItemDto): Recording {
  return {
    id: `jf-${r.Id}`, title: r.Name ?? '', episode: r.EpisodeTitle ?? undefined, channelId: r.ChannelId ? `jf-${r.ChannelId}` : '', channelName: r.ChannelName ?? '', start: r.StartDate ?? (r as { PremiereDate?: string }).PremiereDate ?? r.DateCreated ?? '', end: r.EndDate ?? r.StartDate ?? r.DateCreated ?? '',
    status: recStatus((r as { Status?: string }).Status ?? (r.IsLive ? 'InProgress' : 'Completed')), programId: (r as { ProgramId?: string }).ProgramId ?? undefined, seriesTimerId: r.SeriesTimerId ?? undefined,
    image: jfImg(r.Id, 'Primary', r.ImageTags?.Primary, 640) ?? jfImg(r.Id, 'Thumb', r.ImageTags?.Thumb, 640) ?? jfImg(r.Id, 'Backdrop', r.BackdropImageTags?.[0], 640) ?? jfImg(r.SeriesId ?? undefined, 'Primary', r.SeriesPrimaryImageTag, 640) , channelLogo: jfChannelLogo(r.ChannelId ?? undefined, r.ChannelPrimaryImageTag), still: recStatus((r as { Status?: string }).Status ?? (r.IsLive ? 'InProgress' : 'Completed')) === 'completed' ? recStillImg(r.Id, r.RunTimeTicks ? r.RunTimeTicks / 1e7 : r.StartDate && r.EndDate ? (Date.parse(r.EndDate) - Date.parse(r.StartDate)) / 1000 : undefined) : undefined,
    progress: r.UserData?.PlayedPercentage ? r.UserData.PlayedPercentage / 100 : undefined,
  };
}

function timerFrom(t: TimerInfoDto): Timer {
  const st = t.Status;
  return {
    id: t.Id ?? '', programId: t.ProgramId ?? '', channelId: t.ChannelId ? `jf-${t.ChannelId}` : '', channelName: t.ChannelName ?? '', title: t.Name ?? '', start: t.StartDate ?? '', end: t.EndDate ?? '',
    status: st === 'InProgress' ? 'recording' : st === 'ConflictedNotOk' ? 'conflict' : 'scheduled', seriesTimerId: t.SeriesTimerId ?? undefined,
  };
}
