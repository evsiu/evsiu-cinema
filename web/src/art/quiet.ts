// A measurement of the line needs the line to itself. Pressing Play leaves the title page's full-size backdrop loading (a browser finishes
// a picture whose page is gone) while the player asks for its own: with both running, a 12 Mbps line measured 4 (26 Dec 2026) and the film
// was sent at a third of what the line carries.

import { holdApart, stopApart } from './apart';

/** pictures whose page was left while they were still loading */
const left = new Set<HTMLImageElement>();

const playing = (): boolean => typeof location !== 'undefined' && /^\/play\//.test(location.pathname);

export function noteLeft(im: HTMLImageElement | null): void {
  if (!im || im.isConnected || im.complete || !im.getAttribute('src')) return;
  left.add(im);
  const gone = () => void left.delete(im);
  im.addEventListener('load', gone, { once: true });
  im.addEventListener('error', gone, { once: true });
  if (playing()) freeTheLine();
}
/** the same for a picture that loads in its own frame (art/apart.ts) */
export function noteLeftApart(): void {
  if (playing()) freeTheLine();
}

/** the page that opens on Play draws the title's backdrop too: it is up well within this */
const SAME_ART_MS = 1500;
let freeing = false;
/** Play was pressed: the line belongs to the film now, so what the pages before it still had loading stops (28 Dec 2026: 5 MB of pictures came in
 *  while a film was being fetched over a 4.5 Mbps line). The title's own backdrop goes on when the screen that opened shows it */
function freeTheLine(): void {
  if (freeing) return;
  freeing = true;
  const stop = (backdrop: boolean) => {
    for (const im of [...left]) {
      if (!backdrop && im.closest('.title-backdrop')) continue;
      const src = im.getAttribute('src');
      if (Array.from(document.images).some((x) => x.getAttribute('src') === src)) continue;
      left.delete(im);
      im.removeAttribute('src');
    }
    stopApart(backdrop);
  };
  // (after this commit: every picture of the page that went has been noted by then)
  setTimeout(() => {
    freeing = false;
    stop(false);
  });
  setTimeout(() => playing() && stop(true), SAME_ART_MS);
}

/** Stops every picture that is still loading, and those the page puts up before the answer is called (the player draws its own backdrop
 *  when the title's details arrive, which can be in the middle of a measurement). The answer starts those still on the page again; nobody
 *  waits for the others. */
export function quietPictures(): () => void {
  for (const im of left) im.removeAttribute('src');
  left.clear();
  const goOn = holdApart();
  const held = new Map<HTMLImageElement, string>();
  const hold = () => {
    for (const im of Array.from(document.images)) {
      const src = im.getAttribute('src');
      if (!src || im.complete || /^(data|blob):/.test(src)) continue;
      held.set(im, src);
      im.removeAttribute('src');
    }
  };
  hold();
  const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(hold) : undefined;
  mo?.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  return () => {
    mo?.disconnect();
    goOn();
    held.forEach((src, im) => {
      if (im.isConnected && !im.getAttribute('src')) im.setAttribute('src', src);
    });
  };
}
