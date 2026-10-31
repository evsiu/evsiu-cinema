// Artwork: procedural SVG (mock) or proxied images (live) at the exact display width, with a BlurHash placeholder,
// lazy loading and a global cap on concurrent image downloads so a TV's network/decoder isn't flooded.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { hash, imageUrl } from '../art/procedural';
import { currentCaps } from '../quality/detect';
import { measureWidth } from '../art/sizes';

const MAX_CONCURRENT = 6;
let active = 0;
const queue: (() => void)[] = [];
/** a download slot; `urgent` (on screen now) jumps the queue ahead of the look-ahead images */
function acquire(start: () => void, urgent = false): () => void {
  let released = false;
  let started = false;
  const run = () => {
    started = true;
    active++;
    start();
  };
  if (active < MAX_CONCURRENT) run();
  else if (urgent) queue.unshift(run);
  else queue.push(run);
  return () => {
    if (released) return;
    released = true;
    if (!started) {
      const i = queue.indexOf(run);
      if (i >= 0) queue.splice(i, 1);
      return;
    }
    active--;
    queue.shift()?.();
  };
}

const hashCache = new Map<string, string>();
/** glass-block look (Settings → Glass-block look, default on): the placeholder is a coarse 8 × 12 mosaic drawn as hard blocks (image-rendering: pixelated, styles/glassblock.css) instead of a soft 32 × 32 blur */
const mosaicOn = () => typeof document !== 'undefined' && document.documentElement.dataset.gb !== 'off';
async function blurhashUrl(hash: string): Promise<string | undefined> {
  const mosaic = mosaicOn();
  const key = mosaic ? `${hash}#m` : hash;
  const hit = hashCache.get(key);
  if (hit) return hit;
  try {
    const { decode } = await import('blurhash');
    const w = mosaic ? 8 : 32;
    const h = mosaic ? 12 : 32;
    const px = decode(hash, w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    img.data.set(px);
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL();
    hashCache.set(key, url);
    return url;
  } catch {
    return undefined;
  }
}

/**
 * The proxied URL at an exact width class (art/sizes.ts) and, on Samsung TVs, WebP explicitly: their Chromium
 * 85-based engine has no AVIF decoder even if a server would offer it. `w` is in device pixels already.
 */
export function sizedUrl(url: string, w?: number): string {
  if (!url.includes('/api/img?')) return url;
  const tv = currentCaps().cls === 'tizen' ? '&f=webp' : '';
  if (!w) return url + tv;
  return `${url}&w=${w}${tv}`;
}

export { measureWidth };

/** how long an image may take before it is retried once (cache-busted), then replaced by procedural art */
const IMAGE_TIMEOUT_MS = 6000;

type Fallback = Extract<ImageRef, { kind: 'proc' }>['variant'] | 'text' | 'none';

/**
 * Artwork. Remote images (round 9, after "most images never loaded" on a live show page):
 *  - loading is driven by our own IntersectionObserver, with the row's horizontal scroller as the root and a margin
 *    ahead of the scroll direction — the old native `loading=lazy` + download queue let off-screen images hold all 6
 *    slots without ever loading, so everything queued behind them stayed on its BlurHash forever;
 *  - on-screen images jump the queue; eager art (hero, backdrops, logos) goes first with fetchpriority=high;
 *  - an image that errors or hasn't loaded after 6 s is retried once with a cache-busting parameter, then replaced by
 *    procedural art (or the alt text for logos) — never a blank or stuck placeholder;
 *  - the BlurHash shows while it loads; the request width is measured (never a small image upscaled).
 */
export function Art({ image, alt = '', className = '', eager, w, fb = 'still' }: { image?: ImageRef; alt?: string; className?: string; eager?: boolean; w?: number; fb?: Fallback }) {
  const raw = imageUrl(image);
  const remote = !!raw && image?.kind === 'url';
  const [src, setSrc] = useState<string | undefined>(remote ? undefined : raw);
  const [loaded, setLoaded] = useState(!remote);
  const [failed, setFailed] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [resolving, setResolving] = useState(false);
  const [ph, setPh] = useState<string | undefined>(() => (remote && image?.kind === 'url' && image.blurhash ? hashCache.get(mosaicOn() ? `${image.blurhash}#m` : image.blurhash) : undefined));
  const release = useRef<() => void>();
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const el = useRef<HTMLImageElement>(null);

  const start = (url: string) => {
    clearTimeout(timer.current);
    setSrc(url);
    timer.current = setTimeout(() => fail(), IMAGE_TIMEOUT_MS);
  };
  const fail = () => {
    clearTimeout(timer.current);
    if (!raw) return;
    if (attempt.current === 0) {
      attempt.current = 1;
      // once more, past any cached failure (proxy / CDN / browser)
      const u = sizedUrl(raw, measureWidth(el.current, w));
      start(`${u}${u.includes('?') ? '&' : '?'}r=${Date.now() % 100000}`);
      return;
    }
    release.current?.();
    setFailed(true);
  };

  // eager art (heroes, backdrops, logos) is measured and requested before the first paint
  useLayoutEffect(() => {
    if (!raw || !remote || !eager) return;
    attempt.current = 0;
    setFailed(false);
    setLoaded(false);
    start(sizedUrl(raw, measureWidth(el.current, w)));
  }, [raw]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!raw || !remote) {
      setSrc(raw);
      setFailed(false);
      return;
    }
    if (image?.kind === 'url' && image.blurhash && !ph) void blurhashUrl(image.blurhash).then(setPh);
    if (eager) return () => clearTimeout(timer.current);
    attempt.current = 0;
    setFailed(false);
    setLoaded(false);
    const img = el.current;
    let io: IntersectionObserver | null = null;
    const go = (urgent: boolean) => {
      io?.disconnect();
      release.current = acquire(() => start(sizedUrl(raw, measureWidth(el.current, w))), urgent);
    };
    if (!img || typeof IntersectionObserver === 'undefined') go(true);
    else {
      // the row's own scroller is the root: horizontally off-screen cards load one screen ahead, not never
      const root = img.closest('.row-track, [data-scroll]') as HTMLElement | null;
      io = new IntersectionObserver(
        (es) => {
          const e = es[es.length - 1];
          if (!e.isIntersecting) return;
          const r = e.boundingClientRect;
          go(r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight);
        },
        { root, rootMargin: root ? '0px 100% 0px 50%' : '50% 0px 50% 0px' },
      );
      io.observe(img);
    }
    return () => {
      io?.disconnect();
      clearTimeout(timer.current);
      release.current?.();
    };
  }, [raw, epoch]); // eslint-disable-line react-hooks/exhaustive-deps

  // TV layouts: a Fire Stick's WebView renderer is killed ("webpage crashed") when decoded images pile up as you scroll.
  // Once art is more than ~3 screens away it gives its decoded bitmap back (src removed) and reloads from cache on return.
  const tvLayout = typeof document !== 'undefined' && document.documentElement.classList.contains('layout-tv');
  useEffect(() => {
    if (!tvLayout || !remote || eager || !loaded || typeof IntersectionObserver === 'undefined') return;
    const img = el.current;
    if (!img) return;
    const root = img.closest('.row-track, [data-scroll]') as HTMLElement | null;
    const io = new IntersectionObserver(
      (es) => {
        const e = es[es.length - 1];
        if (e.isIntersecting) return;
        io.disconnect();
        setSrc(undefined);
        setLoaded(false);
        setEpoch((n) => n + 1);
      },
      { root, rootMargin: root ? '0px 300% 0px 200%' : '200% 0px 200% 0px' },
    );
    io.observe(img);
    return () => io.disconnect();
  }, [loaded, tvLayout, remote, eager, raw]);

  // a person without a photo: their own procedural portrait (seeded by the name), never an empty circle
  if (!raw && fb === 'person' && alt) return <Art image={{ kind: 'proc', seed: alt, label: alt, variant: 'person' }} alt={alt} className={className} />;
  if (!raw || (failed && fb === 'none')) return <div className={`art art-empty ${className}`} aria-hidden="true" />;
  if (failed && fb === 'text') return <span className={`art art-text ${className}`}>{alt}</span>;
  if (failed) return <Art image={{ kind: 'proc', seed: String(hash(raw)), label: alt, variant: fb as Exclude<Fallback, 'text' | 'none'> }} alt={alt} className={className} />;
  const done = () => {
    clearTimeout(timer.current);
    setLoaded(true);
    release.current?.();
    // the mosaic stays underneath while the real image steps in (4 steps, 420 ms; none with reduced motion)
    if (ph && mosaicOn() && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setResolving(true);
      setTimeout(() => setResolving(false), 520);
    }
  };
  return (
    <img
      ref={el}
      className={`art ${className}${loaded ? '' : ' art-loading'}${resolving ? ' art-resolve' : ''}`}
      src={src}
      alt={alt}
      decoding="async"
      draggable={false}
      {...({ fetchpriority: eager ? 'high' : 'auto' } as Record<string, string>)}
      style={ph && (!loaded || resolving) ? { backgroundImage: `url(${ph})`, backgroundSize: 'cover' } : undefined}
      onLoad={src ? done : undefined}
      onError={src ? fail : undefined}
    />
  );
}
