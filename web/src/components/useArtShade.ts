// The text shade follows the picture (art/heroShade.ts): once the backdrop picture has decoded, the part of it under the copy is read once,
// as soon as it has decoded (before it fades in), and --hero-shade is set on the host (one style write per picture; the CSS fades the shade to it). Used by the Home /
// Movies / Shows hero (per slide) and the show / movie page backdrop.
import { useEffect, useRef, type RefObject } from 'react';
import { fastMode } from '../app/fast';
import { knownShade, measureShade, smallCopy, smallCopyOf } from '../art/heroShade';

/** the longest a picture on screen waits for its small copy (3 KB) before it is read itself */
const SMALL_MS = 250;

export function useArtShade(host: RefObject<HTMLElement | null>, imgSel: string, copy: () => Element | null | undefined, key: unknown) {
  const shaded = useRef(false);
  useEffect(() => {
    const el = host.current;
    const img = el?.querySelector<HTMLImageElement>(imgSel);
    if (!el || !img || fastMode()) return; // (Fast mode: the usual shade for every picture)
    let off = false;
    let late: (() => void) | undefined;
    const shade = (from: HTMLImageElement, atOnce: boolean) => {
      const c = copy();
      const v = c ? measureShade(img, c, from) : undefined;
      // a page's first picture comes with its shade in place. It faded from the default for 0.6 s after every tab switch: a full-screen layer redrawn on each
      // frame just as the page came in (24 Dec 2026). A later slide still fades from the one before it
      if (v !== undefined && !shaded.current) {
        shaded.current = true;
        if (atOnce) {
          el.style.setProperty('--shade-t', '0s');
          requestAnimationFrame(() => requestAnimationFrame(() => el.style.removeProperty('--shade-t')));
        }
      }
      if (v !== undefined) el.style.setProperty('--hero-shade', String(v));
      else el.style.removeProperty('--hero-shade');
    };
    const measure = () => {
      if (off) return;
      late?.();
      // the shade's reach follows the copy block (a TV title page's copy starts near the top; a phone's spans the width)
      const c = copy();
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
      const url = smallCopyOf(img.currentSrc || img.src);
      if (!url || knownShade(img)) return shade(img, true); // drawn here (no sizes), or read before
      const s = smallCopy(url);
      if (s.complete && s.naturalWidth) return shade(s, true);
      // the picture was here first: its shade follows as soon as the small copy is in, and never later than it can be read the slow way
      const t0 = performance.now();
      const come = () => {
        late?.();
        if (!off) shade(s.naturalWidth ? s : img, performance.now() - t0 < 60);
      };
      const t = setTimeout(come, SMALL_MS);
      s.addEventListener('load', come);
      s.addEventListener('error', come);
      late = () => {
        late = undefined;
        clearTimeout(t);
        s.removeEventListener('load', come);
        s.removeEventListener('error', come);
      };
    };
    // measured the moment the picture has decoded, before it fades in: a shade that changed a second after the picture showed read as a
    // dark filter coming back over the banner (Edison, 11 Dec 2026, every device). The 32x20 read costs a few ms, once per picture (cached).
    const now = () => {
      if (off) return;
      // asked for as the picture comes in, while it decodes. Never with it: the server makes one size at a time, and sends the whole original (700 KB) for
      // the other when the picture is new to it
      const url = smallCopyOf(img.currentSrc || img.src);
      if (url && !knownShade(img)) smallCopy(url);
      const d = (img as HTMLImageElement & { decode?: () => Promise<void> }).decode;
      if (d) void d.call(img).then(measure, measure);
      else measure();
    };
    if (img.complete && img.naturalWidth > 0) measure();
    img.addEventListener('load', now);
    return () => {
      off = true;
      late?.();
      img.removeEventListener('load', now);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
