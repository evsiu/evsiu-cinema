// The page backdrop behind rows: crossfades (600 ms) to the focused title's backdrop, blurred and darkened under a
// Midnight scrim, debounced 250 ms so moving quickly along a row doesn't thrash it. A small rendition of the image is
// used (it's blurred anyway): cheap to decode on a TV. Glass-lite skips the blur filter and leans on the scrim.
import { useEffect, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { Art } from './ui';

let timer: ReturnType<typeof setTimeout> | undefined;
let current: ImageRef | undefined;
const subs = new Set<(img: ImageRef | undefined) => void>();

/** small variants: TMDB size segment / BFF image width — the backdrop is blurred, so 300 px wide is plenty */
export function smallVariant(img: ImageRef | undefined): ImageRef | undefined {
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

export function PageBackdrop() {
  const [layers, setLayers] = useState<{ a?: ImageRef; b?: ImageRef; top: 'a' | 'b' }>({ top: 'a' });
  useEffect(() => {
    const f = (img: ImageRef | undefined) => setLayers((l) => (l.top === 'a' ? { ...l, b: smallVariant(img), top: 'b' } : { ...l, a: smallVariant(img), top: 'a' }));
    subs.add(f);
    return () => void subs.delete(f);
  }, []);
  return (
    <div className="page-backdrop" aria-hidden="true" data-testid="page-backdrop">
      <div className={`pb-layer${layers.top === 'a' ? ' on' : ''}`}>{layers.a && <Art image={layers.a} eager w={320} />}</div>
      <div className={`pb-layer${layers.top === 'b' ? ' on' : ''}`}>{layers.b && <Art image={layers.b} eager w={320} />}</div>
      <div className="pb-scrim" />
    </div>
  );
}
