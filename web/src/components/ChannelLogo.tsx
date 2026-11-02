// A channel's mark on its own ground. The whole logo (never cropped, never shown larger than its real pixels), centred on a
// ground chosen so the mark always reads: the BFF measures each logo once and sends its size + ground (shared/logo.ts
// logoBackdrop: >= 3:1 contrast, one palette family). Channels the BFF has not measured (antenna, a logo cached before
// measuring existed) are measured once here, from a 48-px copy, with the same pure functions and cached for the session.
import { useEffect, useRef, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { analyzeRgba, displayCap, groundCss, logoBackdrop, type LogoFields } from '../../../shared/logo';
import { imageUrl } from '../art/procedural';
import { Art } from './art';
import '../styles/channel-logo.css';

interface Measured { w: number; h: number; bg: string; bg2: string }
const measured = new Map<string, Measured | null>();

/** measure a logo once (same-origin image through the proxy, so the canvas is never tainted); null = could not */
function measure(url: string): Promise<Measured | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const nw = img.naturalWidth, nh = img.naturalHeight;
        const N = 48;
        const w = nw >= nh ? N : Math.max(1, Math.round((N * nw) / nh));
        const h = nh > nw ? N : Math.max(1, Math.round((N * nh) / nw));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) return resolve(null);
        g.drawImage(img, 0, 0, w, h);
        const gr = logoBackdrop(analyzeRgba(g.getImageData(0, 0, w, h).data, w, h));
        resolve({ w: nw, h: nh, bg: gr.bg, bg2: gr.bg2 });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** the ground of a logo nobody has measured: the guide's neutral dark surface */
const NEUTRAL = logoBackdrop({ luminance: null, hue: null });

const dprNow = () => (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

export function ChannelLogo({ image, seed, meta, w = 240, className = '' }: { image: ImageRef; seed: string; /** the channel's logoW / logoH / logoBg / logoBg2 */ meta?: LogoFields; w?: number; className?: string }) {
  void seed;
  const url = image.kind === 'url' ? imageUrl(image) : undefined;
  const known = !!meta?.logoBg && !!meta?.logoBg2;
  const [m, setM] = useState<Measured | null | undefined>(() => (url ? measured.get(url) : undefined));
  // a guide has hundreds of channels: a logo is fetched only once its tile is near the screen
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<boolean>(() => (!!url && measured.has(url)) || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !box.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: '700px 400px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [near]);
  useEffect(() => {
    // the BFF already sent the ground: no per-tile work at all
    if (known || !url || !near) return;
    const hit = measured.get(url);
    if (hit !== undefined) return setM(hit);
    let live = true;
    void measure(url).then((r) => {
      measured.set(url, r);
      if (live) setM(r);
    });
    return () => {
      live = false;
    };
  }, [url, near, known]);
  const bg = known ? meta!.logoBg! : (m?.bg ?? NEUTRAL.bg);
  const bg2 = known ? meta!.logoBg2! : (m?.bg2 ?? NEUTRAL.bg2);
  // never larger than natural pixels / DPR in either direction (object-fit: contain keeps the aspect inside that box)
  const cap = image.kind === 'url' ? displayCap(known ? meta!.logoW : m?.w, known ? meta!.logoH : m?.h, dprNow()) : null;
  const style: Record<string, string> = { background: groundCss(bg, bg2) };
  if (cap) {
    style['--lw'] = `${cap.maxW}px`;
    style['--lh'] = `${cap.maxH}px`;
  }
  return (
    <div ref={box} className={`chlogo ${className}`} style={style}>
      {near ? <Art image={image} w={w} /> : null}
    </div>
  );
}

/** the logo fields of a channel, for <ChannelLogo meta=…> */
export const logoMetaOf = (c: LogoFields): LogoFields => ({ logoW: c.logoW, logoH: c.logoH, logoBg: c.logoBg, logoBg2: c.logoBg2 });
