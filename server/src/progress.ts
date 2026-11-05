// Progress ledger ↔ Jellyfin. Jellyfin keeps per-user state keyed by its own item id, which changes when Maintainerr
// evicts a title and it is re-requested later. The ledger (state.ts, keyed by TMDB/TVDB ids) is the durable copy:
//   • every progress/stop report is recorded (latest timestamp wins, "played" is sticky — shared/ledger.ts);
//   • on login, the user's resumable/played items are imported from Jellyfin (other clients: Swiftfin, Infuse…);
//   • when an item (re)appears under a new id, the ledger's state is written back into Jellyfin's UserData
//     (POST /UserItems/{itemId}/UserData), so every client resumes at the right place;
//   • Continue Watching / Up Next include titles that are NOT on the NAS any more ("On demand").
import type { BaseItemDto } from './jellyfin';
import { resumeStart } from '../../shared/resume';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { acceptReport, episodeKey, episodeKeys, keepEntries, movieKey, needsWriteBack, parseKey, resumable, rowActivity, showPlace, titleKeyOf, userDataFor, type LedgerEvent, type LedgerRow, type ShowPlace } from '../../shared/ledger';
import type { JellyfinAdapter } from './jellyfin';
import type { ProgressLedger } from './state';
import type { IndexedItem } from './tmdbindex';

export interface PlayMeta {
  key: string;
  keys: string[];
  kind: 'movie' | 'episode';
  tmdb?: number;
  tvdb?: number;
  season?: number;
  episode?: number;
  title?: string;
  episodeTitle?: string;
  durationSec?: number;
}

interface ActivePlay extends PlayMeta {
  profile: string;
  itemId: string;
  /** a real position (>= 1 s) has been reported in this session */
  reported?: boolean;
}

const ticks = (sec: number) => Math.round(sec * 10_000_000);
const secs = (t?: number | null) => (t ? t / 10_000_000 : 0);
const num = (v: unknown) => Number(v ?? 0) || undefined;

/**
 * How long a play stays in the Recently played row: RECENT_PLAYED_DAYS (default 30). An entry whose last play is older drops out of the
 * row (and a title not played again never comes back until it is). Only the row expires: watched marks, resume points and Up Next stay.
 */
export function recentDaysFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.RECENT_PLAYED_DAYS);
  return env.RECENT_PLAYED_DAYS !== undefined && env.RECENT_PLAYED_DAYS !== '' && Number.isFinite(n) && n >= 1 && n <= 3650 ? n : 30;
}

export class ProgressService {
  /** the Recently played window, days (tests and the admin page read it) */
  recentDays = recentDaysFromEnv();
  private active = new Map<string, ActivePlay>();
  private imported = new Map<string, number>();
  /** write-backs done (for tests and the admin page) */
  readonly log: { at: number; profile: string; key: string; itemId: string; positionSec: number; played: boolean }[] = [];

  constructor(private jf: JellyfinAdapter, readonly ledger: ProgressLedger, private serverKey: string | undefined, private now: () => number = Date.now) {}

  /** the token used to read/write another user's data: the server API key when configured */
  private tok(userToken?: string): string {
    return this.serverKey ?? userToken ?? '';
  }

  /** Stable ledger key for a Jellyfin movie or episode (the series supplies TMDB/TVDB ids for episodes). */
  metaFor(item: BaseItemDto, series?: BaseItemDto | { tmdb?: number; tvdb?: number; name?: string }): PlayMeta | null {
    const durationSec = secs(item.RunTimeTicks) || undefined;
    if (item.Type === BaseItemKind.Movie) {
      const tmdb = num(item.ProviderIds?.Tmdb);
      if (!tmdb) return null;
      const key = movieKey(tmdb);
      return { key, keys: [key], kind: 'movie', tmdb, title: item.Name ?? undefined, durationSec };
    }
    if (item.Type === BaseItemKind.Episode) {
      const ids = series ? ('Id' in series || 'ProviderIds' in series ? { tmdb: num((series as BaseItemDto).ProviderIds?.Tmdb), tvdb: num((series as BaseItemDto).ProviderIds?.Tvdb), name: (series as BaseItemDto).Name ?? undefined } : (series as { tmdb?: number; tvdb?: number; name?: string })) : {};
      const s = item.ParentIndexNumber ?? 1;
      const e = item.IndexNumber;
      if (e === undefined || e === null) return null;
      const key = episodeKey(ids, s, e);
      if (!key) return null;
      return { key, keys: episodeKeys(ids, s, e), kind: 'episode', tmdb: ids.tmdb, tvdb: ids.tvdb, season: s, episode: e, title: ids.name ?? item.SeriesName ?? undefined, episodeTitle: item.Name ?? undefined, durationSec };
    }
    return null;
  }

  /**
   * Before a play: reconcile the ledger with Jellyfin's copy for this item and return where to start.
   * Ledger newer (or the item id changed: a re-import) → write back into Jellyfin. Jellyfin newer (another client)
   * → record it in the ledger. Returns the resume position in seconds, 0 for "start over", undefined = no opinion.
   */
  async beforePlay(profile: string, userToken: string, meta: PlayMeta, item: BaseItemDto): Promise<number | undefined> {
    let row = this.ledger.find(profile, meta.keys);
    const ud = item.UserData;
    const jf = { positionSec: secs(ud?.PlaybackPositionTicks), played: !!ud?.Played };
    const jfAt = Date.parse(ud?.LastPlayedDate ?? '') || 0;
    if (!row) {
      if (jf.positionSec > 0 || jf.played) row = this.ledger.record(profile, { ...this.ev(meta, jfAt || this.now(), 'jellyfin'), positionSec: jf.positionSec, played: jf.played || undefined, itemId: item.Id ?? undefined });
      return row && resumable(row) ? resumeStart(row.positionSec) : undefined;
    }
    const differs = needsWriteBack(row, jf);
    if (differs && (row.updatedAt >= jfAt || row.itemId !== item.Id)) {
      await this.writeBack(profile, userToken, row, item.Id!);
    } else if (differs && jfAt > row.updatedAt) {
      row = this.ledger.record(profile, { ...this.ev(meta, jfAt, 'jellyfin'), positionSec: jf.positionSec, played: jf.played || undefined, itemId: item.Id ?? undefined });
    } else if (row.itemId !== item.Id && item.Id) this.ledger.markSynced(profile, row.key, item.Id, this.now());
    return resumable(row) ? resumeStart(row.positionSec) : row.played && row.positionSec === 0 ? 0 : undefined;
  }

  private ev(meta: PlayMeta, at: number, source: LedgerEvent['source']): LedgerEvent {
    return { key: meta.key, kind: meta.kind, tmdb: meta.tmdb, tvdb: meta.tvdb, season: meta.season, episode: meta.episode, title: meta.title, episodeTitle: meta.episodeTitle, durationSec: meta.durationSec, at, source };
  }

  async writeBack(profile: string, userToken: string | undefined, row: LedgerRow, itemId: string): Promise<void> {
    await this.jf.writeUserData(this.tok(userToken), profile, itemId, userDataFor(row));
    this.ledger.markSynced(profile, row.key, itemId, this.now());
    this.log.push({ at: this.now(), profile, key: row.key, itemId, positionSec: row.positionSec, played: row.played });
    if (this.log.length > 500) this.log.shift();
  }

  begin(playSessionId: string, profile: string, itemId: string, meta: PlayMeta): void {
    this.active.set(playSessionId, { ...meta, profile, itemId });
    if (this.active.size > 2000) this.active.delete(this.active.keys().next().value as string);
  }

  /** the time a report happened: the device's own clock when it sent one (a queued report keeps its time), never in the future, never older than a week */
  private stamp(at?: number): number {
    const now = this.now();
    if (!at || !Number.isFinite(at)) return now;
    return Math.min(now, Math.max(at, now - 7 * 86_400_000));
  }

  /** progress / pause / stop reports from our player */
  report(profile: string, playSessionId: string, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop', o: { at?: number; creditsAtSec?: number } = {}): LedgerRow | null {
    const a = this.active.get(playSessionId);
    if (!a || a.profile !== profile) return null;
    if (event === 'stop') this.active.delete(playSessionId);
    if (event === 'start' && positionSec <= 0) return null;
    const at = this.stamp(o.at);
    // a 0 from a player that has not got going yet, or a report older than what is stored, never moves the resume point
    if (!acceptReport(this.ledger.get(profile, a.key), positionSec, at, !!a.reported, event)) return this.ledger.get(profile, a.key) ?? null;
    if (positionSec >= 1) a.reported = true;
    const row = this.ledger.record(profile, { ...this.ev(a, at, 'report'), positionSec, itemId: a.itemId, creditsAtSec: o.creditsAtSec });
    // Jellyfin gets the same report from us, so its copy matches
    this.ledger.markSynced(profile, row.key, a.itemId, this.now());
    return row;
  }

  /** a report delivered late (held on the device while offline, or sent after the app was killed): no play session any more, so the item gives the meta */
  reportLate(profile: string, meta: PlayMeta, itemId: string, positionSec: number, at: number | undefined, o: { creditsAtSec?: number; durationSec?: number } = {}): LedgerRow | null {
    const t = this.stamp(at);
    const prev = this.ledger.get(profile, meta.key);
    if (!acceptReport(prev, positionSec, t, positionSec >= 1)) return prev ?? null;
    return this.ledger.record(profile, { ...this.ev({ ...meta, durationSec: o.durationSec ?? meta.durationSec }, t, 'report'), positionSec, itemId, creditsAtSec: o.creditsAtSec });
  }

  /** what retention must keep, per profile: everything in progress and the episode queued after a finished one */
  keepSet(sinceDays = 120, now = this.now()): ReturnType<typeof keepEntries> {
    const rows = this.ledger.all();
    const profiles = [...new Set(rows.map((r) => r.profile))];
    const next = profiles.flatMap((p) => this.nextUpRows(p, sinceDays, now));
    return keepEntries(rows.filter((r) => r.updatedAt >= now - sinceDays * 86_400_000), next);
  }

  /** explicit watched / unwatched from the app */
  mark(profile: string, meta: PlayMeta, played: boolean, itemId?: string): LedgerRow {
    return this.ledger.record(profile, { ...this.ev(meta, this.now(), 'manual'), played, explicit: true, itemId });
  }

  /** Pull the user's resumable + played items from Jellyfin into the ledger (at most every 6 h per profile). */
  async importFromJellyfin(profile: string, userToken: string, force = false): Promise<number> {
    const last = this.imported.get(profile) ?? 0;
    if (!force && this.now() - last < 6 * 3600_000) return 0;
    this.imported.set(profile, this.now());
    const [res, played] = await Promise.all([this.jf.progressItems(userToken, profile, 'resumable', 500), this.jf.progressItems(userToken, profile, 'played', 5000)]);
    const seriesIds = [...new Set([...res, ...played].filter((i) => i.Type === BaseItemKind.Episode && i.SeriesId).map((i) => i.SeriesId!))];
    const series = seriesIds.length ? await this.jf.providerIds(userToken, profile, seriesIds) : new Map();
    const evs: LedgerEvent[] = [];
    const seen = new Map<string, string>();
    for (const it of [...res, ...played]) {
      const meta = this.metaFor(it, it.SeriesId ? series.get(it.SeriesId) : undefined);
      if (!meta || !it.Id) continue;
      const ud = it.UserData;
      // a title marked watched in Jellyfin (or imported by Trakt / another tool) often has no LastPlayedDate: it still counts.
      // Timestamp 1 = "older than any real report", so a genuine later event always wins but the watched state is never lost.
      const at = Date.parse(ud?.LastPlayedDate ?? '') || (ud?.Played ? 1 : 0);
      if (!at) continue;
      const pos = secs(ud?.PlaybackPositionTicks);
      if (pos > 0) evs.push({ ...this.ev(meta, at, 'jellyfin'), positionSec: pos, itemId: it.Id });
      if (ud?.Played) evs.push({ ...this.ev(meta, at, 'jellyfin'), played: true, itemId: it.Id });
      seen.set(meta.key, it.Id);
    }
    const n = this.ledger.recordMany(profile, evs);
    for (const [key, itemId] of seen) this.ledger.markSynced(profile, key, itemId, this.now());
    return n;
  }

  /**
   * The TMDB→Jellyfin index changed (new items, or an existing TMDB id now points at a different item: evicted and
   * re-imported). For every ledger title affected, write the ledger's state into the new item(s) for every profile.
   * `prev` null = first index since start (reconcile everything the ledger knows).
   */
  async onIndexChange(prev: Map<string, IndexedItem[]> | null, next: Map<string, IndexedItem[]>): Promise<number> {
    let n = 0;
    const titles = new Set(this.ledger.all().map((r) => titleKeyOf(r.key)));
    for (const tk of titles) {
      const pk = parseKey(tk);
      if (!pk || pk.db !== 'tmdb') continue;
      const ixKey = `${pk.kind === 'movie' ? 'movie' : 'tv'}:${pk.id}`;
      const now = next.get(ixKey);
      if (!now?.length) continue;
      const before = prev?.get(ixKey);
      if (prev && before && before.map((x) => x.id).join() === now.map((x) => x.id).join()) continue;
      n += await this.reconcileTitle(tk, now[0].id).catch(() => 0);
    }
    return n;
  }

  /** write the ledger rows of one title into the given Jellyfin item (movie) or its episodes (series) */
  async reconcileTitle(titleKey: string, itemId: string): Promise<number> {
    const pk = parseKey(titleKey);
    if (!pk) return 0;
    const rows = this.ledger.byTitle(titleKey);
    let n = 0;
    if (pk.kind === 'movie') {
      for (const r of rows) {
        if (r.itemId === itemId && r.syncedAt && r.syncedAt >= r.updatedAt) continue;
        const ud = await this.jf.userData(this.tok(), r.profile, itemId).catch(() => undefined);
        if (needsWriteBack(r, ud ? { positionSec: secs(ud.PlaybackPositionTicks), played: !!ud.Played } : undefined)) {
          await this.writeBack(r.profile, undefined, r, itemId);
          n++;
        } else this.ledger.markSynced(r.profile, r.key, itemId, this.now());
      }
      return n;
    }
    const byProfile = new Map<string, LedgerRow[]>();
    for (const r of rows) byProfile.set(r.profile, [...(byProfile.get(r.profile) ?? []), r]);
    for (const [profile, rs] of byProfile) {
      const eps = await this.jf.episodes(this.tok(), profile, itemId).catch(() => [] as BaseItemDto[]);
      for (const r of rs) {
        const ep = eps.find((e) => (e.ParentIndexNumber ?? 1) === r.season && e.IndexNumber === r.episode);
        if (!ep?.Id || (r.itemId === ep.Id && r.syncedAt && r.syncedAt >= r.updatedAt)) continue;
        const ud = ep.UserData;
        if (needsWriteBack(r, ud ? { positionSec: secs(ud.PlaybackPositionTicks), played: !!ud.Played } : undefined)) {
          await this.writeBack(profile, undefined, r, ep.Id);
          n++;
        } else this.ledger.markSynced(profile, r.key, ep.Id, this.now());
      }
    }
    return n;
  }

  /** ledger rows worth showing in Continue Watching (in the resume window, not hidden), most recent first */
  continueRows(profile: string, sinceDays = 120): LedgerRow[] {
    return this.ledger.list(profile, { since: this.now() - sinceDays * 86_400_000, limit: 300 }).filter((r) => resumable(r));
  }

  /**
   * Every title the profile started or finished within the Recently played window (RECENT_PLAYED_DAYS), newest play first, ONE row per
   * show / film (the latest thing played of it: dedupe happens before the limit, so one binge cannot push every other show out).
   * Hidden-from-Continue rows still count. Plays at or before the profile's "Clear Recently played" time are left out unless
   * `honorClear` is false (the sequel / "started films" lookups, which are not the row). Nothing here deletes anything.
   */
  recentRows(profile: string, o: { limit?: number; sinceDays?: number; honorClear?: boolean } = {}): LedgerRow[] {
    const since = this.now() - (o.sinceDays ?? this.recentDays) * 86_400_000;
    const cut = o.honorClear === false ? 0 : this.ledger.recentClearedAt(profile);
    const seen = new Set<string>();
    const out: LedgerRow[] = [];
    for (const r of this.ledger.list(profile, { since, limit: 2000 })) {
      if (!(r.positionSec > 0 || r.played) || rowActivity(r) <= cut) continue;
      const tk = titleKeyOf(r.key);
      if (seen.has(tk)) continue;
      seen.add(tk);
      out.push(r);
      if (out.length >= (o.limit ?? 20)) break;
    }
    return out;
  }

  /** "Clear Recently played" for one profile: the row starts empty; the ledger (watched, resume, Up Next) is not touched */
  clearRecent(profile: string): void {
    this.ledger.clearRecent(profile, this.now());
  }

  /** TMDB ids of every film this profile has started or finished, any time in `sinceDays` (not subject to the row's expiry or clear) */
  startedMovies(profile: string, sinceDays = 400): Set<number> {
    return new Set(this.ledger.list(profile, { since: this.now() - sinceDays * 86_400_000, limit: 5000 }).filter((r) => r.kind === 'movie' && r.tmdb && (r.positionSec > 0 || r.played)).map((r) => r.tmdb!));
  }

  /**
   * Where the profile is in each series, from the most recently played episode of each (shared/ledger.ts showPlace), newest play first.
   * `resume`: that episode is part-way; `again`: just started; `next`: finished, the episode after it is the candidate.
   */
  showPlaces(profile: string, sinceDays = 120, now = this.now()): ShowPlace[] {
    const rows = this.ledger.list(profile, { since: now - sinceDays * 86_400_000, limit: 5000 }).filter((r) => r.kind === 'episode');
    const bySeries = new Map<string, LedgerRow[]>();
    for (const r of rows) bySeries.set(titleKeyOf(r.key), [...(bySeries.get(titleKeyOf(r.key)) ?? []), r]);
    const out: ShowPlace[] = [];
    for (const rs of bySeries.values()) {
      const p = showPlace(rs);
      if (p) out.push(p);
    }
    return out.sort((a, b) => b.at - a.at);
  }

  /** identity keys (shared/upnext.ts titleKeys: TMDB id, plain name) of every series this profile has an episode row for: the ledger decides these, Jellyfin's Next Up only fills the rest */
  knownShows(profile: string, sinceDays = 120): string[] {
    const out = new Set<string>();
    for (const r of this.ledger.list(profile, { since: this.now() - sinceDays * 86_400_000, limit: 5000 })) {
      if (r.kind !== 'episode') continue;
      const pk = parseKey(r.key);
      if (r.tmdb || (pk?.db === 'tmdb' && pk.id)) out.add(`tmdb:show:${r.tmdb ?? pk!.id}`);
      const name = (r.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (name) out.add(`name:show:${name}`);
    }
    return [...out];
  }

  /** series whose most recent play was finished (or just started): the episode after it (or the same one, `again`); in-progress shows are not here */
  nextUpRows(profile: string, sinceDays = 120, now = this.now()): { last: LedgerRow; season: number; episode: number; at: number }[] {
    const out: { last: LedgerRow; season: number; episode: number; at: number }[] = [];
    for (const p of this.showPlaces(profile, sinceDays, now)) {
      if (p.kind === 'next') out.push({ last: p.row, season: p.season, episode: p.episode, at: p.at });
      else if (p.kind === 'again') out.push({ last: p.row, season: p.row.season!, episode: p.row.episode!, at: p.at });
    }
    return out;
  }

  /** the Jellyfin user data equivalent for tests / diagnostics */
  static ticks = ticks;
}
