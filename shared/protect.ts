// Keep-while-watching: which titles / episodes must not be deleted right now, computed from every profile's progress ledger.
//
// Retention is time-based and short (the owner's rule: nothing stays on the NAS; the ledger keeps every resume point, so a
// re-request is back at the saved position in seconds). What is protected is only what a person is in the middle of:
//   - the ACTIVE viewer's current movie / episode: the row they touched last (not the highest-numbered one), while it is in
//     progress (position > 0 and under 90 %: a Played episode that is being rewatched counts as in progress), and
//   - the single queued-next episode after their current place (`nextEpisodes`, 1),
// for as long as that viewer has been active within `abandonDays` (the janitor's idle window, 12 h by default).
// The library-wide defaults below (30 / 60 days, 2 episodes) are the old Maintainerr behaviour; routes and the janitor pass
// `KEEP_OPTIONS`-style options (`keepOptionsFromEnv`) so every deletion path uses the same short rules.
import { parseKey, titleKeyOf, type LedgerRow } from './ledger';

export interface ProtectOptions {
  now: number;
  activeDays?: number;
  abandonDays?: number;
  /** episodes kept after the viewer's place (1: the queued next one) */
  nextEpisodes?: number;
  /** per series title key ("ep:tmdb:123"): episodes per season, when known (TMDB season data) */
  episodeCounts?: Record<string, Record<number, number>>;
}

export type ViewerState = 'watching' | 'finished' | 'abandoned';

export interface ProtectedViewer {
  profile: string;
  state: ViewerState;
  lastActivity: string;
  /** "S2 · E4" or "38 %" */
  place?: string;
}

export interface ProtectedTitle {
  /** movie:tmdb:1 or ep:tmdb:2 (series) */
  titleKey: string;
  kind: 'movie' | 'series';
  db: 'tmdb' | 'tvdb';
  id: number;
  title?: string;
  reason: string;
  viewers: ProtectedViewer[];
  /** series: episodes to keep (in progress + the next ones) */
  keepEpisodes: { season: number; episode: number; assumed?: boolean }[];
  /** the earliest date eviction could become allowed if nothing else happens */
  protectedUntil: string;
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
const rowLast = (r: LedgerRow) => Math.max(r.updatedAt, r.playedAt ?? 0);
/** part-way through: a position, and not past 90 % (Jellyfin's rule). Played does not matter: a rewatch sets a position again. */
/** finished: Played with no position (not mid-rewatch), or past 90 % */
const finishedRow = (r: LedgerRow) => (r.played && r.positionSec === 0) || (!!r.durationSec && r.positionSec / r.durationSec > 0.9);
const inProgressRow = (r: LedgerRow) => r.positionSec > 0 && !(r.durationSec && r.positionSec / r.durationSec > 0.9);
const iso = (t: number) => new Date(t).toISOString();

/** Episode after (s, e): next in season when counts are known, else e+1 (marked `assumed`). */
export function nextEpisode(s: number, e: number, counts?: Record<number, number>): { season: number; episode: number; assumed?: boolean } | null {
  if (!counts) return { season: s, episode: e + 1, assumed: true };
  const inSeason = counts[s];
  if (inSeason !== undefined && e < inSeason) return { season: s, episode: e + 1 };
  const seasons = Object.keys(counts).map(Number).filter((n) => n > s && counts[n] > 0).sort((a, b) => a - b);
  return seasons.length ? { season: seasons[0], episode: 1 } : null;
}

function lastEpisode(counts?: Record<number, number>): { season: number; episode: number } | null {
  if (!counts) return null;
  const seasons = Object.keys(counts).map(Number).filter((n) => n > 0 && counts[n] > 0).sort((a, b) => a - b);
  if (!seasons.length) return null;
  const s = seasons[seasons.length - 1];
  return { season: s, episode: counts[s] };
}

export function protectedTitles(rows: LedgerRow[], o: ProtectOptions): ProtectedTitle[] {
  const activeMs = (o.activeDays ?? 30) * DAY;
  const abandonMs = (o.abandonDays ?? 60) * DAY;
  const nextN = o.nextEpisodes ?? 1;
  const byTitle = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    const k = titleKeyOf(r.key);
    const list = byTitle.get(k);
    if (list) list.push(r);
    else byTitle.set(k, [r]);
  }
  const out: ProtectedTitle[] = [];
  for (const [titleKey, list] of byTitle) {
    const pk = parseKey(list[0].key);
    if (!pk) continue;
    const isSeries = pk.kind === 'episode';
    const counts = isSeries ? o.episodeCounts?.[titleKey] : undefined;
    const byProfile = new Map<string, LedgerRow[]>();
    for (const r of list) byProfile.set(r.profile, [...(byProfile.get(r.profile) ?? []), r]);
    const viewers: ProtectedViewer[] = [];
    const keep = new Map<string, { season: number; episode: number; assumed?: boolean }>();
    let protectedUntil = 0;
    let recent = false;
    let midway = false;
    for (const [profile, rs] of byProfile) {
      const last = Math.max(...rs.map((r) => Math.max(r.updatedAt, r.playedAt ?? 0)));
      let state: ViewerState;
      let place: string | undefined;
      if (!isSeries) {
        const r = rs[0];
        const done = finishedRow(r);
        state = done ? 'finished' : o.now - last > abandonMs ? 'abandoned' : 'watching';
        place = done ? 'finished' : r.durationSec ? `${Math.round((r.positionSec / r.durationSec) * 100)} %` : undefined;
      } else {
        // the viewer's ACTUAL place is the episode they touched last (a skip-around or a finale-first watch must not move it to the
        // highest-numbered episode they ever reached)
        const eps = rs.filter((r) => r.season !== undefined && r.episode !== undefined);
        const lastRow = eps.reduce<LedgerRow | undefined>((best, r) => (!best || rowLast(r) >= rowLast(best) ? r : best), undefined);
        // in progress: part-way, Played or not (a rewatch of a Played episode has a position again)
        const cur = lastRow && inProgressRow(lastRow) ? lastRow : undefined;
        const finale = lastEpisode(counts);
        // done with the series only when the episode touched last is the finale, finished, and nothing is part-way: having played the
        // finale earlier (finale-first, or a rewatch) says nothing
        const doneAll = !!finale && !!lastRow && finishedRow(lastRow) && !cur && lastRow.season === finale.season && lastRow.episode === finale.episode;
        state = doneAll ? 'finished' : o.now - last > abandonMs ? 'abandoned' : 'watching';
        if (lastRow) place = `S${lastRow.season} · E${lastRow.episode}`;
        if (state === 'watching' && lastRow) {
          let at: { season: number; episode: number; assumed?: boolean } | null = { season: lastRow.season!, episode: lastRow.episode! };
          if (cur) keep.set(`${at.season}:${at.episode}`, at);
          for (let i = 0; i < nextN && at; i++) {
            at = nextEpisode(at.season, at.episode, counts);
            if (at) keep.set(`${at.season}:${at.episode}`, at);
          }
        }
      }
      viewers.push({ profile, state, lastActivity: iso(last), place });
      if (o.now - last <= activeMs) {
        recent = true;
        protectedUntil = Math.max(protectedUntil, last + activeMs);
      }
      if (state === 'watching') {
        midway = true;
        protectedUntil = Math.max(protectedUntil, last + abandonMs);
      }
    }
    if (!recent && !midway) continue;
    const reason = midway
      ? `${viewers.filter((v) => v.state === 'watching').length} profile(s) mid-way`
      : 'watched in the last 30 days';
    out.push({
      titleKey, kind: isSeries ? 'series' : 'movie', db: pk.db, id: pk.id, title: list.find((r) => r.title)?.title, reason, viewers,
      keepEpisodes: [...keep.values()].sort((a, b) => a.season - b.season || a.episode - b.episode), protectedUntil: iso(protectedUntil),
    });
  }
  return out.sort((a, b) => b.protectedUntil.localeCompare(a.protectedUntil));
}

// ---------- the keep set: the one list every deletion path consults ----------

/** The short retention rules in one place (env: JANITOR_IDLE_H = how long a viewer counts as active, default 12; KEEP_NEXT_EPISODES, default 1). */
export function keepOptionsFromEnv(env: Record<string, string | undefined> = {}): Pick<ProtectOptions, 'activeDays' | 'abandonDays' | 'nextEpisodes'> {
  const n = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return { activeDays: 0, abandonDays: n(env.JANITOR_IDLE_H, 12) / 24, nextEpisodes: Math.floor(n(env.KEEP_NEXT_EPISODES, 1)) };
}

export interface KeepEntry {
  titleKey: string;
  kind: 'movie' | 'series';
  db: 'tmdb' | 'tvdb';
  id: number;
  title?: string;
  /** series: the episodes held (the current one while in progress + the queued next); empty for a movie */
  episodes: { season: number; episode: number }[];
  /** profiles that hold it */
  profiles: string[];
  /** when it stops being kept if nobody touches it again (ms epoch) */
  until: number;
}

/** What may not be deleted at this moment, per profile activity (active within the idle window) and no more. */
export function keepSet(rows: LedgerRow[], o: ProtectOptions): KeepEntry[] {
  const idleMs = (o.abandonDays ?? 0.5) * DAY;
  const out: KeepEntry[] = [];
  for (const p of protectedTitles(rows, { activeDays: 0, abandonDays: 0.5, nextEpisodes: 1, ...o })) {
    const watching = p.viewers.filter((v) => v.state === 'watching');
    if (!watching.length) continue;
    if (p.kind === 'series' && !p.keepEpisodes.length) continue;
    const last = Math.max(...watching.map((v) => Date.parse(v.lastActivity)));
    out.push({ titleKey: p.titleKey, kind: p.kind, db: p.db, id: p.id, title: p.title, episodes: p.keepEpisodes.map((e) => ({ season: e.season, episode: e.episode })), profiles: watching.map((v) => v.profile), until: last + idleMs });
  }
  void HOUR;
  return out;
}

/** Is this library item in the keep set? `target` names what is about to be deleted (a movie, an episode file, or a whole series). */
export function keptBy(set: KeepEntry[], t: { kind: 'movie' | 'episode' | 'series'; tmdbId?: number; tvdbId?: number; season?: number; episodes?: number[] }): KeepEntry | undefined {
  return set.find((e) => {
    const same = (e.db === 'tmdb' && t.tmdbId === e.id) || (e.db === 'tvdb' && t.tvdbId === e.id);
    if (!same) return false;
    if (t.kind === 'movie') return e.kind === 'movie';
    if (e.kind !== 'series') return false;
    // a whole series goes only when nothing of it is held; an episode file only when none of its episodes is held
    if (t.kind === 'series') return true;
    return (t.episodes ?? []).some((n) => e.episodes.some((k) => k.season === t.season && k.episode === n));
  });
}
