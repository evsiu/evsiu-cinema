// A channel's mark on its own ground: the whole logo (never cropped), centred on a fill taken from the logo's own edge colour — the way
// movie tiles carry a full-bleed still — so a square CNN icon, a wide wordmark and a transparent white-on-nothing PNG all read as a finished tile.
import { useEffect, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { hash, imageUrl } from '../art/procedural';
import { Art } from './art';

const cache = new Map<string, string>();

/** a pleasant dark ground from the channel's name when the logo can't be sampled (cross-origin, transparent, not loaded) */
function fallbackFill(seed: string): string {
  const h = hash(seed) % 360;
  return `linear-gradient(135deg, hsl(${h} 38% 24%), hsl(${(h + 28) % 360} 42% 12%))`;
}

/** the average colour of the image's outer ring, if it is opaque enough to be a ground (else undefined) */
function edgeFill(url: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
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
        if (!a || a / n < 140) return resolve(undefined);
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
  useEffect(() => {
    if (!url) return setFill(undefined);
    const hit = cache.get(url);
    if (hit) return setFill(hit);
    let live = true;
    void edgeFill(url).then((f) => {
      if (f) cache.set(url, f);
      if (live) setFill(f);
    });
    return () => {
      live = false;
    };
  }, [url]);
  return (
    <div className={`chlogo ${className}`} style={{ background: fill ?? fallbackFill(seed) }}>
      <Art image={image} w={w} />
    </div>
  );
}
