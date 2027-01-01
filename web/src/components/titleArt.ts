// Batch 9: the title page's backdrop is the biggest picture of the page (1920 px on a TV) and the page was waiting for it after Enter.
// A focus dwell on a card (data/prefetch.ts dwellPrefetch, 300 ms) already fetches the title's data; this fetches its backdrop too,
// at the width class the title page itself will ask for (art/sizes.ts measureWidth on a full-bleed `.title-backdrop`), in idle time:
// queue priority 3 (behind everything on screen and just ahead), one picture at a time (a newer dwell replaces a queued one), never
// while the page is being flung past, never on a portrait phone (its backdrop is cropped and sized by height) or a metered link.
import type { TitleSummary } from '../../../shared/types';
import { constrainedNetwork } from '../app/netinfo';
import { linkSampler } from '../data/link';
import { imageQueue, scrollGate } from '../art/loader';
import { artRaw, measureWidth, sizedUrl } from './art';
import { HEAVY_W, titleArtWidth, titleLogoWidth, warmPicture } from '../art/reveal';

const seen = new Set<string>();
let queued: (() => void) | undefined;

export function prefetchTitleArt(t: TitleSummary | undefined): string | undefined {
  if (!t || typeof document === 'undefined') return undefined;
  if (window.innerHeight > window.innerWidth || constrainedNetwork()) return undefined;
  if (scrollGate.fast || imageQueue.isHeld) return undefined;
  const raw = artRaw(t.backdrop);
  if (!raw || !raw.includes('/api/img?')) return undefined; // procedural art is drawn locally
  const probe = document.createElement('div');
  probe.className = 'title-backdrop';
  const url = sizedUrl(raw, measureWidth(probe));
  if (seen.has(url)) return url;
  queued?.();
  const free = imageQueue.request(
    () => {
      seen.add(url);
      if (seen.size > 120) seen.delete(seen.values().next().value as string);
      const im = new Image();
      im.decoding = 'async';
      im.onload = im.onerror = () => free();
      im.src = url;
    },
    3,
    0,
  );
  queued = free;
  return url;
}

/** a title's card went down: its page's big picture starts now, decoded, so the page opens with it (`light`: only one that is no burden) */
export function pressTitleArt(t: TitleSummary | undefined, light = false): void {
  const raw = t && typeof document !== 'undefined' ? artRaw(t.backdrop) : undefined;
  if (!raw || !raw.includes('/api/img?')) return;
  const w = titleArtWidth() ?? (window.innerHeight > window.innerWidth ? undefined : measureWidth(Object.assign(document.createElement('div'), { className: 'title-backdrop' })));
  if (w && !(light && w > HEAVY_W)) void warmPicture(sizedUrl(raw, w));
}

/** a title's logo, fetched and decoded at the width the title page measured for logos (art/reveal.ts): the page then shows its backdrop and
 *  logo in one frame. Card summaries mostly have no logo, so the dwell calls this with the title's details. Not while flung past. */
export function prefetchTitleLogo(t: { logo?: TitleSummary['logo'] } | undefined): void {
  if (!t || typeof document === 'undefined' || scrollGate.fast || constrainedNetwork()) return;
  const logo = artRaw(t.logo);
  if (!logo || !logo.includes('/api/img?')) return;
  // (a device that has not opened a title yet doesn't know the width: on a slow line the page asks itself, at the right one, instead of a guess twice as big going first)
  const w = titleLogoWidth() ?? (linkSampler.slow ? 0 : measureWidth(null, 600));
  if (w) warmPicture(sizedUrl(logo, w));
}
