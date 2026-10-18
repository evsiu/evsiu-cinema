// Small UI decisions shared by the SPA and its tests (tests/unit/audit-fixes.test.ts).
import type { TitleDetail, TitleKind } from './types';

/** the trailer the title page can play: TMDB's YouTube one, or a Jellyfin local trailer (also listed in extras) */
export function titleTrailer(t: Pick<TitleDetail, 'trailer' | 'extras'>): { kind: 'local' } | { kind: 'youtube'; key: string } | null {
  if (t.trailer?.kind === 'youtube' && t.trailer.key) return { kind: 'youtube', key: t.trailer.key };
  if (t.trailer?.kind === 'local' || t.extras.some((x) => x.kind === 'Trailer')) return { kind: 'local' };
  return null;
}

/** a notification's title page: the kind it carries (BFF / demo); old entries without one fall back to the id */
export function notificationPath(n: { titleId: string; kind?: TitleKind }): string {
  const kind = n.kind ?? (/^tmdb-tv-/.test(n.titleId) || n.titleId.startsWith('s-') ? 'show' : 'movie');
  return `/title/${kind}/${encodeURIComponent(n.titleId)}`;
}

/** BFF calls a scoped admin elevation answers (everything the Manage / Add profile screens need) */
export const adminScoped = (path: string): boolean => /^\/api\/(admin\/|2fa(\/|$)|profiles\/[^/]+\/image$)/.test(path);

/** youtube-nocookie embed for the full-screen trailer overlay: its own controls, autoplay after the click */
export const youtubeEmbedUrl = (key: string): string =>
  `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&controls=1&rel=0&modestbranding=1&playsinline=1&fs=1`;
