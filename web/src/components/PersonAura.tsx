// The person page's background: a soft, static glow in the colours of the person's OWN photo (three blobs from the same 12x6
// sample the ambient glow uses), not any one title's art. Plain gradients, no blur or backdrop-filter, so it costs nothing on TV.
// It fades in once the colours are known (never a wrong-coloured flash); with no photo, or one that can't be read back, it shows
// the app's neutral default glow, so the page never sits on flat black.
import { useEffect, useState } from 'react';
import type { ImageRef } from '../../../shared/types';
import { imageUrl } from '../art/procedural';
import { AMBIENT_DEFAULT, paletteOf } from './ambient';
import { hslToRgbTriplet } from './ArtWash';

type Trio = [string, string, string];
const cache = new Map<string, Trio | null>();

const toTrio = (p: [string, string, string]): Trio | null => {
  const t = p.map((c) => (c.startsWith('#') ? hexToTriplet(c) : hslToRgbTriplet(c)));
  return t.every(Boolean) ? (t as Trio) : null;
};
function hexToTriplet(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(', ');
}
const DEFAULT = toTrio(AMBIENT_DEFAULT)!;

export function PersonAura({ photo }: { photo: ImageRef | undefined }) {
  const src = photo?.kind === 'url' ? imageUrl(photo) : undefined;
  // undefined = still reading the photo (draw nothing yet); null = use the default glow
  const [trio, setTrio] = useState<Trio | null | undefined>(!src ? null : cache.has(src) ? cache.get(src) : undefined);
  useEffect(() => {
    if (!src) return setTrio(null);
    if (cache.has(src)) return setTrio(cache.get(src));
    setTrio(undefined);
    let live = true;
    const run = () =>
      void paletteOf(src).then((p) => {
        const v = p ? toTrio(p) : null;
        cache.set(src, v);
        if (live) setTrio(v);
      });
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback;
    if (ric) ric(run, { timeout: 1200 });
    else setTimeout(run, 150);
    return () => {
      live = false;
    };
  }, [src]);
  const [a, b, c] = trio ?? DEFAULT;
  return (
    <div
      className={`psn-aura${trio === undefined ? '' : ' on'}${trio ? ' own' : ''}`}
      aria-hidden="true"
      data-testid="person-aura"
      style={{ ['--au-a' as string]: a, ['--au-b' as string]: b, ['--au-c' as string]: c }}
    />
  );
}
