// The text shade follows the picture (art/heroShade.ts): once the backdrop picture has decoded, the part of it under the copy is read once,
// when the page is idle, and --hero-shade is set on the host (one style write per picture; the CSS fades the shade to it). Used by the Home /
// Movies / Shows hero (per slide) and the show / movie page backdrop.
import { useEffect, type RefObject } from 'react';
import { measureShade } from '../art/heroShade';

export function useArtShade(host: RefObject<HTMLElement | null>, imgSel: string, copy: () => Element | null | undefined, key: unknown) {
  useEffect(() => {
    const el = host.current;
    const img = el?.querySelector<HTMLImageElement>(imgSel);
    if (!el || !img) return;
    let off = false;
    let tm: ReturnType<typeof setTimeout> | undefined;
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    const measure = () => {
      if (off) return;
      const c = copy();
      const v = c ? measureShade(img, c) : undefined;
      // the shade's reach follows the copy block (a TV title page's copy starts near the top; a phone's spans the width)
      if (c) {
        const h = el.getBoundingClientRect();
        const r = c.getBoundingClientRect();
        if (h.width > 0 && h.height > 0) {
          const rx = Math.min(100, Math.max(50, ((r.right - h.left) / h.width) * 100 + 22));
          const ry = Math.min(135, Math.max(60, ((h.bottom - r.top) / h.height) * 100 + 28));
          el.style.setProperty('--shade-rx', `${Math.round(rx)}%`);
          el.style.setProperty('--shade-ry', `${Math.round(ry)}%`);
        }
      }
      if (v !== undefined) el.style.setProperty('--hero-shade', String(v));
      else el.style.removeProperty('--hero-shade');
    };
    const later = () => {
      if (off) return;
      // after the crossfade has started, and off the frame that shows the new picture
      tm = setTimeout(() => (ric ? ric(measure, { timeout: 1500 }) : measure()), 120);
    };
    if (img.complete && img.naturalWidth > 0) later();
    img.addEventListener('load', later);
    return () => {
      off = true;
      clearTimeout(tm);
      img.removeEventListener('load', later);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
