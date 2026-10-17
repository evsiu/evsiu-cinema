// Round 9: library avatars rendered locally (lazy chunk; no network at runtime) — DiceBear (CC0 styles) and Boring
// Avatars (MIT). "<style>:<seed>" → an SVG data URL, deterministic, cached in memory and in localStorage so later starts
// paint the avatar before this chunk loads.
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createAvatar, type Style } from '@dicebear/core';
import BoringAvatar from 'boring-avatars';

// each DiceBear style is its own chunk (Notionists alone is ~0.4 MB of drawing parts): drawing one avatar loads one style
const styles: Record<string, () => Promise<Style<object>>> = {
  'dicebear-notionists': () => import('@dicebear/notionists') as unknown as Promise<Style<object>>,
  'dicebear-lorelei': () => import('@dicebear/lorelei') as unknown as Promise<Style<object>>,
  'dicebear-glass': () => import('@dicebear/glass') as unknown as Promise<Style<object>>,
  'dicebear-shapes': () => import('@dicebear/shapes') as unknown as Promise<Style<object>>,
};

/** Taliesin palette (tokens.css): sand, seal, media, wood, ok, wait — and the night ink for contrast */
const TALIESIN = ['db8675', '4da6b5', 'b16456', '9da073', 'e3b270', 'efe9e0'];
const BG = ['efe9e0', 'e5ded4', 'db8675', '95afb7', 'e3b270', '9da073'];

export async function renderLibraryAvatar(id: string): Promise<string> {
  const [style, seed] = id.split(':');
  if (style.startsWith('boring-')) {
    const div = document.createElement('div');
    const root = createRoot(div);
    flushSync(() => root.render(createElement(BoringAvatar, { name: seed, variant: style === 'boring-marble' ? 'marble' : 'bauhaus', colors: TALIESIN.map((c) => `#${c}`), size: 128, square: true })));
    const svg = div.innerHTML;
    root.unmount();
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
  const mod = await (styles[style] ?? styles['dicebear-shapes'])();
  const opts =
    style === 'dicebear-glass'
      ? { seed, size: 128, backgroundColor: TALIESIN }
      : style === 'dicebear-shapes'
        ? { seed, size: 128, backgroundColor: ['0e0f14', '1b1c23', '24252d'], shape1Color: TALIESIN, shape2Color: TALIESIN, shape3Color: TALIESIN }
        : { seed, size: 128, backgroundColor: BG, backgroundType: ['solid'] };
  return createAvatar(mod, opts as object).toDataUri();
}

