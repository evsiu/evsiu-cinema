// Which episode comes after this one — decided from TMDB's season data, not from what happens to be on the NAS.
// Jellyfin only lists the episodes that were fetched, so its "next" can skip an episode that isn't there (E3 -> E5) or not
// exist at all (nothing after the one just played), and then nothing is prepared ahead. This is the one place the rules live:
//   · the next episode with a higher number in the same season (a gap in numbering is skipped, a gap in the library is not);
//   · past the season's last episode: the first episode of the next season that has episodes (season 0, the specials, is never "next");
//   · after the last episode of the last season: the series is finished -> nothing is prepared and no "Next" is offered;
//   · an episode that has not aired yet (or has no air date) is not prepared either: Sonarr would search for it forever;
//   · after a special (season 0) there is no next in this order: the caller keeps whatever the library says.
export interface SeasonMeta {
  seasonNumber: number;
  episodeCount?: number;
}
export interface EpisodeMeta {
  episodeNumber: number;
  airDate?: string | null;
  name?: string;
  stillPath?: string | null;
}
export type NextResult =
  | { kind: 'episode'; season: number; episode: number; name: string; stillPath?: string | null; airDate: string }
  | { kind: 'finale' }
  | { kind: 'unaired'; season: number; episode: number; airDate?: string }
  | { kind: 'special' };

export async function resolveNext(
  cur: { season: number; episode: number },
  seasons: SeasonMeta[],
  loadSeason: (seasonNumber: number) => Promise<EpisodeMeta[] | null>,
  now: number,
): Promise<NextResult | null> {
  if (cur.season <= 0) return { kind: 'special' };
  const later = seasons.filter((x) => x.seasonNumber > cur.season && (x.episodeCount === undefined || x.episodeCount > 0)).map((x) => x.seasonNumber).sort((a, b) => a - b);
  const here = await loadSeason(cur.season);
  if (!here) return null;
  let sn = cur.season;
  let e = here.filter((x) => x.episodeNumber > cur.episode).sort((a, b) => a.episodeNumber - b.episodeNumber)[0];
  for (const cand of e ? [] : later) {
    const eps = await loadSeason(cand);
    if (!eps) return null;
    const first = [...eps].sort((a, b) => a.episodeNumber - b.episodeNumber)[0];
    if (first) {
      sn = cand;
      e = first;
      break;
    }
    // announced but not listed yet: nothing to prepare (and nothing after it either)
    return { kind: 'unaired', season: cand, episode: 1 };
  }
  if (!e) return { kind: 'finale' };
  const air = e.airDate ? Date.parse(e.airDate) : NaN;
  if (!Number.isFinite(air) || air > now) return { kind: 'unaired', season: sn, episode: e.episodeNumber, airDate: e.airDate ?? undefined };
  return { kind: 'episode', season: sn, episode: e.episodeNumber, name: e.name ?? `Episode ${e.episodeNumber}`, stillPath: e.stillPath, airDate: e.airDate! };
}
