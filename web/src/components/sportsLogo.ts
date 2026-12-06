// Logo URLs for the sports pages, kept apart from sportsArt (people, portraits): the sports hub needs only these two, and
// importing them from here keeps the people code (athlete, portraits, featured players) out of the hub's own chunk.
import { logoPath, parseLogoUrl, teamLogoGuess } from '../../../shared/sports-art';
import { leagueById, type SportSide } from '../../../shared/sports';
import { artMode } from './artMode';

export const WIDTHS = [96, 160, 240, 320, 480, 640];
export const snap = (px: number) => WIDTHS.find((w) => w >= px * Math.min(2, typeof devicePixelRatio === 'number' ? Math.max(1, devicePixelRatio) : 1)) ?? 640;

/** the URL a browser may load for a logo: an ESPN logo URL becomes the BFF's same-origin proxy URL; every other URL (inline SVG in the demo, a CDN the feed names) is returned as it is */
export function logoUrl(url: string | undefined, px = 160): string | undefined {
  if (!url) return undefined;
  if (artMode.mock) return url; // the demo has no /api/img routes: its URLs are drawn (or fail to) exactly as they always were
  const ref = parseLogoUrl(url);
  return ref ? logoPath(ref, snap(px)) : url;
}
/** a logo for a team whose feed gave none (the 'BUF' / 'MIN' circles on a next-game card): ESPN's own URL pattern, via the proxy; nothing in the demo */
export function teamLogoFor(league: string | undefined, side: Pick<SportSide, 'short' | 'teamId'>, px = 160): string | undefined {
  const lg = league ? leagueById(league) : undefined;
  if (!lg || artMode.mock) return undefined;
  const ref = teamLogoGuess(lg, side);
  return ref ? logoPath(ref, snap(px)) : undefined;
}
