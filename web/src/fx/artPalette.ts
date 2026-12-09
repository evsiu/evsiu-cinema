// Palette from the title art on screen: a 24x24 sample of the (same-origin) image, cached by URL. Any failure (cross-origin,
// decode error, no canvas) quietly leaves the default palette in place; the loader never waits for this.
import { analyseRgba, loaderPalette, type ArtAnalysis } from './loaderPalette';

const cache = new Map<string, string[] | null>();
const pending = new Map<string, Promise<string[] | null>>();
const analyses = new Map<string, ArtAnalysis>();

/** the art's colour analysis (hue, brightness), once paletteFor has read it */
export function cachedAnalysis(url: string | undefined): ArtAnalysis | null {
  return (url && analyses.get(url)) || null;
}
export function analysisFor(url: string): Promise<ArtAnalysis | null> {
  return paletteFor(url).then(() => analyses.get(url) ?? null);
}

export function paletteFor(url: string): Promise<string[] | null> {
  if (cache.has(url)) return Promise.resolve(cache.get(url) ?? null);
  const had = pending.get(url);
  if (had) return had;
  const p = new Promise<string[] | null>((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 24;
          c.height = 24;
          const x = c.getContext('2d');
          if (!x) return resolve(null);
          x.drawImage(img, 0, 0, 24, 24);
          const a = analyseRgba(x.getImageData(0, 0, 24, 24).data);
          analyses.set(url, a);
          resolve(loaderPalette(a));
        } catch {
          resolve(null); // tainted canvas
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    } catch {
      resolve(null);
    }
  }).then((v) => {
    cache.set(url, v);
    pending.delete(url);
    return v;
  });
  pending.set(url, p);
  return p;
}

export function cachedPalette(url: string | undefined): string[] | null {
  return (url && cache.get(url)) || null;
}
