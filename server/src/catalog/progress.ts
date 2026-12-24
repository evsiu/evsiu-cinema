// Progress ledger ↔ Jellyfin. Jellyfin keeps per-user state keyed by its own item id, which changes when Maintainerr
// evicts a title and it is re-requested later. The ledger (state.ts, keyed by TMDB/TVDB ids) is the durable copy:
//   • every progress/stop report is recorded (latest timestamp wins, "played" is sticky — shared/ledger.ts);
//   • on login, the user's resumable/played items are imported from Jellyfin (other clients: Swiftfin, Infuse…);
//   • when an item (re)appears under a new id, the ledger's state is written back into Jellyfin's UserData
//     (POST /UserItems/{itemId}/UserData), so every client resumes at the right place;
//   • Continue Watching / Up Next include titles that are NOT on the NAS any more ("On demand").
import type { BaseItemDto } from '../upstream/jellyfin';
import { resumeStart } from '../../../shared/resume';
import { holdResumePoint, mapResumePosition, reachedResumePoint, serverStamp } from '../../../shared/resume-guard';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/index.js';
import { acceptReport, partWayByReport, staleSecondScreen, suspectJellyfinPlayed, episodeKey, episodeKeys, keepEntries, movieKey, needsWriteBack, parseKey, resumable, rowActivity, showPlace, titleKeyOf, userDataFor, type KeepEntry, type LedgerEvent, type LedgerRow, type ShowPlace } from '../../../shared/ledger';
import type { JellyfinAdapter } from '../upstream/jellyfin';
import type { ProgressLedger } from '../state';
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
  /** this play's last accepted report (position + ledger time): a paused second screen can't undo another device's progress (shared/ledger staleSecondScreen) */
  mine?: { pos: number; at: number };
  /** where this play began (the rewound resume start) and the saved point it resumed from: reports between the two keep the saved point */
  startSec?: number;
  from?: number;
  /** when the page that owns this play last reported anything (server clock): while it does, the TV app's backup reports are not needed */
  heardAt?: number;
  /** the playhead has reached `from`: after that every position is the person's own */
  passed?: boolean;
}

/** what a report did: the ledger row after it, whether it moved the ledger, and the position to hand to Jellyfin */
export interface ReportOutcome {
  row: LedgerRow | null;
  accepted: boolean;
  /** what Jellyfin should be told: the position that was recorded, or the ledger's own when the report was refused */
  position: number;
}

const secs = (t?: number | null) => (t ? t / 10_000_000 : 0);
/** how long a Play waits for Jellyfin to take the ledger's position (the play itself does not need it) */
const WRITE_BACK_WAIT_MS = 1500;
/** a page reports every 10 s: quiet for longer than this, the TV app's own backup reports count */
const BACKUP_QUIET_MS = 25_000;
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
  /** Jellyfin Played marks that were not adopted (suspectJellyfinPlayed): shown in diagnostics, newest last */
  readonly suspectPlayed: { profile: string; key: string; itemId: string; at: number }[] = [];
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
    // the file behind this title was replaced by one of another length (healer / better release): the saved seconds belong to the old
    // cut, so the position is mapped by fraction (the same seconds when the lengths agree within tolerance)
    if (row && row.positionSec > 0 && row.durationSec && meta.durationSec) {
      const mapped = mapResumePosition(row.positionSec, row.durationSec, meta.durationSec);
      if (Math.abs(mapped - row.positionSec) >= 1) row = this.ledger.record(profile, { ...this.ev(meta, row.updatedAt + 1, 'report'), positionSec: mapped, itemId: item.Id ?? undefined });
    }
    const ud = item.UserData;
    const jf = { positionSec: secs(ud?.PlaybackPositionTicks), played: !!ud?.Played };
    const jfAt = Date.parse(ud?.LastPlayedDate ?? '') || 0;
    if (!row) {
      if (jf.positionSec > 0 || jf.played) row = this.ledger.record(profile, { ...this.ev(meta, jfAt || this.now(), 'jellyfin'), positionSec: jf.positionSec, played: jf.played || undefined, itemId: item.Id ?? undefined });
      return row && resumable(row) ? resumeStart(row.positionSec) : undefined;
    }
    const differs = needsWriteBack(row, jf);
    // Jellyfin's copy is newer but holds no place where ours does (a play it closed without a position, a probe, a few seconds in another
    // app): the saved place stays, and goes back to Jellyfin. Only a real position, or a finish in another Jellyfin app, replaces it
    const keepOurs = differs && jfAt > row.updatedAt && row.positionSec > 0 && !(jf.positionSec > 0) && (!jf.played || await this.falsePlayed(row, jfAt, item.Id!));
    if (differs && (row.updatedAt >= jfAt || row.itemId !== item.Id || keepOurs)) {
      // best effort and bounded: a slow or failing Jellyfin must not cost the resume point the ledger already knows
      const wrote = this.writeBack(profile, userToken, row, item.Id!).catch(() => undefined);
      await Promise.race([wrote, new Promise<void>((r) => { setTimeout(r, WRITE_BACK_WAIT_MS).unref?.(); })]);
    } else if (differs && jfAt > row.updatedAt) {
      row = this.ledger.record(profile, { ...this.ev(meta, jfAt, 'jellyfin'), positionSec: jf.positionSec, played: jf.played || undefined, itemId: item.Id ?? undefined });
    } else if (row.itemId !== item.Id && item.Id) this.ledger.markSynced(profile, row.key, item.Id, this.now());
    return resumable(row) ? resumeStart(row.positionSec) : row.played && row.positionSec === 0 ? 0 : undefined;
  }

  /** is Jellyfin's newer Played mark on a part-way title only its own bookkeeping (importFromJellyfin's rule), not a finish somewhere else? */
  private async falsePlayed(row: LedgerRow, jfAt: number, itemId: string): Promise<boolean> {
    if (suspectJellyfinPlayed(row, jfAt)) return true;
    if (!partWayByReport(row) || !this.jf.playbackStops) return false;
    const stops = await Promise.race([this.jf.playbackStops(row.updatedAt).catch(() => undefined), new Promise<undefined>((r) => { setTimeout(() => r(undefined), WRITE_BACK_WAIT_MS).unref?.(); })]);
    const c = stops?.get(itemId.replace(/-/g, '').toLowerCase());
    return !!c && c.app > 0 && c.other === 0;
  }

  /**
   * Where this profile is in one series (any of its title keys), however long ago and even when it was taken off Continue Watching:
   * the episode a Play on the show itself starts (title page, evsiu Home, voice). The same rule as the Continue Watching row.
   */
  placeIn(profile: string, titleKeys: string[]): ShowPlace | null {
    const rows = titleKeys.flatMap((k) => this.ledger.byTitle(k)).filter((r) => r.profile === profile).map((r) => ({ ...r, hidden: false }));
    return showPlace(rows);
  }

  /** the page that owns this play reported (any event, taken or refused) */
  heard(playSessionId: string): void {
    const a = this.active.get(playSessionId);
    if (a) a.heardAt = this.now();
  }

  /** has the page gone quiet? The TV app's backup report is used only then; a stop always is (a handled stop is caught before this) */
  backupNeeded(playSessionId: string, event: string): boolean {
    const a = this.active.get(playSessionId);
    return !a || event === 'stop' || !a.heardAt || this.now() - a.heardAt > BACKUP_QUIET_MS;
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

  /**
   * `o.startSec`: where this play begins. `o.resumed`: it began from the ledger's saved point (not Start over, not a quality / audio switch
   * at an explicit position), so reports before the playhead is back at that point keep it (shared/resume-guard.ts holdResumePoint).
   */
  begin(playSessionId: string, profile: string, itemId: string, meta: PlayMeta, o: { startSec?: number; resumed?: boolean } = {}): void {
    const from = o.resumed && o.startSec ? this.ledger.get(profile, meta.key)?.positionSec || undefined : undefined;
    this.active.set(playSessionId, { ...meta, profile, itemId, ...(from ? { startSec: o.startSec, from } : {}) });
    if (this.active.size > 2000) this.active.delete(this.active.keys().next().value as string);
  }

  /**
   * Plays that are open right now (started, no stop yet) and that `alive` says still moved bytes or reported recently: the janitor never
   * removes these, whatever the ledger says (a device download pulls the stream without reporting a position; a play that just began has
   * no position yet).
   */
  openPlays(alive: (playSessionId: string) => boolean): KeepEntry[] {
    const out: KeepEntry[] = [];
    for (const [id, a] of this.active) {
      if (!alive(id)) continue;
      out.push({ profile: a.profile, key: a.key, titleKey: titleKeyOf(a.key), kind: a.kind, tmdb: a.tmdb, tvdb: a.tvdb, season: a.season, episode: a.episode, reason: 'playing' });
    }
    return out;
  }

  /** the time a report happened: the device's own clock when it sent one (a queued report keeps its time), never in the future, never older than a week */
  private stamp(at?: number, sentAt?: number): number {
    return serverStamp(this.now(), at, sentAt);
  }

  /** progress / pause / stop reports from our player */
  report(profile: string, playSessionId: string, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop', o: { at?: number; sentAt?: number; creditsAtSec?: number } = {}): LedgerRow | null {
    const r = this.reportChecked(profile, playSessionId, positionSec, event, o);
    return r.row;
  }

  /** the play session is live and belongs to another profile: its reports must never be filed under this one */
  ownedByOther(playSessionId: string, profile: string): boolean {
    const a = this.active.get(playSessionId);
    return !!a && a.profile !== profile;
  }

  /** like report(), and says whether the ledger took it (a refused report must not reach Jellyfin either: its copy would get a newer date and win the next resume) */
  reportChecked(profile: string, playSessionId: string, positionSec: number, event: 'start' | 'progress' | 'pause' | 'stop', o: { at?: number; sentAt?: number; creditsAtSec?: number } = {}): ReportOutcome {
    const a = this.active.get(playSessionId);
    if (!a || a.profile !== profile) return { row: null, accepted: false, position: positionSec };
    if (event === 'stop') this.active.delete(playSessionId);
    if (event === 'start' && positionSec <= 0) return { row: null, accepted: false, position: positionSec };
    const at = this.stamp(o.at, o.sentAt);
    const prev = this.ledger.get(profile, a.key);
    if (a.from && reachedResumePoint(positionSec, a.from)) a.passed = true;
    const pos = holdResumePoint(positionSec, { startSec: a.startSec ?? 0, from: a.from, passed: a.passed });
    // a 0 from a player that has not got going yet, or a report older than what is stored, never moves the resume point
    // another device on this profile moved the point (or finished the title) while this one sat still: this report is not news
    if (!acceptReport(prev, pos, at, !!a.reported, event) || staleSecondScreen(prev, pos, a.mine)) return { row: prev ?? null, accepted: false, position: prev && !prev.played ? prev.positionSec : pos };
    if (pos >= 1) a.reported = true;
    const row = this.ledger.record(profile, { ...this.ev(a, at, 'report'), positionSec: pos, itemId: a.itemId, creditsAtSec: o.creditsAtSec });
    a.mine = { pos, at: rowActivity(row) };
    // Jellyfin gets the same report from us, so its copy matches
    this.ledger.markSynced(profile, row.key, a.itemId, this.now());
    return { row, accepted: true, position: pos };
  }

  /** a report delivered late (held on the device while offline, or sent after the app was killed): no play session any more, so the item gives the meta */
  reportLate(profile: string, meta: PlayMeta, itemId: string, positionSec: number, at: number | undefined, o: { creditsAtSec?: number; durationSec?: number; sentAt?: number; event?: string } = {}): LedgerRow | null {
    return this.reportLateChecked(profile, meta, itemId, positionSec, at, o).row;
  }

  reportLateChecked(profile: string, meta: PlayMeta, itemId: string, positionSec: number, at: number | undefined, o: { creditsAtSec?: number; durationSec?: number; sentAt?: number; event?: string } = {}): ReportOutcome {
    const t = this.stamp(at, o.sentAt);
    const prev = this.ledger.get(profile, meta.key);
    if (!acceptReport(prev, positionSec, t, positionSec >= 1, o.event)) return { row: prev ?? null, accepted: false, position: prev && !prev.played ? prev.positionSec : positionSec };
    const row = this.ledger.record(profile, { ...this.ev({ ...meta, durationSec: o.durationSec ?? meta.durationSec }, t, 'report'), positionSec, itemId, creditsAtSec: o.creditsAtSec });
    return { row, accepted: true, position: positionSec };
  }

  /** where the ledger holds a title, for the diagnostics line (Settings > About) */
  positionOf(profile: string, keys: string[]): { positionSec: number; durationSec?: number; played: boolean; updatedAt: number; source: string } | undefined {
    const r = this.ledger.find(profile, keys);
    return r ? { positionSec: r.positionSec, durationSec: r.durationSec, played: r.played, updatedAt: r.updatedAt, source: r.source } : undefined;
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
    const suspects: { profile: string; key: string; itemId: string; at: number }[] = [];
    // a Played mark that came long after this app's last part-way report: genuine only if some OTHER Jellyfin client stopped it. Stops
    // through this app always carry a position (Jellyfin then never calls it complete before the end), so a mark whose every stop is this
    // app's own client is a play opened without the app's reports (a probe, a crashed player) that Jellyfin closed with no position
    const lateMarks = played.filter((it) => {
      const meta = this.metaFor(it, it.SeriesId ? series.get(it.SeriesId) : undefined);
      const row = meta && this.ledger.get(profile, meta.key);
      const at = Date.parse(it.UserData?.LastPlayedDate ?? '');
      return !!row && !!at && it.UserData?.Played && !suspectJellyfinPlayed(row, at) && partWayByReport(row) && at > row.updatedAt;
    });
    const oldest = Math.min(...lateMarks.map((it) => this.ledger.get(profile, this.metaFor(it, it.SeriesId ? series.get(it.SeriesId) : undefined)!.key)!.updatedAt));
    const stops = lateMarks.length && this.jf.playbackStops ? await this.jf.playbackStops(oldest).catch(() => undefined) : undefined;
    const appOnly = (itemId: string) => {
      const c = stops?.get(itemId.replace(/-/g, '').toLowerCase());
      return !!c && c.app > 0 && c.other === 0;
    };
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
      // a Played mark Jellyfin set while this app had the title part-way is a stop artefact, not a finish (shared/ledger suspectJellyfinPlayed)
      if (ud?.Played && (suspectJellyfinPlayed(this.ledger.get(profile, meta.key), at) || (lateMarks.includes(it) && appOnly(it.Id)))) {
        suspects.push({ profile, key: meta.key, itemId: it.Id, at });
        this.suspectPlayed.push({ profile, key: meta.key, itemId: it.Id, at });
        if (this.suspectPlayed.length > 200) this.suspectPlayed.shift();
      } else if (ud?.Played) evs.push({ ...this.ev(meta, at, 'jellyfin'), played: true, itemId: it.Id });
      seen.set(meta.key, it.Id);
    }
    const n = this.ledger.recordMany(profile, evs);
    const healed = new Set<string>();
    for (const sp of suspects) {
      if (healed.has(sp.key)) continue;
      const row = this.ledger.get(profile, sp.key);
      // Jellyfin keeps the false mark until told: the ledger's part-way position goes back, so other Jellyfin apps resume there too
      if (row && !row.played) await this.writeBack(profile, userToken, row, sp.itemId).then(() => healed.add(sp.key)).catch(() => undefined);
    }
    for (const [key, itemId] of seen) if (!healed.has(key)) this.ledger.markSynced(profile, key, itemId, this.now());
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
}
