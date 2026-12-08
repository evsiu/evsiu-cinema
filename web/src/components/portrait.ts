// Athlete portraits on the client. The BFF puts signed /api/img/portrait/... URLs into sports responses (server/src/sports/portraits.ts); this adds the
// kind and a whitelisted width to them. A kids profile never gets a picture URL (the page draws its silhouette), whatever the data carried.
import { useApp } from '../app/context';

export type PortraitKind = 'cutout' | 'bio' | 'crest';
const WIDTHS = [96, 160, 240, 320, 480, 640, 800] as const;
export const isPortraitUrl = (src?: string): boolean => !!src && src.includes('/api/img/portrait/');
/** the proxied URL for what is drawn: kind and the smallest whitelisted width >= css px x pixel ratio. Any other URL is returned as it is. */
export function portraitSrc(src: string | undefined, cssPx: number, kind?: PortraitKind, dpr = typeof devicePixelRatio === 'number' ? devicePixelRatio : 1): string | undefined {
  if (!src || !isPortraitUrl(src)) return src;
  const w = WIDTHS.find((x) => x >= cssPx * Math.min(2, Math.max(1, dpr))) ?? WIDTHS[WIDTHS.length - 1];
  const u = kind ? src.replace(/([?&])kind=[a-z]+/, `$1kind=${kind}`) : src;
  return `${u}${u.includes('?') ? '&' : '?'}w=${w}`;
}
/** the picture to draw, or undefined (silhouette) for a kids profile or when there is none */
export function usePortrait(src: string | undefined, cssPx: number, kind?: PortraitKind): string | undefined {
  const { profile } = useApp();
  if (profile?.isKids) return undefined;
  return portraitSrc(src, cssPx, kind);
}
