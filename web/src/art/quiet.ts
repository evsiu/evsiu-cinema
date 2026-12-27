// A measurement of the line needs the line to itself. Pressing Play leaves the title page's full-size backdrop loading (a browser finishes
// a picture whose page is gone) while the player asks for its own: with both running, a 12 Mbps line measured 4 (26 Dec 2026) and the film
// was sent at a third of what the line carries.

/** pictures whose page was left while they were still loading */
const left = new Set<HTMLImageElement>();

export function noteLeft(im: HTMLImageElement | null): void {
  if (!im || im.isConnected || im.complete || !im.getAttribute('src')) return;
  left.add(im);
  const gone = () => void left.delete(im);
  im.addEventListener('load', gone, { once: true });
  im.addEventListener('error', gone, { once: true });
}

/** Stops every picture that is still loading, and those the page puts up before the answer is called (the player draws its own backdrop
 *  when the title's details arrive, which can be in the middle of a measurement). The answer starts those still on the page again; nobody
 *  waits for the others. */
export function quietPictures(): () => void {
  for (const im of left) im.removeAttribute('src');
  left.clear();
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
    held.forEach((src, im) => {
      if (im.isConnected && !im.getAttribute('src')) im.setAttribute('src', src);
    });
  };
}
