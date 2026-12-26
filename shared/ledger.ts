// The progress ledger: one row per profile per *stable* title/episode key, so resume points and watched state
// survive Maintainerr evicting a title and Jellyfin re-importing it under a new item id.
//
// Keys never use Jellyfin item ids:
//   movie:tmdb:<tmdbId>
//   ep:tmdb:<seriesTmdbId>:s<season>e<episode>     (ep:tvdb:<seriesTvdbId>:… when the series has no TMDB id)
//
// Conflict rules (pure, property-tested in tests/unit/ledger.test.ts):
//   1. Position/duration: the event with the latest timestamp wins; an equal timestamp keeps what is stored
//      (idempotent re-delivery, and Jellyfin's import never overrides a report made at the same instant).
//   2. "Played" is sticky: once any source says played, later position updates (a rewatch) don't clear it.
//      Only an explicit "mark unplayed" from a person, newer than the played mark, clears it.
//   3. Finishing (≥ 90 %, the resume rules in shared/resume.ts) marks played and resets the position to 0.

export type LedgerKind = 'movie' | 'episode';
import { RESUME_MIN_SEC } from './resume';

export type LedgerSource = 'report' | 'jellyfin' | 'import' | 'manual';

export interface LedgerRow {
  profile: string;
  key: string;
  kind: LedgerKind;
  tmdb?: number;
  tvdb?: number;
  season?: number;
  episode?: number;
  title?: string;
  episodeTitle?: string;
  positionSec: number;
  durationSec?: number;
  played: boolean;
  /** ms epoch of the event that set played */
  playedAt?: number;
  /** ms epoch of the event that last changed the position */
  updatedAt: number;
  /** last Jellyfin item id seen for this key (changes after eviction + re-import) */
  itemId?: string;
  /** when the state was last written back into / confirmed in Jellyfin */
  syncedAt?: number;
  source: LedgerSource;
  /** removed from Continue Watching by the person (cleared by the next real progress) */
  hidden: boolean;
  /** where the credits start (the player's Outro marker), last reported: the server can tell "finished" without the player */
  creditsAtSec?: number;
}

export interface LedgerEvent {
  key: string;
  kind: LedgerKind;
  tmdb?: number;
  tvdb?: number;
  season?: number;
  episode?: number;
  title?: string;
  episodeTitle?: string;
  positionSec?: number;
  durationSec?: number;
  /** true = finished; false with `explicit` = the person marked it unplayed */
  played?: boolean;
  explicit?: boolean;
  /** event time, ms epoch */
  at: number;
  itemId?: string;
  source: LedgerSource;
  hide?: boolean;
  /** where the credits start (the player's Outro / credits marker): reaching it counts as finished */
  creditsAtSec?: number;
}

export const movieKey = (tmdb: number): string => `movie:tmdb:${tmdb}`;
/** another version of a film has its own place (shared/cuts.ts); it is not the film's row, so nothing that reads films by TMDB id mixes the two */
export const cutKey = (tmdb: number, cut: string): string => `${movieKey(tmdb)}~${cut}`;
export function parseCutKey(key: string): { tmdb: number; cut: string } | null {
  const m = key.match(/^movie:tmdb:(\d+)~([a-z]+)$/);
  return m ? { tmdb: Number(m[1]), cut: m[2]! } : null;
}
export function episodeKey(series: { tmdb?: number; tvdb?: number }, season: number, episode: number): string | null {
  if (series.tmdb) return `ep:tmdb:${series.tmdb}:s${season}e${episode}`;
  if (series.tvdb) return `ep:tvdb:${series.tvdb}:s${season}e${episode}`;
  return null;
}
/** every key an episode may be stored under (TMDB first, TVDB as an alias) */
export function episodeKeys(series: { tmdb?: number; tvdb?: number }, season: number, episode: number): string[] {
  const out: string[] = [];
  if (series.tmdb) out.push(`ep:tmdb:${series.tmdb}:s${season}e${episode}`);
  if (series.tvdb) out.push(`ep:tvdb:${series.tvdb}:s${season}e${episode}`);
  return out;
}

export interface ParsedKey {
  kind: LedgerKind;
  db: 'tmdb' | 'tvdb';
  id: number;
  season?: number;
  episode?: number;
}
export function parseKey(key: string): ParsedKey | null {
  let m = key.match(/^movie:tmdb:(\d+)$/);
  if (m) return { kind: 'movie', db: 'tmdb', id: Number(m[1]) };
  m = key.match(/^ep:(tmdb|tvdb):(\d+):s(\d+)e(\d+)$/);
  if (m) return { kind: 'episode', db: m[1] as 'tmdb' | 'tvdb', id: Number(m[2]), season: Number(m[3]), episode: Number(m[4]) };
  return null;
}
/** the series part of an episode key ("ep:tmdb:123"), or the movie key itself */
export const titleKeyOf = (key: string): string => key.replace(/:s\d+e\d+$/, '');

/**
 * Same thresholds as shared/resume.ts: > 90 % = finished; started = 5 % in OR a full minute in (RESUME_MIN_SEC), whichever comes first.
 * Jellyfin's 5 % alone meant a 3-hour film needed 9 minutes before it reached Continue Watching (8 Dec 2026: a film stopped at 1:18 was missing).
 */
const LEDGER_RESUME = { minPct: 0.05, maxPct: 0.9, minDurationSec: 300, minSec: RESUME_MIN_SEC };
/** the finish threshold is configurable (server env RESUME_FINISH_PCT, 0.5 .. 1): where "in progress" ends and "finished" begins when no credits marker is known */
export function configureResume(o: Partial<typeof LEDGER_RESUME>): void {
  if (o.maxPct !== undefined && o.maxPct >= 0.5 && o.maxPct <= 1) LEDGER_RESUME.maxPct = o.maxPct;
  if (o.minPct !== undefined && o.minPct >= 0 && o.minPct < 0.5) LEDGER_RESUME.minPct = o.minPct;
  if (o.minDurationSec !== undefined && o.minDurationSec >= 0) LEDGER_RESUME.minDurationSec = o.minDurationSec;
}

function finished(positionSec: number, durationSec: number | undefined, rules = LEDGER_RESUME, creditsAtSec?: number): boolean {
  // the credits marker, when the player knows it, is the truth: at or after it the episode / film is over. Only a marker the players
  // trust counts (shared/up-next-rules.ts creditsStart: in the last 40 %, not the last 3 s): a mis-detected Outro at 55 % used to mark
  // the episode watched (and hand it to the janitor's 2 h "finished" clock) while the player itself ignored that marker
  if (creditsAtSec && durationSec && creditsAtSec >= durationSec * 0.6 && creditsAtSec < durationSec - 3 && positionSec >= creditsAtSec) return true;
  return !!durationSec && durationSec >= rules.minDurationSec && positionSec / durationSec > rules.maxPct;
}

/**
 * A Jellyfin "Played" mark the ledger should NOT adopt: this app reported the title part-way (not finished, by its own rules) within
 * `windowMs` of Jellyfin's LastPlayedDate. That is Jellyfin closing a play it no longer knew the position of (a stop with no position,
 * an item whose runtime was unknown after a re-import) and calling it complete, not the person finishing it: 8 Dec 2026 a stop around a
 * server restart marked Spider-Man watched at 14 min of 145, and the janitor removed it 2 h later as "finished". A real finish in
 * this app marks the row played on its own; a finish in another Jellyfin app comes long after the last report here. Pure.
 */
export function suspectJellyfinPlayed(row: LedgerRow | undefined, jfPlayedAt: number, windowMs = 30 * 60_000, rules = LEDGER_RESUME): boolean {
  if (!row || row.played || row.source !== 'report' || !(row.positionSec > 0) || !jfPlayedAt) return false;
  if (finished(row.positionSec, row.durationSec, rules, row.creditsAtSec)) return false;
  return Math.abs(jfPlayedAt - row.updatedAt) <= windowMs;
}

/** the ledger last heard of this title from this app's own player, part-way (not finished by the app's rules) */
export function partWayByReport(row: LedgerRow | undefined, rules = LEDGER_RESUME): boolean {
  return !!row && !row.played && row.source === 'report' && row.positionSec > 0 && !finished(row.positionSec, row.durationSec, rules, row.creditsAtSec);
}

/** Apply one event to the stored row (or create it). Pure. */
export function mergeProgress(prev: LedgerRow | undefined, profile: string, ev: LedgerEvent, rules = LEDGER_RESUME): LedgerRow {
  const base: LedgerRow = prev ?? { profile, key: ev.key, kind: ev.kind, positionSec: 0, played: false, updatedAt: 0, source: ev.source, hidden: false };
  // durationSec belongs to the stored position (it is the length of the file the position was measured in): an older event, or an import
  // that only knows the CURRENT file, must not replace it, or a replaced file could no longer be told from the one the position is for
  const durationFresh = !base.durationSec || (ev.positionSec !== undefined ? ev.at > base.updatedAt : ev.at >= base.updatedAt);
  const row: LedgerRow = {
    ...base,
    tmdb: base.tmdb ?? ev.tmdb,
    tvdb: base.tvdb ?? ev.tvdb,
    season: base.season ?? ev.season,
    episode: base.episode ?? ev.episode,
    title: ev.title ?? base.title,
    episodeTitle: ev.episodeTitle ?? base.episodeTitle,
    durationSec: ev.durationSec && ev.durationSec > 0 && durationFresh ? ev.durationSec : base.durationSec,
    itemId: ev.itemId ?? base.itemId,
    creditsAtSec: ev.creditsAtSec && ev.creditsAtSec > 0 ? ev.creditsAtSec : base.creditsAtSec,
  };
  // 1. latest timestamp wins for the position
  const newer = ev.at > base.updatedAt;
  if (ev.positionSec !== undefined && newer) {
    row.positionSec = Math.max(0, ev.positionSec);
    row.updatedAt = ev.at;
    row.source = ev.source;
    // real progress brings a title back to Continue Watching
    if (ev.positionSec > 0) row.hidden = false;
  }
  // 3. finishing marks played and resets the position
  const done = ev.played === true || (ev.positionSec !== undefined && newer && finished(ev.positionSec, row.durationSec, rules, ev.creditsAtSec ?? row.creditsAtSec));
  if (done) {
    if (!row.played || (row.playedAt ?? 0) < ev.at) row.playedAt = ev.at;
    row.played = true;
    if (newer || ev.at >= base.updatedAt) {
      row.positionSec = 0;
      row.updatedAt = Math.max(row.updatedAt, ev.at);
    }
  } else if (ev.played === false && ev.explicit && ev.at >= (row.playedAt ?? 0)) {
    // 2. sticky played: only an explicit, newer "unplayed" clears it
    row.played = false;
    row.playedAt = undefined;
    if (newer) row.updatedAt = ev.at;
  }
  if (ev.hide !== undefined && ev.at >= base.updatedAt) row.hidden = ev.hide;
  return row;
}

/** Fraction watched, for cards (0 when finished or unknown duration). */
export function rowProgress(r: Pick<LedgerRow, 'positionSec' | 'durationSec'>): number {
  return r.durationSec ? Math.min(1, r.positionSec / r.durationSec) : 0;
}

/** In the resume window (5 % or a minute in, up to 90 %) and not hidden. */
export function resumable(r: LedgerRow, rules = LEDGER_RESUME): boolean {
  if (r.hidden || !r.durationSec || r.positionSec <= 0) return false;
  const p = r.positionSec / r.durationSec;
  if (p > rules.maxPct) return false;
  return p >= rules.minPct || (r.durationSec >= rules.minDurationSec && r.positionSec >= rules.minSec);
}

/**
 * Whether a title was really started or watched, by the same rule Continue Watching uses (5 % or a minute in, or finished): a few seconds
 * (a look at the opening, a test play) is not a taste signal. Picked for you reads only these.
 */
export function watchedEnough(r: Pick<LedgerRow, 'played' | 'positionSec' | 'durationSec'>, rules = LEDGER_RESUME): boolean {
  if (r.played) return true;
  const p = r.durationSec ? r.positionSec / r.durationSec : 0;
  return p >= rules.minPct || ((r.durationSec ?? 0) >= rules.minDurationSec && r.positionSec >= rules.minSec);
}

/** when this row was last played (a position change or a finish), ms epoch */
export const rowActivity = (r: Pick<LedgerRow, 'updatedAt' | 'playedAt'>): number => Math.max(r.updatedAt, r.playedAt ?? 0);

/**
 * Where a profile is in ONE series, decided from the MOST RECENTLY played episode only (never the highest number played or downloaded):
 *   - that episode is part-way (5 %..90 %): `resume` it;
 *   - it was only just started (< 5 % and under a minute, nothing to resume): `again`, the same episode from the start, when another
 *     episode of the series was watched (a few seconds of a show never watched otherwise is nothing, like a film); a finished episode
 *     opened again for a moment stays finished;
 *   - it is finished: `next`, the episode after it (the caller applies season rollover / finale / unaired, shared/next-episode.ts).
 * A rewatch of an earlier episode is the most recent play, so it wins over a later episode watched yesterday. Ties (events with the same
 * timestamp, e.g. a watched import without dates) go to the higher season / episode. A series the person removed from Continue (hidden)
 * yields null, as does one with no played or started episode. Pure: `rows` are the episode rows of one series.
 */
export type ShowPlace =
  | { kind: 'resume'; row: LedgerRow; at: number }
  | { kind: 'again'; row: LedgerRow; at: number }
  | { kind: 'next'; row: LedgerRow; season: number; episode: number; at: number };
export function showPlace(rows: LedgerRow[], rules = LEDGER_RESUME): ShowPlace | null {
  let last: LedgerRow | undefined;
  for (const r of rows) {
    if (r.kind !== 'episode' || r.season === undefined || r.episode === undefined || !(r.played || r.positionSec > 0)) continue;
    if (!last) { last = r; continue; }
    const d = rowActivity(r) - rowActivity(last);
    if (d > 0 || (d === 0 && (r.season > last.season! || (r.season === last.season && r.episode > last.episode!)))) last = r;
  }
  if (!last || last.hidden) return null;
  const at = rowActivity(last);
  if (resumable(last, rules)) return { kind: 'resume', row: last, at };
  const pct = last.durationSec ? last.positionSec / last.durationSec : 0;
  // a finished episode opened again for a few seconds is still finished: the one after it is next (live, 12 Dec: Avatar: Seven Havens
  // offered "Next · S1 · E9" for the E9 just watched); a few seconds of a show nothing else of was watched is not "watching" it, the
  // same rule a film follows (5 % or a minute in): The Simpsons sat in Continue Watching after a 5 s look at S1E1
  if (!last.played && last.positionSec > 0 && pct <= rules.maxPct) {
    const following = rows.some((r) => r !== last && r.kind === 'episode' && (r.played || resumable(r, rules)));
    return following ? { kind: 'again', row: last, at } : null;
  }
  return { kind: 'next', row: last, season: last.season!, episode: last.episode! + 1, at };
}

export interface LedgerExport {
  format: 'evsiu-ledger';
  version: 1;
  profile: string;
  profileName?: string;
  exportedAt: string;
  rows: Omit<LedgerRow, 'profile'>[];
}

export function exportRows(profile: string, rows: LedgerRow[], profileName?: string, now = Date.now()): LedgerExport {
  return { format: 'evsiu-ledger', version: 1, profile, profileName, exportedAt: new Date(now).toISOString(), rows: rows.map(({ profile: _p, ...r }) => r) };
}

/** Validate an export file and turn its rows into events (merging uses the normal conflict rules). */
export function importEvents(data: unknown): LedgerEvent[] {
  const d = data as Partial<LedgerExport> | null;
  if (!d || d.format !== 'evsiu-ledger' || d.version !== 1 || !Array.isArray(d.rows)) throw new Error('Not an evsiu ledger export (format "evsiu-ledger", version 1)');
  const out: LedgerEvent[] = [];
  for (const r of d.rows) {
    if (!r || typeof r.key !== 'string' || !(parseKey(r.key) || parseCutKey(r.key)) || typeof r.updatedAt !== 'number') continue;
    out.push({
      key: r.key, kind: r.kind === 'episode' ? 'episode' : 'movie', tmdb: r.tmdb, tvdb: r.tvdb, season: r.season, episode: r.episode, title: r.title, episodeTitle: r.episodeTitle,
      positionSec: Number(r.positionSec) || 0, durationSec: r.durationSec, at: r.updatedAt, source: 'import', hide: !!r.hidden,
    });
    if (r.played) out.push({ key: r.key, kind: r.kind === 'episode' ? 'episode' : 'movie', played: true, at: r.playedAt ?? r.updatedAt, source: 'import' });
  }
  return out;
}

/** Jellyfin user data written back when an item (re)appears. */
export function userDataFor(r: LedgerRow): { PlaybackPositionTicks: number; Played: boolean; LastPlayedDate: string } {
  return { PlaybackPositionTicks: Math.round(r.positionSec * 10_000_000), Played: r.played, LastPlayedDate: new Date(Math.max(r.updatedAt, r.playedAt ?? 0)).toISOString() };
}

/** Does Jellyfin's copy need the ledger's state? (different position by > 5 s, or played differs) */
export function needsWriteBack(r: LedgerRow, jf: { positionSec?: number; played?: boolean } | undefined): boolean {
  if (!jf) return true;
  if (!!jf.played !== r.played) return true;
  return Math.abs((jf.positionSec ?? 0) - r.positionSec) > 5;
}

/** one title the retention janitor must not remove for this profile */
export interface KeepEntry { profile: string; key: string; titleKey: string; kind: LedgerKind; tmdb?: number; tvdb?: number; season?: number; episode?: number; reason: 'in-progress' | 'up-next' | 'playing' }

/**
 * What must stay available (or be re-fetchable) per profile: every episode / film in progress (in the resume window, not hidden)
 * and the episode queued after the last finished one of a series that has nothing in progress. Pure: the server supplies the rows and
 * the "next" rows (ProgressService.nextUpRows); library maintenance reads this and never removes these.
 */
export function keepEntries(rows: LedgerRow[], next: { last: LedgerRow; season: number; episode: number }[], rules = LEDGER_RESUME): KeepEntry[] {
  const out: KeepEntry[] = [];
  for (const r of rows) if (resumable(r, rules)) out.push({ profile: r.profile, key: r.key, titleKey: titleKeyOf(r.key), kind: r.kind, tmdb: r.tmdb, tvdb: r.tvdb, season: r.season, episode: r.episode, reason: 'in-progress' });
  for (const n of next) out.push({ profile: n.last.profile, key: `${titleKeyOf(n.last.key)}:s${n.season}e${n.episode}`, titleKey: titleKeyOf(n.last.key), kind: 'episode', tmdb: n.last.tmdb, tvdb: n.last.tvdb, season: n.season, episode: n.episode, reason: 'up-next' });
  return out;
}

/**
 * Does the ledger's keep list (keepEntries) hold this deletion target? A film by its TMDB id; a series by TMDB / TVDB id (any held episode of it holds the
 * whole series); a set of episodes of one season only when one of them is held. Pure; the janitor asks this as a second guard beside protect.keepSet.
 */
export function keepEntriesHold(entries: KeepEntry[], t: { kind: 'movie' | 'episode' | 'series'; tmdbId?: number; tvdbId?: number; season?: number; episodes?: number[] }): KeepEntry | undefined {
  return entries.find((e) => {
    if (t.kind === 'movie') return e.kind === 'movie' && !!t.tmdbId && e.tmdb === t.tmdbId;
    if (e.kind !== 'episode') return false;
    const same = (!!t.tmdbId && e.tmdb === t.tmdbId) || (!!t.tvdbId && e.tvdb === t.tvdbId);
    if (!same) return false;
    if (t.kind === 'series') return true;
    return (t.episodes ?? []).some((n) => e.season === t.season && e.episode === n);
  });
}

/** a report that arrives late (queued while offline, or after the app was killed) never moves the position backwards in time and never zeroes it */
export function acceptReport(prev: Pick<LedgerRow, 'updatedAt' | 'positionSec'> | undefined, positionSec: number, at: number, hasPlayedBefore: boolean, event?: string): boolean {
  // a 'stop' near 0 s within a minute of a later position is a shell that paused its timers and flushed a stale state (Fire TV): not the person going back to the start
  if (event === 'stop' && prev && positionSec < 5 && prev.positionSec > 60 && at - prev.updatedAt < 60_000) return false;
  if (positionSec < 1 && !hasPlayedBefore) return false; // a player that has not started yet reports 0: that is not "back to the start"
  if (prev && at <= prev.updatedAt) return false;         // an older (or duplicate) report: the stored one is newer
  return true;
}

/**
 * Several devices on one profile playing the same title at once (phone + TV): the rule is "the device that is actually watching
 * decides". Every report is still latest-timestamp-wins, with one exception: a device that has NOT played since its own last saved
 * report (sitting paused, its app in the background, a paused native player that keeps sending heartbeats) must not drag the resume
 * point back over a place another device has moved it to since. Its pause / stop / heartbeat repeats a position the person already left
 * on the other screen; the next real playback (or a seek) on it moves the point again as normal.
 *
 * `mine`: this play's last accepted report (position + ledger timestamp). True = refuse this report. Pure.
 */
export function staleSecondScreen(prev: Pick<LedgerRow, 'updatedAt' | 'positionSec' | 'played' | 'playedAt'> | undefined, positionSec: number, mine: { pos: number; at: number } | undefined, slackSec = 2): boolean {
  if (!prev || !mine) return false;
  const moved = Math.abs(positionSec - mine.pos) >= slackSec;          // this device played or sought since its last report
  if (moved) return false;
  const since = rowActivity(prev) > mine.at;                         // the row changed after this device last wrote it
  const elsewhere = Math.abs(prev.positionSec - mine.pos) >= slackSec || (prev.played && (prev.playedAt ?? 0) > mine.at); // ...to another place, or finished
  return since && elsewhere;
}
