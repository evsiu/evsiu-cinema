// Ephemeral library: what leaves the NAS, and when. Pure (no I/O): the inputs are every profile's progress-ledger rows
// (shared/ledger.ts — our own reports plus what Jellyfin's Played / position said, imported before each run) and
// what Radarr / Sonarr have on disk (files, sizes, import dates, queue). server/src/pipeline/janitor.ts acts on the plan.
//
// Owner's rule: nothing streamed stays on the NAS. Retention is purely time-based and SHORT, and does not depend on finishing;
// the ledger keeps every resume point and watched mark, so a re-request is back at the saved position in seconds (known-good
// release ledger + resolve-ahead make the re-fetch near-instant). Defaults (phase 2, item 8):
//   finished       no rule of its own (8 Dec 2026): a finished title leaves on the idle clock below
//                  (JANITOR_FINISHED_GRACE_H is ignored)
//   idle           12 h   (JANITOR_IDLE_H)            since the last activity of anyone who started it
//   unstarted      24 h   (JANITOR_UNSTARTED_H)       after the import, when nobody started it
//
//   Movie (one Radarr movie with a file)
//     a. (finished: no longer a rule; a finished film is idle-timed like any other started one)
//     b. unstarted: nobody started it within `unstartedDays` (24 h) of the import
//     c. idle: started, not finished by everyone, and every starter idle for > `idleDays` (12 h)
//   Episode file (one Sonarr episode file)
//     a. (finished: no longer a rule; every active viewer done with it -> it leaves on the series idle clock)
//     b. unstarted: nobody started that episode within 24 h of its import
//     c. idle: every profile that watched the series idle for > 12 h (skipping around or never finishing changes nothing)
//     never: the active viewer's CURRENT episode (the row they touched last, while in progress) and the single queued-next
//            episode (shared/protect.ts keepEpisodes, `nextEpisodes` 1)
//   Series: no file left (or every remaining file leaving now), nothing still wanted/downloading, nobody holding an
//     episode → removed from Sonarr altogether (no unmonitored record is kept, and it does not matter whether every aired
//     episode was played).
//   Wanted movie (a Radarr movie with NO file, 9 Dec 2026): a request that never arrived and still waits — monitored, released (digital or
//     physical date passed), not downloading, for more than `staleWantedDays` (3) since it was added or released, whichever is later —
//     leaves Radarr and Seerr ("never-arrived"), so Radarr can't grab it on its own weeks later; it shows On demand and Play fetches it.
//     Unreleased (still in cinemas) and unmonitored ones are left alone.
//   Always skipped: a title that is still downloading (in the arr's queue), a file without a known import date when
//   that date decides, and anything outside the allowed root folders (personal data, sports, …).
//
// Import dates matter twice: a profile that finished an earlier copy (before this file was imported: the title was
// cleaned, then requested again) doesn't count as "finished" for the new copy — it was asked for again for a reason;
// and a resume point older than the import counts as fresh from the import, so re-requesting an evicted title to
// continue it doesn't make it "idle" at once.
import { protectedTitles } from './protect';
import { parseKey, titleKeyOf, type LedgerRow } from './ledger';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type JanitorMode = 'on' | 'dry' | 'off';
export type JanitorReason = 'finished' | 'unstarted' | 'idle' | 'series-done' | 'never-arrived';
export type JanitorAction = 'delete-movie' | 'delete-episode' | 'delete-series';

export interface JanitorPolicyOptions {
  now: number;
  /** hours after the last profile finished (JANITOR_FINISHED_GRACE_H, 2) */
  finishedGraceH?: number;
  /** days after the import when nobody started it (JANITOR_UNSTARTED_H / 24 = 1) */
  unstartedDays?: number;
  /** days every starter has been idle (JANITOR_IDLE_H / 24 = 0.5) */
  idleDays?: number;
  /** episodes kept after an active viewer's place (1: the queued next one) */
  nextEpisodes?: number;
  /** watched share that counts as finished without a Played mark (0.9, like Jellyfin) */
  finishedPct?: number;
  /** absolute folders files may be deleted from (/media/movies, /media/tv); empty = nothing is allowed */
  roots: string[];
  /** Radarr movies with no file (requests that never arrived); unset = not looked at */
  wanted?: JanitorWantedMovie[];
  /** days a released, monitored, file-less movie may wait before it leaves (JANITOR_STALE_WANTED_DAYS, 3) */
  staleWantedDays?: number;
}

export interface JanitorWantedMovie {
  app: string;
  arrId: number;
  tmdbId: number;
  title: string;
  path: string;
  monitored: boolean;
  downloading: boolean;
  /** ms epoch the movie was added to Radarr */
  addedAt?: number;
  /** ms epoch of the earliest home release (digital or physical); undefined = not released / unknown */
  releasedAt?: number;
  arrRoots?: string[];
}

export interface JanitorMovieInput {
  /** which arr instance ("radarr", "radarr4k") */
  app: string;
  arrId: number;
  tmdbId: number;
  title: string;
  /** folder of the movie (Radarr movie.path) */
  path: string;
  /** the file (movie.movieFile.path), when known */
  filePath?: string;
  sizeBytes: number;
  /** ms epoch: movieFile.dateAdded, else movie.added */
  importedAt?: number;
  /** in the arr's download queue */
  downloading: boolean;
  /** extra root folders the arr itself reports (GET /api/v3/rootfolder) — the path must be inside one of these too */
  arrRoots?: string[];
}

export interface JanitorEpisodeFileInput {
  fileId: number;
  season: number;
  /** episode numbers in this file (a double episode has two) */
  episodes: number[];
  /** Sonarr episode ids of those episodes */
  episodeIds: number[];
  path: string;
  sizeBytes: number;
  importedAt?: number;
}

export interface JanitorSeriesInput {
  app: string;
  arrId: number;
  tmdbId?: number;
  tvdbId?: number;
  title: string;
  path: string;
  downloading: boolean;
  /** monitored episodes without a file (still being fetched, or future episodes asked for) */
  wanted: boolean;
  files: JanitorEpisodeFileInput[];
  /** episodes per season (Sonarr's episode list; season 0 left out) */
  episodeCounts?: Record<number, number>;
  /** ms epoch the series was added to Sonarr: a series added minutes ago (a single-episode Get monitors its episode a
   *  few seconds after adding it) is never removed for having no files */
  addedAt?: number;
  arrRoots?: string[];
}

export interface PlanItem {
  /** "movie:tmdb:1", "ep:tmdb:2:s1e3", "ep:tmdb:2" (series) */
  key: string;
  kind: 'movie' | 'episode' | 'series';
  action: JanitorAction;
  reason: JanitorReason;
  /** "Finished by everyone", "Nobody started it", … */
  why: string;
  /** when it is (was) due, ms epoch */
  at: number;
  app: string;
  arrId: number;
  fileId?: number;
  episodeIds?: number[];
  season?: number;
  episodes?: number[];
  tmdbId?: number;
  tvdbId?: number;
  title: string;
  sizeBytes: number;
}

export interface OnNasEntry {
  key: string;
  kind: 'movie' | 'series';
  title: string;
  tmdbId?: number;
  tvdbId?: number;
  sizeBytes: number;
  /** when it leaves the NAS if nothing changes (ms epoch); null = not while someone needs it / not decidable */
  leavesAt: number | null;
  why: string;
  reason: JanitorReason | 'watching' | 'next-up' | 'downloading' | 'unknown-import';
  /** series: the episode that leaves first ("S1 · E2") */
  first?: string;
}

export interface JanitorPlan {
  /** due now (at <= now): what a run would do */
  due: PlanItem[];
  /** everything that has a leave date, due or not */
  scheduled: PlanItem[];
  onNas: OnNasEntry[];
  /** outside the allowed roots — never touched */
  skipped: { title: string; path: string; app: string }[];
}

// ---------- helpers ----------
const lastOf = (r: LedgerRow) => Math.max(r.updatedAt, r.playedAt ?? 0);
const started = (r: LedgerRow) => r.played || r.positionSec > 0;
/** finished = Played and not part-way through a rewatch, or more than `pct` watched */
export function rowFinished(r: LedgerRow, pct = 0.9): boolean {
  const share = r.durationSec ? r.positionSec / r.durationSec : 0;
  if (share > pct) return true;
  return r.played && r.positionSec === 0;
}
/** part-way (a first watch, or a rewatch of something already Played) */
const inProgress = (r: LedgerRow, pct: number) => r.positionSec > 0 && !rowFinished(r, pct);

/** is `path` a plain absolute path inside one of `roots` (no `..`, no root itself)? */
export function insideRoots(path: string | undefined, roots: string[]): boolean {
  if (!path || !path.startsWith('/') || /(^|\/)\.\.?(\/|$)/.test(path) || /\/\//.test(path) || path.includes('\0')) return false;
  return roots.some((root) => {
    const r = root.replace(/\/+$/, '');
    return !!r && r.startsWith('/') && path.startsWith(`${r}/`) && path.length > r.length + 1;
  });
}

function rowsByProfile(rows: LedgerRow[]): Map<string, LedgerRow[]> {
  const m = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    const xs = m.get(r.profile);
    if (xs) xs.push(r);
    else m.set(r.profile, [r]);
  }
  return m;
}

const fmtEp = (s: number, e: number) => `S${s} · E${e}`;
/** 0.5 -> "12 h", 3 -> "3 days" */
const span = (days: number): string => (days < 2 ? `${Math.round(days * 24)} h` : `${Math.round(days)} days`);

// ---------- movies ----------
interface Verdict {
  at: number | null;
  reason: OnNasEntry['reason'];
  why: string;
}

function movieVerdict(rows: LedgerRow[], m: JanitorMovieInput, o: Required<Omit<JanitorPolicyOptions, 'roots' | 'wanted' | 'staleWantedDays'>>): Verdict {
  const imported = m.importedAt;
  const pct = o.finishedPct;
  // a profile that finished an earlier copy (before this import) asked for it again or didn't: either way it isn't
  // this copy's viewer; a resume point from before the import counts from the import
  const starters = rows.filter((r) => started(r) && !(imported !== undefined && rowFinished(r, pct) && lastOf(r) < imported));
  const eff = (r: LedgerRow) => Math.max(lastOf(r), imported ?? 0);
  if (!starters.length) {
    if (imported === undefined) return { at: null, reason: 'unknown-import', why: 'Import date unknown — kept' };
    return { at: imported + o.unstartedDays * DAY, reason: 'unstarted', why: 'Nobody started it' };
  }
  // finishing changes nothing (Edison, 8 Dec 2026: retention is time-based, never tied to finishing): a finished title leaves on the
  // same idle clock as one in progress, counted from the last play
  const at = Math.max(...starters.map(eff)) + o.idleDays * DAY;
  const watching = starters.filter((r) => !rowFinished(r, pct) && o.now - eff(r) <= o.idleDays * DAY).length;
  return at <= o.now ? { at, reason: 'idle', why: `Nobody watched it for ${span(o.idleDays)}` } : { at, reason: 'idle', why: watching ? `${watching > 1 ? `${watching} profiles are` : 'Someone is'} watching — leaves if nobody plays it for ${span(o.idleDays)}` : `Leaves if nobody plays it for ${span(o.idleDays)}` };
}

// ---------- series ----------
interface EpisodeVerdict extends Verdict {
  keep?: boolean;
}

function seriesKeys(s: JanitorSeriesInput): string[] {
  const out: string[] = [];
  if (s.tmdbId) out.push(`ep:tmdb:${s.tmdbId}`);
  if (s.tvdbId) out.push(`ep:tvdb:${s.tvdbId}`);
  return out;
}

const order = (s: number, e: number) => s * 100_000 + e;

function episodeVerdict(
  season: number,
  episode: number,
  imported: number | undefined,
  byProfile: Map<string, LedgerRow[]>,
  keep: Map<string, string[]>,
  o: Required<Omit<JanitorPolicyOptions, 'roots' | 'wanted' | 'staleWantedDays'>>,
): EpisodeVerdict {
  const pct = o.finishedPct;
  const kept = keep.get(`${season}:${episode}`);
  if (kept?.length) return { at: null, reason: 'next-up', why: `Next up for ${kept.length > 1 ? `${kept.length} profiles` : 'someone'}`, keep: true };
  const viewers: { profile: string; last: number; row?: LedgerRow; furthest: number }[] = [];
  for (const [profile, rs] of byProfile) {
    const eps = rs.filter((r) => r.season !== undefined && r.episode !== undefined && started(r));
    if (!eps.length) continue;
    const row = eps.find((r) => r.season === season && r.episode === episode);
    viewers.push({ profile, last: Math.max(...eps.map(lastOf)), row, furthest: Math.max(...eps.map((r) => order(r.season!, r.episode!))) });
  }
  const eff = (t: number) => Math.max(t, imported ?? 0);
  // an episode finished before this file was imported (re-fetched) doesn't count as finished for this copy
  const doneFor = (v: (typeof viewers)[number]) => {
    if (v.row && inProgress(v.row, pct)) return false;
    if (v.row && rowFinished(v.row, pct)) return !(imported !== undefined && lastOf(v.row) < imported);
    // already past it (they started later in the series, or skipped it)
    return v.furthest > order(season, episode);
  };
  const startedIt = viewers.filter((v) => v.row && !(imported !== undefined && rowFinished(v.row, pct) && lastOf(v.row) < imported));
  const active = viewers.filter((v) => o.now - eff(v.last) <= o.idleDays * DAY);
  if (!startedIt.length && !active.some(doneFor)) {
    if (imported === undefined) return { at: null, reason: 'unknown-import', why: 'Import date unknown — kept' };
    return { at: imported + o.unstartedDays * DAY, reason: 'unstarted', why: 'Nobody started it' };
  }
  if (!active.length) {
    const at = Math.max(...viewers.map((v) => eff(v.last))) + o.idleDays * DAY;
    return { at, reason: 'idle', why: `Nobody watched the series for ${span(o.idleDays)}` };
  }
  if (active.every(doneFor)) {
    // finishing changes nothing (retention is time-based): it leaves once the series has been idle for the window
    const at = Math.max(...active.map((v) => eff(v.last))) + o.idleDays * DAY;
    return { at, reason: 'idle', why: `Leaves if nobody plays the series for ${span(o.idleDays)}` };
  }
  // someone active hasn't got there yet: it stays until they finish it or go idle
  const waiting = active.filter((v) => !doneFor(v));
  const at = Math.max(...waiting.map((v) => eff(v.last))) + o.idleDays * DAY;
  return { at, reason: 'watching', why: `${waiting.length > 1 ? `${waiting.length} profiles haven’t` : 'Someone hasn’t'} watched it yet` };
}

/** The plan: what is due now, every scheduled removal, and every title on the NAS with when it leaves and why. */
export function janitorPlan(rows: LedgerRow[], movies: JanitorMovieInput[], series: JanitorSeriesInput[], opts: JanitorPolicyOptions): JanitorPlan {
  const o = { now: opts.now, finishedGraceH: opts.finishedGraceH ?? 2, unstartedDays: opts.unstartedDays ?? 1, idleDays: opts.idleDays ?? 0.5, nextEpisodes: opts.nextEpisodes ?? 1, finishedPct: opts.finishedPct ?? 0.9 };
  const scheduled: PlanItem[] = [];
  const onNas: OnNasEntry[] = [];
  const skipped: JanitorPlan['skipped'] = [];
  const byTitle = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    if (!parseKey(r.key)) continue;
    const k = titleKeyOf(r.key);
    const xs = byTitle.get(k);
    if (xs) xs.push(r);
    else byTitle.set(k, [r]);
  }
  const allowed = (path: string | undefined, arrRoots?: string[]) => insideRoots(path, opts.roots) && (!arrRoots || insideRoots(path, arrRoots));

  for (const m of movies) {
    if (!allowed(m.path, m.arrRoots) || (m.filePath && !(allowed(m.filePath, m.arrRoots) && m.filePath.startsWith(`${m.path.replace(/\/+$/, '')}/`)))) {
      skipped.push({ title: m.title, path: m.filePath ?? m.path, app: m.app });
      continue;
    }
    const key = `movie:tmdb:${m.tmdbId}`;
    if (m.downloading) {
      onNas.push({ key, kind: 'movie', title: m.title, tmdbId: m.tmdbId, sizeBytes: m.sizeBytes, leavesAt: null, why: 'Still downloading', reason: 'downloading' });
      continue;
    }
    // one row per profile for a movie key
    const v = movieVerdict(byTitle.get(key) ?? [], m, o);
    onNas.push({ key, kind: 'movie', title: m.title, tmdbId: m.tmdbId, sizeBytes: m.sizeBytes, leavesAt: v.at, why: v.why, reason: v.reason });
    if (v.at !== null && v.reason !== 'watching' && v.reason !== 'next-up' && v.reason !== 'downloading' && v.reason !== 'unknown-import')
      scheduled.push({ key, kind: 'movie', action: 'delete-movie', reason: v.reason, why: v.why, at: v.at, app: m.app, arrId: m.arrId, tmdbId: m.tmdbId, title: m.title, sizeBytes: m.sizeBytes });
  }

  // requests that never arrived (no file): they leave Radarr / Seerr once released and stale; nothing is on the NAS, so no onNas row
  const stale = (opts.staleWantedDays ?? 3) * DAY;
  for (const w of opts.wanted ?? []) {
    if (!w.monitored || w.downloading || w.addedAt === undefined || w.releasedAt === undefined || w.releasedAt > o.now || !allowed(w.path, w.arrRoots)) continue;
    const at = Math.max(w.addedAt, w.releasedAt) + stale;
    scheduled.push({ key: `movie:tmdb:${w.tmdbId}`, kind: 'movie', action: 'delete-movie', reason: 'never-arrived', why: 'Requested, never arrived', at, app: w.app, arrId: w.arrId, tmdbId: w.tmdbId, title: w.title, sizeBytes: 0 });
  }

  for (const s of series) {
    if (!allowed(s.path, s.arrRoots)) {
      skipped.push({ title: s.title, path: s.path, app: s.app });
      continue;
    }
    const keys = seriesKeys(s);
    const key = keys[0] ?? `series:${s.app}:${s.arrId}`;
    const total = s.files.reduce((n, f) => n + f.sizeBytes, 0);
    if (s.downloading) {
      if (s.files.length) onNas.push({ key, kind: 'series', title: s.title, tmdbId: s.tmdbId, tvdbId: s.tvdbId, sizeBytes: total, leavesAt: null, why: 'Still downloading', reason: 'downloading' });
      continue;
    }
    const srows = keys.flatMap((k) => byTitle.get(k) ?? []);
    const byProfile = rowsByProfile(srows);
    // the episode each active viewer is on + the next 2 (idle viewers don't hold anything)
    const keep = new Map<string, string[]>();
    let midSeries = false;
    const counts = s.episodeCounts;
    for (const k of keys) {
      const prot = protectedTitles(byTitle.get(k) ?? [], { now: o.now, abandonDays: o.idleDays, activeDays: 0, nextEpisodes: o.nextEpisodes, episodeCounts: counts ? { [k]: counts } : undefined });
      for (const p of prot) {
        const watching = p.viewers.filter((v) => v.state === 'watching');
        if (watching.length) midSeries = true;
        for (const e of p.keepEpisodes) keep.set(`${e.season}:${e.episode}`, [...new Set([...(keep.get(`${e.season}:${e.episode}`) ?? []), ...watching.map((v) => v.profile)])]);
      }
    }
    const items: PlanItem[] = [];
    let keptAny = false;
    let firstLeave: { at: number; label: string; why: string; reason: OnNasEntry['reason'] } | null = null;
    let holdWhy: { why: string; reason: OnNasEntry['reason'] } | null = null;
    for (const f of [...s.files].sort((a, b) => a.season - b.season || a.episodes[0] - b.episodes[0])) {
      if (!allowed(f.path, s.arrRoots) || !f.path.startsWith(`${s.path.replace(/\/+$/, '')}/`)) {
        skipped.push({ title: `${s.title} ${fmtEp(f.season, f.episodes[0] ?? 0)}`, path: f.path, app: s.app });
        keptAny = true;
        continue;
      }
      const vs = f.episodes.map((e) => episodeVerdict(f.season, e, f.importedAt, byProfile, keep, o));
      const hold = vs.find((v) => v.keep || v.at === null || v.reason === 'unknown-import');
      if (hold) {
        keptAny = true;
        holdWhy ??= { why: hold.why, reason: hold.reason };
        continue;
      }
      const at = Math.max(...vs.map((v) => v.at!));
      const v = vs.find((x) => x.at === at)!;
      if (v.reason === 'watching') {
        keptAny = true;
        holdWhy ??= { why: v.why, reason: v.reason };
        if (!firstLeave || at < firstLeave.at) firstLeave = { at, label: fmtEp(f.season, f.episodes[0]), why: v.why, reason: v.reason };
        continue;
      }
      const reason = v.reason as JanitorReason;
      items.push({ key: `${key}:s${f.season}e${f.episodes[0]}`, kind: 'episode', action: 'delete-episode', reason, why: v.why, at, app: s.app, arrId: s.arrId, fileId: f.fileId, episodeIds: f.episodeIds, season: f.season, episodes: f.episodes, tmdbId: s.tmdbId, tvdbId: s.tvdbId, title: `${s.title} ${fmtEp(f.season, f.episodes[0])}`, sizeBytes: f.sizeBytes });
      if (!firstLeave || at < firstLeave.at) firstLeave = { at, label: fmtEp(f.season, f.episodes[0]), why: v.why, reason };
    }
    // the whole series goes when nothing is kept, nothing is wanted and nobody is mid-series; it goes when its last
    // file goes (or now, when it has none left)
    const settled = s.files.length > 0 || (s.addedAt !== undefined && o.now - s.addedAt > 6 * HOUR);
    const removable = !keptAny && !s.wanted && !midSeries && settled;
    if (removable) {
      const at = items.length ? Math.max(...items.map((i) => i.at)) : o.now;
      scheduled.push({ key, kind: 'series', action: 'delete-series', reason: 'series-done', why: items.length ? `Everything watched or unstarted — the series leaves Sonarr` : 'No episodes left on the NAS', at, app: s.app, arrId: s.arrId, tmdbId: s.tmdbId, tvdbId: s.tvdbId, title: s.title, sizeBytes: total });
      // episodes due before the series as a whole still leave on their own date (once the series is due, its removal
      // covers them)
      if (at > o.now) for (const i of items) if (i.at < at) scheduled.push(i);
    } else scheduled.push(...items);
    if (!s.files.length) continue;
    onNas.push({
      key, kind: 'series', title: s.title, tmdbId: s.tmdbId, tvdbId: s.tvdbId, sizeBytes: total,
      leavesAt: firstLeave ? firstLeave.at : null,
      why: firstLeave ? `${firstLeave.label}: ${firstLeave.why}` : holdWhy?.why ?? 'Kept',
      reason: firstLeave?.reason ?? holdWhy?.reason ?? 'watching',
      first: firstLeave?.label,
    });
  }

  scheduled.sort((a, b) => a.at - b.at);
  onNas.sort((a, b) => (a.leavesAt ?? Infinity) - (b.leavesAt ?? Infinity) || a.title.localeCompare(b.title));
  return { due: scheduled.filter((i) => i.at <= o.now), scheduled, onNas, skipped };
}

/** "in 18 h", "in 3 days", "Oct 25", "at the next clean-up" — for "Leaves the NAS …" */
export function leavesPhrase(at: number | null, now: number): string {
  if (at === null) return 'not while someone needs it';
  const d = at - now;
  if (d <= 0) return 'at the next clean-up';
  if (d < 1.5 * HOUR) return `in ${Math.max(1, Math.round(d / 60_000))} min`;
  if (d < 36 * HOUR) return `in ${Math.round(d / HOUR)} h`;
  if (d < 10 * DAY) return `in ${Math.round(d / DAY)} days`;
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
