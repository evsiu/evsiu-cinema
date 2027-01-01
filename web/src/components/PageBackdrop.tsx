// The page backdrop behind rows: crossfades (600 ms) to the focused title's backdrop, blurred and darkened under a
// Midnight scrim, debounced 250 ms so moving quickly along a row doesn't thrash it.
// Round 8: the whole look is precomputed. The backdrop is drawn once into a tiny canvas — page colour, the image at
// the layer's opacity, the scrim gradient on top — kept as a 48×27 PNG and shown full-screen by the compositor
// (bilinear upscaling of a tiny image *is* a blur). The old path stacked three full-screen layers (two image layers,
// one under `filter: blur(30px)`, and a gradient scrim): every new backdrop re-rasterised the blur, and every frame of
// a vertical move composited three 2040×1200 quads — on a software-composited TV that was the cost keybench's
// human-cadence case (tvSlowV*) exposed. Now: one opaque quad at rest, two during a crossfade, no filter. If a
// backdrop can't be read back (a cross-origin image without CORS) the old filtered <img> + scrim is used for it.
import { useEffect, useState } from 'react';
import { imgUrl } from './imgUrl';
import type { ImageRef } from '../../../shared/types';
import { useFast } from '../app/fast';
import { imageUrl } from '../art/procedural';
import { Art, sizedUrl } from './art';
import { AMBIENT_DEFAULT, paletteOf } from './ambient';

let timer: ReturnType<typeof setTimeout> | undefined;
let current: ImageRef | undefined;
const subs = new Set<(img: ImageRef | undefined) => void>();

/** small variants: TMDB size segment / BFF image width — the backdrop is blurred, so 300 px wide is plenty */
function smallVariant(img: ImageRef | undefined): ImageRef | undefined {
  if (!img || img.kind !== 'url') return img;
  if (img.url.includes('image.tmdb.org/t/p/')) return { ...img, url: img.url.replace(/\/t\/p\/(w\d+|original)\//, '/t/p/w300/') };
  return img;
}

export function focusBackdrop(img: ImageRef | undefined, immediate = false): void {
  clearTimeout(timer);
  const apply = () => {
    if (img === current || (img && current && JSON.stringify(img) === JSON.stringify(current))) return;
    current = img;
    subs.forEach((f) => f(img));
  };
  if (immediate) apply();
  else timer = setTimeout(apply, 250);
}

const SW = 48;
const SH = 27;
const soft = new Map<string, Promise<string | null>>();

/** What the soft image bakes in: page colour, image opacity (0.55, 0.22 on glass-lite) and the scrim stops. */
function look(): { bg: string; alpha: number; scrim: string; stops: [number, number, number] } {
  const cs = getComputedStyle(document.documentElement);
  const lite = document.documentElement.classList.contains('glass-lite');
  // glass-baked: sheets are the only place this picture shows (the page itself is black), so it stays as bright as a live blur would be
  if (document.documentElement.classList.contains('glass-baked')) return { bg: '#000', alpha: 1, scrim: '0, 0, 0', stops: [0.18, 0.22, 0.3] };
  return { bg: cs.getPropertyValue('--bg').trim() || '#0e0f14', alpha: lite ? 0.22 : 0.55, scrim: cs.getPropertyValue('--scrim').trim() || '14, 15, 20', stops: [0.55, 0.82, 0.92] };
}

/** A tiny pre-blurred, pre-scrimmed PNG of an image (data URL), or null when its pixels can't be read back. */
function softBackdrop(src: string): Promise<string | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  const lk = look();
  const key = `${lk.bg}|${lk.alpha}|${src}`;
  const hit = soft.get(key);
  if (hit) return hit;
  const p = new Promise<string | null>((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('/') && !src.startsWith(location.origin)) img.crossOrigin = 'anonymous';
    // proc art is SVG: give it a small intrinsic size so it rasterises at 192×108, not 1600×900
    img.width = SW * 4;
    img.height = SH * 4;
    img.onload = () => {
      try {
        // step 1: 4× the target, cover-cropped to 16:9; step 2: the target with a small blur where canvas filters exist
        const mid = document.createElement('canvas');
        mid.width = SW * 4;
        mid.height = SH * 4;
        const m = mid.getContext('2d')!;
        const iw = img.naturalWidth || mid.width;
        const ih = img.naturalHeight || mid.height;
        let sw = iw;
        let sh = ih;
        if (iw / ih > 16 / 9) sw = ih * (16 / 9);
        else sh = iw / (16 / 9);
        m.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, 0, 0, mid.width, mid.height);
        const out = document.createElement('canvas');
        out.width = SW;
        out.height = SH;
        const o = out.getContext('2d')!;
        o.fillStyle = lk.bg;
        o.fillRect(0, 0, SW, SH);
        o.globalAlpha = lk.alpha;
        if ('filter' in o) o.filter = 'blur(1.2px) saturate(1.2)';
        o.drawImage(mid, -2, -2, SW + 4, SH + 4);
        o.globalAlpha = 1;
        if ('filter' in o) o.filter = 'none';
        // the scrim (.pb-scrim's gradient), baked in
        const g = o.createLinearGradient(0, 0, 0, SH);
        g.addColorStop(0, `rgba(${lk.scrim}, ${lk.stops[0]})`);
        g.addColorStop(0.55, `rgba(${lk.scrim}, ${lk.stops[1]})`);
        g.addColorStop(1, `rgba(${lk.scrim}, ${lk.stops[2]})`);
        o.fillStyle = g;
        o.fillRect(0, 0, SW, SH);
        resolve(out.toDataURL('image/png'));
      } catch {
        resolve(null); // tainted (cross-origin without CORS): fall back to the filtered image
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
  soft.set(key, p);
  return p;
}

/** The overlays that paint --pb-soft (glass.css, "glass-lite overlays"). Keep in step with that rule. */
const SOFT_SCOPE = ['.modal', '.tmenu', '.actions-menu', '.season-menu', '.top-search-sheet', '.reauth-sheet', '.program-sheet'].map((c) => `html.glass-lite ${c}`).join(',');
let softSheet: HTMLStyleElement | null = null;
/** Publish the baked backdrop to the glass-lite overlays. It goes in its own tiny style rule scoped to those overlays, never as an inline
 *  custom property on <html>: custom properties inherit, so a change on the root restyled every element of the page (~1,600 on Home, 15-35 ms
 *  on a Fire TV stick) on every D-pad move that changed the backdrop. A rule scoped to the overlay classes only restyles open overlays. */
function publishSoft(s: string | null): void {
  try {
    if (!document.documentElement.classList.contains('glass-lite')) return;
    if (!softSheet) {
      softSheet = document.createElement('style');
      softSheet.id = 'pb-soft';
      document.head.appendChild(softSheet);
    }
    softSheet.textContent = `${SOFT_SCOPE}{--pb-soft:${s ? `url(${s})` : 'none'}}`;
  } catch {
    /* old engine */
  }
}

type Layer = { img?: ImageRef; soft?: string | null };

/** what of this picture can be seen at all. The night theme's page is plain black (zl-black-glass.css): its picture and glow are hidden, and only the
 *  sheets of the lite glass show the soft copy. Each focused title was still fetched, blurred on two canvases and read for three colours (1 Jan 2027) */
const wanted = (): { soft: boolean; glow: boolean } => {
  const h = document.documentElement;
  const day = h.dataset.theme === 'day';
  return { soft: day || h.classList.contains('glass-lite'), glow: day };
};

/** Fast mode has none of it */
export function PageBackdrop() {
  return useFast() ? null : <Backdrop />;
}

function Backdrop() {
  const [layers, setLayers] = useState<{ a: Layer; b: Layer; top: 'a' | 'b' }>({ a: {}, b: {}, top: 'a' });
  const [glow, setGlow] = useState<[string, string, string]>(AMBIENT_DEFAULT);
  useEffect(() => {
    let seq = 0;
    const show = (l: Layer) => setLayers((s) => (s.top === 'a' ? { ...s, b: l, top: 'b' } : { ...s, a: l, top: 'a' }));
    const f = (raw: ImageRef | undefined) => {
      const n = ++seq;
      const img = smallVariant(raw);
      const url = imageUrl(img);
      if (!img || !url) {
        setGlow(AMBIENT_DEFAULT);
        return show({});
      }
      const want = wanted();
      if (want.glow) void paletteOf(img.kind === 'url' ? sizedUrl(url, 240) : url).then((p) => n === seq && setGlow(p ?? AMBIENT_DEFAULT));
      // the proxied BFF image at a small width is plenty for a 48 px wide source
      if (want.soft) void softBackdrop(img.kind === 'url' ? sizedUrl(url, 240) : url).then((s) => {
        if (n !== seq) return;
        // glass-lite overlays (glass.css) paint this same tiny pre-blurred image behind their panel (--pb-soft): a static, pre-baked "backdrop blur" with no live filter
        publishSoft(s);
        show({ img, soft: s });
      });
    };
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  const render = (l: Layer) =>
    imgUrl(l.soft) ? <img className="art pb-soft" src={imgUrl(l.soft)} alt="" draggable={false} /> : l.img ? <Art image={l.img} eager w={320} /> : null;
  const top = layers.top === 'a' ? layers.a : layers.b;
  return (
    <div className={`page-backdrop${top.soft ? ' baked' : ''}`} aria-hidden="true" data-testid="page-backdrop" style={{ '--amb1': glow[0], '--amb2': glow[1], '--amb3': glow[2] } as React.CSSProperties}>
      <div className={`pb-layer${layers.top === 'a' ? ' on' : ''}${layers.a.soft ? ' soft' : ''}`}>{render(layers.a)}</div>
      <div className={`pb-layer${layers.top === 'b' ? ' on' : ''}${layers.b.soft ? ' soft' : ''}`}>{render(layers.b)}</div>
      <div className="pb-scrim" />
      <div className="amb" data-testid="ambient">
        <i className="amb-1" />
        <i className="amb-2" />
        <i className="amb-3" />
      </div>
    </div>
  );
}
