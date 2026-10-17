// Keep-while-watching: which titles Maintainerr must not evict, computed from every profile's progress ledger.
//
// A title (movie, or a whole series) is protected when ANY profile
//   (a) had activity on it in the last `activeDays` (30) days — watching, finishing, anything; or
//   (b) started it, hasn't finished it, and hasn't been idle on it for more than `abandonDays` (60) days.
// So it can only be evicted once every profile that started it has finished it or abandoned it, and nobody touched it
// for 30 days. For series, the next `nextEpisodes` (2) unwatched episodes after each active viewer's place are
// listed too, so the episode they're about to watch is never the one that gets deleted (and the BFF pre-warms them).
import { parseKey, titleKeyOf, type LedgerRow } from './ledger';

export interface ProtectOptions {
  now: number;
  activeDays?: number;
  abandonDays?: number;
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
  const nextN = o.nextEpisodes ?? 2;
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
        const done = r.played && r.positionSec === 0;
        state = done ? 'finished' : o.now - last > abandonMs ? 'abandoned' : 'watching';
        place = done ? 'finished' : r.durationSec ? `${Math.round((r.positionSec / r.durationSec) * 100)} %` : undefined;
      } else {
        // furthest episode the profile has reached (in progress, or played)
        const eps = rs.filter((r) => r.season !== undefined && r.episode !== undefined).sort((a, b) => a.season! - b.season! || a.episode! - b.episode!);
        const reached = eps[eps.length - 1];
        const inProgress = eps.filter((r) => !r.played && r.positionSec > 0);
        const cur = inProgress[inProgress.length - 1];
        const finale = lastEpisode(counts);
        const doneAll = !!finale && !!reached && reached.played && reached.season === finale.season && reached.episode === finale.episode && !cur;
        state = doneAll ? 'finished' : o.now - last > abandonMs ? 'abandoned' : 'watching';
        if (reached) place = `S${reached.season} · E${reached.episode}`;
        if (state === 'watching' && reached) {
          let at: { season: number; episode: number; assumed?: boolean } | null = cur ? { season: cur.season!, episode: cur.episode! } : { season: reached.season!, episode: reached.episode! };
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
