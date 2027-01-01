// A show's specials (season 0) are kept apart from its seasons: never the next episode, never part of "the whole show" (shared/types.ts TitleDetail.specials).
import type { CinemaSource, Episode, Season, TitleDetail } from '../../../shared/types';

/** the seasons to choose from: the specials last */
export const pickSeasons = (t: Pick<TitleDetail, 'seasons' | 'specials'>): Season[] => [...(t.seasons ?? []), ...(t.specials ? [t.specials] : [])];
export const everyEpisode = (t: Pick<TitleDetail, 'seasons' | 'specials'>): Episode[] => pickSeasons(t).flatMap((s) => s.episodes);

/** the details with their specials, read only when the episode wanted is not in a season */
export async function withSpecials(source: Pick<CinemaSource, 'titleSpecials'>, t: TitleDetail, want: (e: Episode) => boolean): Promise<TitleDetail> {
  if (!t.specialsPending || t.specials || !source.titleSpecials || everyEpisode(t).some(want)) return t;
  const r = await source.titleSpecials(t.id).catch(() => undefined);
  return r?.season ? { ...t, specials: r.season } : t;
}
