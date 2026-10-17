// Artwork: procedural SVG (mock) or proxied images (live) at the exact display width, with a BlurHash placeholder,
// lazy loading and a global cap on concurrent image downloads so a TV's network/decoder isn't flooded.
import { useEffect, useRef, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { imageUrl } from '../art/procedural';
import { currentCaps } from '../quality/detect';

const MAX_CONCURRENT = 6;
let active = 0;
const queue: (() => void)[] = [];
function acquire(start: () => void): () => void {
  let released = false;
  let started = false;
  const run = () => {
    started = true;
    active++;
    start();
  };
  if (active < MAX_CONCURRENT) run();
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
async function blurhashUrl(hash: string): Promise<string | undefined> {
  const hit = hashCache.get(hash);
  if (hit) return hit;
  try {
    const { decode } = await import('blurhash');
    const px = decode(hash, 32, 32);
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const ctx = c.getContext('2d')!;
    const img = ctx.createImageData(32, 32);
    img.data.set(px);
    ctx.putImageData(img, 0, 0);
    const url = c.toDataURL();
    hashCache.set(hash, url);
    return url;
  } catch {
    return undefined;
  }
}

/**
 * Width hint (CSS px) → `w` query on BFF image URLs, scaled by DPR. Samsung TVs ask for WebP explicitly: their
 * Chromium 85-based engine has no AVIF decoder even if a server would offer it.
 */
export function sizedUrl(url: string, w?: number): string {
  if (!url.includes('/api/img?')) return url;
  const tv = currentCaps().cls === 'tizen' ? '&f=webp' : '';
  if (!w) return url + tv;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  return `${url}&w=${Math.round(w * dpr)}${tv}`;
}

export function Art({ image, alt = '', className = '', eager, w }: { image?: ImageRef; alt?: string; className?: string; eager?: boolean; w?: number }) {
  const [failed, setFailed] = useState(false);
  const raw = imageUrl(image);
  const remote = !!raw && image?.kind === 'url';
  const [src, setSrc] = useState<string | undefined>(remote && !eager ? undefined : raw && sizedUrl(raw, w));
  const [loaded, setLoaded] = useState(!remote);
  const [ph, setPh] = useState<string | undefined>();
  const release = useRef<() => void>();

  useEffect(() => {
    if (!raw || !remote) {
      setSrc(raw);
      return;
    }
    setLoaded(false);
    if (image?.kind === 'url' && image.blurhash) void blurhashUrl(image.blurhash).then(setPh);
    if (eager) {
      setSrc(sizedUrl(raw, w));
      return;
    }
    release.current = acquire(() => setSrc(sizedUrl(raw, w)));
    return () => release.current?.();
  }, [raw]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!raw || failed) return <div className={`art art-empty ${className}`} aria-hidden="true" />;
  const done = () => {
    setLoaded(true);
    release.current?.();
  };
  return (
    <img
      className={`art ${className}${loaded ? '' : ' art-loading'}`}
      src={src}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      style={ph && !loaded ? { backgroundImage: `url(${ph})`, backgroundSize: 'cover' } : undefined}
      onLoad={done}
      onError={() => {
        done();
        setFailed(true);
      }}
    />
  );
}
