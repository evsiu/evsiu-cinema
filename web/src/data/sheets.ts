// Pages got ready ahead of a press bring their stylesheets along. A browser that takes a new stylesheet in works out the style of everything on
// screen again and starts its drawings over, though nothing on the page uses it: 0.2 s without a picture in the Zidoo's engine at 4K, some
// twenty times in the first half minute after a start (28 Dec 2026). So a sheet that is only fetched ahead is marked for print, which touches
// nothing, and all of them count from the moment a page or a part of one needs its own: once, together with the page change itself.
//
// Every stylesheet that comes with a part of the app goes through vite's preload helper; web/vite.config.ts askAgain() makes it call `__css`.
let quiet = false;
let asleep = false;

const wake = (link: HTMLLinkElement) => {
  // (through the sheet, not the attribute: Firefox fetches a sheet again when the attribute changes, and the page would stand there without it)
  const media = link.sheet?.media;
  if (media && media.mediaText !== 'all') media.mediaText = 'all';
};

/** `load` starts fetching parts of the app nobody has opened: their stylesheets stay out of the page on screen */
export function quietly<T>(load: () => T): T {
  quiet = true;
  try {
    return load();
  } finally {
    quiet = false;
  }
}

/** something that was fetched ahead is about to be drawn */
export function wakeSheets(): void {
  if (!asleep) return;
  asleep = false;
  document.querySelectorAll<HTMLLinkElement>('link[media="print"]').forEach((link) => {
    wake(link);
    link.addEventListener('load', () => wake(link)); // still on its way
  });
}

/** from vite's helper: with a link that is about to be added, or without one when a part that has stylesheets is asked for */
(globalThis as { __css?: (link?: HTMLLinkElement) => void }).__css = (link) => {
  if (!quiet) return link ? undefined : wakeSheets();
  if (link?.rel === 'stylesheet') (link.media = 'print'), (asleep = true);
};
