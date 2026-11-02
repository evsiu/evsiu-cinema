// A channel's mark on its own ground: the whole logo (never cropped), centred on a fill taken from the logo's own edge colour — the way
// movie tiles carry a full-bleed still — so a square CNN icon, a wide wordmark and a transparent white-on-nothing PNG all read as a finished tile.
import { useEffect, useRef, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { hash, imageUrl } from '../art/procedural';
import { Art } from './art';
import '../styles/channel-logo.css';

const cache = new Map<string, string>();
/** logos whose mark barely differs from their own ground (red ESPN3 on red): a contrast-stretched copy, as a data URL */
const boosted = new Map<string, { src: string; fill: string }>();

/** stretch the logo's 3rd–97th luminance percentile over the full range when its tones are too close to read; undefined = fine as is */
function boostFlat(img: HTMLImageElement): { src: string; fill: string } | undefined {
  const W = 240;
  const h = Math.max(1, Math.round((W * (img.naturalHeight || 1)) / (img.naturalWidth || 1)));
  const c = document.createElement('canvas');
  c.width = W;
  c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return undefined;
  g.drawImage(img, 0, 0, W, h);
  const im = g.getImageData(0, 0, W, h);
  const d = im.data;
  const lum: number[] = [];
  for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 200) lum.push(0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!);
  if (lum.length < 200) return undefined; // a transparent mark: the ground is chosen around it already
  lum.sort((a, b) => a - b);
  const lo = lum[Math.floor(lum.length * 0.03)]!;
  const hi = lum[Math.floor(lum.length * 0.97)]!;
  if (hi - lo >= 70) return undefined; // enough tone range to read
  const k = 200 / Math.max(8, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 10) continue;
    const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
    const t = Math.min(255, Math.max(0, (l - lo) * k + 28)); // target luminance
    const f = l > 1 ? t / l : 1;
    d[i] = Math.min(255, d[i]! * f);
    d[i + 1] = Math.min(255, d[i + 1]! * f);
    d[i + 2] = Math.min(255, d[i + 2]! * f);
  }
  g.putImageData(im, 0, 0);
  const e = g.getImageData(1, 1, 1, 1).data;
  return { src: c.toDataURL('image/png'), fill: `rgb(${e[0]} ${e[1]} ${e[2]})` };
}

/** a pleasant dark ground from the channel's name when the logo can't be sampled (cross-origin, transparent, not loaded) */
function fallbackFill(seed: string): string {
  const h = hash(seed) % 360;
  return `linear-gradient(135deg, hsl(${h} 38% 24%), hsl(${(h + 28) % 360} 42% 12%))`;
}

/** a ground that sets a mark of this average colour off: dark and tinted with the mark's own hue, light for dark marks, graphite for white ones */
function groundFor(r: number, g: number, b: number): string {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  const sat = mx === 0 ? 0 : (mx - mn) / mx;
  if (sat < 0.2) return lum > 120 ? 'linear-gradient(135deg, #272b36, #11141b)' : 'linear-gradient(135deg, #f3f5f9, #d3d9e4)';
  let h = 0;
  const dl = mx - mn;
  if (mx === r) h = ((g - b) / dl) % 6;
  else if (mx === g) h = (b - r) / dl + 2;
  else h = (r - g) / dl + 4;
  h = Math.round(((h * 60) + 360) % 360);
  // a very dark coloured mark needs a light ground; anything else a deep ground in its own hue family
  if (lum < 70) return `linear-gradient(135deg, hsl(${h} 30% 90%), hsl(${h} 28% 78%))`;
  return `linear-gradient(135deg, hsl(${h} 16% 17%), hsl(${h} 20% 8%))`;
}

/** the average colour of the image's outer ring, if it is opaque enough to be a ground (else undefined) */
function edgeFill(url: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const b2 = boostFlat(img);
        if (b2) boosted.set(url, b2);
        const N = 16;
        const c = document.createElement('canvas');
        c.width = N;
        c.height = N;
        const g = c.getContext('2d', { willReadFrequently: true });
        if (!g) return resolve(undefined);
        g.drawImage(img, 0, 0, N, N);
        const d = g.getImageData(0, 0, N, N).data;
        let r = 0, gr = 0, b = 0, a = 0, n = 0;
        for (let y = 0; y < N; y++) {
          for (let x = 0; x < N; x++) {
            if (x !== 0 && y !== 0 && x !== N - 1 && y !== N - 1) continue;
            const i = (y * N + x) * 4;
            r += d[i]! * d[i + 3]!;
            gr += d[i + 1]! * d[i + 3]!;
            b += d[i + 2]! * d[i + 3]!;
            a += d[i + 3]!;
            n++;
          }
        }
        // mostly transparent edge: a white-on-nothing mark has no ground of its own
        if (!a || a / n < 140) {
          // a mark with no ground of its own: choose one that makes sense for ITS colour (red CNN → deep warm charcoal, not a random purple),
          // light for a dark mark, dark for a white one
          let mr = 0, mg = 0, mb = 0, mn = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i + 3]! > 128) { mr += d[i]!; mg += d[i + 1]!; mb += d[i + 2]!; mn++; }
          if (mn < 4) return resolve(undefined);
          return resolve(groundFor(mr / mn, mg / mn, mb / mn));
        }
        resolve(`rgb(${Math.round(r / a)} ${Math.round(gr / a)} ${Math.round(b / a)})`);
      } catch {
        resolve(undefined); // tainted canvas
      }
    };
    img.onerror = () => resolve(undefined);
    img.src = url;
  });
}

export function ChannelLogo({ image, seed, w = 240, className = '' }: { image: ImageRef; seed: string; w?: number; className?: string }) {
  const url = image.kind === 'url' ? imageUrl(image) : undefined;
  const [fill, setFill] = useState<string | undefined>(() => (url ? cache.get(url) : undefined));
  const [, bump] = useState(0);
  // a guide has hundreds of channels: a logo is fetched only once its tile is near the screen (1400 logo requests per page open before)
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<boolean>(() => !!url && cache.has(url) || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !box.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { setNear(true); io.disconnect(); } }, { rootMargin: '700px 400px' });
    io.observe(box.current);
    return () => io.disconnect();
  }, [near]);
  useEffect(() => {
    if (!url || !near) return setFill(url ? cache.get(url) : undefined);
    const hit = cache.get(url);
    if (hit) return setFill(hit);
    let live = true;
    void edgeFill(url).then((f) => {
      if (f) cache.set(url, f);
      if (live) { setFill(f); bump((n) => n + 1); }
    });
    return () => {
      live = false;
    };
  }, [url, near]);
  const flat = url ? boosted.get(url) : undefined;
  return (
    <div ref={box} className={`chlogo ${className}`} style={{ background: flat ? flat.fill : (fill ?? fallbackFill(seed)) }}>
      {!near ? null : flat ? <img src={flat.src} alt="" className="art chlogo-boost" draggable={false} /> : <Art image={image} w={w} />}
    </div>
  );
}
