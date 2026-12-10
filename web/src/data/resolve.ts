// Resolve-ahead wiring: pages call these; the source decides what to do (LiveSource -> POST /api/resolve, MockSource records it for tests).
// Nothing here fetches: the server only searches and verifies a release, and Play grabs it. Asked once per item per 10 minutes.
import type { CinemaSource, Row, TitleDetail } from '../../../shared/types';
import { ResolveMemo, rowTargets, titleTarget, type ResolveTarget, type ResolveWhy } from '../../../shared/resolve-ahead';

const memo = new ResolveMemo();

function send(source: CinemaSource, t: ResolveTarget | null): boolean {
  if (!t || !source.resolveAhead || !memo.fresh(t)) return false;
  source.resolveAhead(t.titleId, t.reason, t.episodeId);
  return true;
}

/** an open title page: the film, or the next episode, if it is not on the NAS */
export function resolveTitleAhead(source: CinemaSource, t: TitleDetail, reason: ResolveWhy = 'title-open'): boolean {
  return send(source, titleTarget(t, reason));
}

/** the Play button took focus (600 ms): the item about to be played */
export function resolvePlayFocus(source: CinemaSource, t: TitleDetail): boolean {
  return send(source, titleTarget(t, 'play-focus'));
}

/** Home: the first cards of Up Next / Continue Watching / My List */
export function resolveRowsAhead(source: CinemaSource, rows: Row[]): number {
  let n = 0;
  for (const t of rowTargets(rows)) if (send(source, t)) n++;
  return n;
}

/** the player / Prepare screen: the next episode about to be prepared */
export function resolveEpisodeAhead(source: CinemaSource, titleId: string, episodeId: string | undefined, reason: ResolveWhy): boolean {
  if (!episodeId || episodeId.startsWith('jf-')) return false;
  return send(source, { titleId, episodeId, reason });
}

/** the player / Prepare screen: the film about to be prepared */
export function resolveItemAhead(source: CinemaSource, titleId: string, reason: ResolveWhy): boolean {
  return send(source, { titleId, reason });
}

/** films whose page-dwell fetch was sent in this tab (one ask per film per 30 min; the server caps per profile per hour) */
const dwellMemo = new ResolveMemo(30 * 60_000);
/** Edison (10 Dec 2026): a film page open this long starts the film's fetch, so Play finds it on its way */
export const PAGE_DWELL_MS = 5000;

/**
 * A film page that has been open PAGE_DWELL_MS: start the film's fetch (films only; one that is out and not on the NAS). Returns whether
 * it asked. Shows are never fetched this way.
 */
export function dwellFetchTitle(source: CinemaSource, t: TitleDetail): boolean {
  if (t.kind !== 'movie' || !source.dwellFetch) return false;
  const target = titleTarget(t, 'title-open');
  if (!target || !dwellMemo.fresh(target)) return false;
  source.dwellFetch(target.titleId);
  return true;
}

/** tests: forget what was asked */
export function resetResolveMemo(): void {
  memo.clear();
  dwellMemo.clear();
}
