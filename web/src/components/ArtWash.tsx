// A soft wash of the artwork's own colour behind a hero (two blobs, painted once, static: allowed on TV). The colour comes from the same
// 12x6 sample the ambient glow uses (components/ambient.ts), computed once per image and cached; until it is known (or if the image
// cannot be read back) nothing is drawn, so there is never a wrong-coloured flash.
import { useEffect, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { imageUrl } from '../art/procedural';
import { paletteOf } from './ambient';

const cache = new Map<string, string | null>();

/** "hsl(12 50% 30%)" -> "r, g, b" (a CSS rgba() triplet) */
export function hslToRgbTriplet(hsl: string): string | null {
  const m = /hsl\(\s*([\d.]+)[ ,]+([\d.]+)%[ ,]+([\d.]+)%/.exec(hsl);
  if (!m) return null;
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255)).join(', ');
}

export function ArtWash({ image }: { image: ImageRef | undefined }) {
  const src = imageUrl(image);
  const [rgb, setRgb] = useState<string | null>(src ? (cache.get(src) ?? null) : null);
  useEffect(() => {
    if (!src) return setRgb(null);
    if (cache.has(src)) return setRgb(cache.get(src) ?? null);
    let live = true;
    const run = () =>
      void paletteOf(src).then((p) => {
        const v = p ? hslToRgbTriplet(p[1]) : null;
        cache.set(src, v);
        if (live) setRgb(v);
      });
    // at idle: a weak TV paints the page first
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    if (ric) ric(run, { timeout: 1500 });
    else setTimeout(run, 200);
    return () => {
      live = false;
    };
  }, [src]);
  if (!rgb) return null;
  return <div className="fx-wash on" aria-hidden="true" style={{ ['--wash' as string]: rgb }} />;
}
