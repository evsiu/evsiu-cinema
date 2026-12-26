// One episode, two numbers. The app names episodes as TMDB does; Sonarr, the files and Jellyfin use TheTVDB's order. For most shows they are the
// same. For long anime they are not, in two ways:
//   · TMDB has one long season where TheTVDB has several: TMDB S1E13 is TheTVDB S2E1;
//   · TMDB keeps counting across seasons ("running" numbers): Naruto Shippuden S4 is E72-E88, TheTVDB's S4 is E1-E17.
// Until 26 Dec 2026 only the first kind was known, and only when fetching: a running number was added to the earlier seasons once more (S4E74 became
// the 145th episode, a wrong fetch), and the file that arrived was looked for under TMDB's numbers, so it never became Ready.
//
// EpisodeOrder remembers the pairs that differ, both ways. An unknown pair is itself. What is written down elsewhere (the progress ledger, the
// release ledger) is always in the library's numbers; what the app shows and asks for is always in TMDB's.

export interface EpPair { season: number; episode: number }

/** where an episode stands in TMDB's own order */
export interface TmdbPlace {
  /** its number counted over the whole show, specials left out */
  absolute: number;
  /** TMDB's season goes on counting where the last one stopped: its numbers mean nothing inside a TheTVDB season */
  running: boolean;
  /** 1 for the season's first episode */
  inSeason: number;
}

/**
 * `sizes`: TMDB's season list; `first`: the lowest episode number of this season (undefined = its list could not be read). A season can only be a
 * running one when its numbers are above everything before it, so callers need `first` only when mayRun() says so.
 */
export function mayRun(sizes: { seasonNumber: number; episodeCount?: number }[], season: number, episode: number): boolean {
  const before = countBefore(sizes, season);
  return season > 1 && before > 0 && episode > before;
}
export function tmdbPlace(sizes: { seasonNumber: number; episodeCount?: number }[], season: number, episode: number, first?: number): TmdbPlace {
  const before = countBefore(sizes, season);
  const count = sizes.find((x) => x.seasonNumber === season)?.episodeCount ?? 0;
  const running = mayRun(sizes, season, episode) && (first !== undefined ? first > 1 : episode > count);
  return running ? { absolute: episode, running, inSeason: episode - (first ?? before + 1) + 1 } : { absolute: before + episode, running, inSeason: episode };
}
const countBefore = (sizes: { seasonNumber: number; episodeCount?: number }[], season: number): number =>
  sizes.reduce((n, x) => (x.seasonNumber > 0 && x.seasonNumber < season ? n + (x.episodeCount ?? 0) : n), 0);

export interface OrderStore {
  load(): { key: string; value: string }[];
  save(key: string, value: string): void;
}

export class EpisodeOrder {
  /** tmdb id → "s:e" (TMDB) → "s:e" (library) */
  private shows = new Map<number, Map<string, string>>();
  private back = new Map<number, Map<string, string>>();

  constructor(private store?: OrderStore) {
    for (const r of store?.load() ?? []) {
      try {
        const m = new Map(Object.entries(JSON.parse(r.value) as Record<string, string>));
        this.shows.set(Number(r.key), m);
        this.back.set(Number(r.key), new Map([...m].map(([a, b]) => [b, a])));
      } catch { /* an unreadable row is learned again */ }
    }
  }

  /** is this pair known to differ? */
  knows(tmdb: number, p: EpPair): boolean {
    return !!this.shows.get(tmdb)?.has(str(p));
  }

  toLibrary(tmdb: number, p: EpPair): EpPair {
    return pair(this.shows.get(tmdb)?.get(str(p))) ?? p;
  }

  toTmdb(tmdb: number, p: EpPair): EpPair {
    return pair(this.back.get(tmdb)?.get(str(p))) ?? p;
  }

  learn(tmdb: number, pairs: { tmdb: EpPair; library: EpPair }[]): void {
    const m = this.shows.get(tmdb) ?? new Map<string, string>();
    let changed = false;
    for (const x of pairs) {
      const [a, b] = [str(x.tmdb), str(x.library)];
      if (a === b) changed = m.delete(a) || changed;
      else if (m.get(a) !== b) { m.set(a, b); changed = true; }
    }
    if (!changed) return;
    this.shows.set(tmdb, m);
    this.back.set(tmdb, new Map([...m].map(([a, b]) => [b, a])));
    this.store?.save(String(tmdb), JSON.stringify(Object.fromEntries(m)));
  }
}
const str = (p: EpPair): string => `${p.season}:${p.episode}`;
const pair = (s: string | undefined): EpPair | undefined => {
  if (!s) return undefined;
  const [season, episode] = s.split(':').map(Number);
  return { season: season!, episode: episode! };
};
