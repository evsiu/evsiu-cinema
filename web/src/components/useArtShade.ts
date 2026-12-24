// The text shade follows the picture (art/heroShade.ts): once the backdrop picture has decoded, the part of it under the copy is read once,
// as soon as it has decoded (before it fades in), and --hero-shade is set on the host (one style write per picture; the CSS fades the shade to it). Used by the Home /
// Movies / Shows hero (per slide) and the show / movie page backdrop.
import { useEffect, useRef, type RefObject } from 'react';
import { measureShade } from '../art/heroShade';

export function useArtShade(host: RefObject<HTMLElement | null>, imgSel: string, copy: () => Element | null | undefined, key: unknown) {
  const shaded = useRef(false);
  useEffect(() => {
    const el = host.current;
    const img = el?.querySelector<HTMLImageElement>(imgSel);
    if (!el || !img) return;
    let off = false;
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
      // a page's first picture comes with its shade in place. It faded from the default for 0.6 s after every tab switch: a full-screen layer redrawn on each
      // frame just as the page came in (24 Dec 2026). A later slide still fades from the one before it
      if (v !== undefined && !shaded.current) {
        shaded.current = true;
        el.style.setProperty('--shade-t', '0s');
        requestAnimationFrame(() => requestAnimationFrame(() => el.style.removeProperty('--shade-t')));
      }
      if (v !== undefined) el.style.setProperty('--hero-shade', String(v));
      else el.style.removeProperty('--hero-shade');
    };
    // measured the moment the picture has decoded, before it fades in: a shade that changed a second after the picture showed read as a
    // dark filter coming back over the banner (Edison, 11 Dec 2026, every device). The 32x20 read costs a few ms, once per picture (cached).
    const now = () => {
      if (off) return;
      const d = (img as HTMLImageElement & { decode?: () => Promise<void> }).decode;
      if (d) void d.call(img).then(measure, measure);
      else measure();
    };
    if (img.complete && img.naturalWidth > 0) measure();
    img.addEventListener('load', now);
    return () => {
      off = true;
      img.removeEventListener('load', now);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
