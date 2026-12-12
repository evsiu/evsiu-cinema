// Hints of colour (Edison, 11 Dec 2026: "do all that's recommended ... we really want liquid glass"). The rule is hybrid: the
// Liquid Glass material never changes (same tint, blur, lens, sheen). Colour arrives only as LIGHT taken from what is on screen:
//   1. a glow of the title's hue behind a banner / title page (styles/hue.css .hue-glow)
//   2. the glass rim (the --lg-chroma / --lg-glow tokens) and the Play ring take that hue inside a .hue-on block; the top bar's page
//      underline takes the hue of the page's title (html.page-hue)
//   3. progress fills in each title's own hue (ProgressBar hue)
//   5. Live: favourite tiles and guide rows in their channel logo's hue
// The hue is the one the bubble loader already uses (fx/artPalette: a 24x24 sample, cached by URL), so nothing new is fetched and the
// colours match the loader. Grey art (noir, snow, a white logo) has no hue: nothing is tinted rather than inventing a colour.
import { useEffect, useState, type CSSProperties } from 'react';
import type { ImageRef } from '../../../shared/types';
import { artRaw, sizedUrl } from '../components/art';
import { analysisFor, cachedAnalysis } from './artPalette';

export { titleColourArt } from './loaderPalette';

/** the URL the hue is read from: the same 96 px variant the loader palette reads */
export const hueUrl = (image: ImageRef | undefined): string | undefined => {
  const raw = artRaw(image);
  return raw ? sizedUrl(raw, 96) : undefined;
};

/** the cached hue of a URL (degrees), or null when unknown / grey */
export function cachedHue(url: string | undefined): number | null {
  const a = cachedAnalysis(url);
  return a && !a.gray ? Math.round(a.hue) : null;
}

const idle = (f: () => void) => {
  const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
  if (ric) ric(f, { timeout: 1200 });
  else setTimeout(f, 120);
};

/** the title / channel hue of an image, read at idle (a weak TV paints the page first); null until known, and for grey art */
export function useArtHue(image: ImageRef | undefined, enabled = true): number | null {
  const url = enabled ? hueUrl(image) : undefined;
  const [hue, setHue] = useState<number | null>(() => cachedHue(url));
  useEffect(() => {
    if (!url) return setHue(null);
    const known = cachedAnalysis(url);
    if (known) return setHue(known.gray ? null : Math.round(known.hue));
    setHue(null);
    let live = true;
    idle(() => void analysisFor(url).then((a) => live && setHue(a && !a.gray ? Math.round(a.hue) : null)));
    return () => {
      live = false;
    };
  }, [url]);
  return hue;
}

/** style for a block that carries a hue (`--th`), or nothing */
export const hueVars = (hue: number | null): CSSProperties | undefined => (hue == null ? undefined : ({ ['--th' as string]: String(hue) } as CSSProperties));

// ---- the page's hue for the top bar underline: the latest page that claims it owns it until it lets go ----
let token = 0;
export function usePageHue(hue: number | null): void {
  useEffect(() => {
    if (hue == null || typeof document === 'undefined') return;
    const mine = ++token;
    const root = document.documentElement;
    root.style.setProperty('--page-th', String(hue));
    root.classList.add('page-hue');
    return () => {
      if (token !== mine) return;
      root.classList.remove('page-hue');
      root.style.removeProperty('--page-th');
    };
  }, [hue]);
}

/** hues for a list of images (Live guide rows, whose rows are not components): id -> hue, filled at idle as they are read */
export function useHueMap(items: { id: string; image: ImageRef | undefined }[]): ReadonlyMap<string, number> {
  const [, bump] = useState(0);
  const key = items.map((x) => x.id).join('|');
  useEffect(() => {
    let live = true;
    const todo = items.map((x) => hueUrl(x.image)).filter((u): u is string => !!u && !cachedAnalysis(u));
    if (!todo.length) return;
    idle(() => void Promise.all(todo.map((u) => analysisFor(u))).then(() => live && bump((n) => n + 1)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const out = new Map<string, number>();
  for (const x of items) {
    const h = cachedHue(hueUrl(x.image));
    if (h != null) out.set(x.id, h);
  }
  return out;
}
