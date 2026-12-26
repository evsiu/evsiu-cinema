// Poster → title page: a FLIP zoom done by hand (View Transitions don't exist on Chromium 85). A copy of the poster
// is laid over its own rect, then scaled (uniformly, covering the viewport where the title backdrop will be) and faded
// over 380 ms while the title page renders underneath. Glass-lite / reduced motion: no ghost, just the page crossfade.
import { arrowsPressed, doesFocusableExist, getCurrentFocusKey, setFocus, setRestoring } from './spatial';
import { positionRemembered } from './restore';

const reduce = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

/** the card the last title was opened from: focus returns to it on Back (and the reverse zoom lands on it) */
let last: { key: string; src?: string } | null = null;

export function flipFrom(card: HTMLElement | null): void {
  if (!card) return;
  const art = card.querySelector('.fx-tilt, .card-art') as HTMLElement | null;
  const img = art?.querySelector('img') as HTMLImageElement | null;
  const key = card.getAttribute('data-fk') ?? card.querySelector('[data-fk]')?.getAttribute('data-fk');
  last = key ? { key, src: img?.currentSrc || undefined } : null;
  if (reduce?.matches || document.documentElement.classList.contains('glass-lite')) return;
  if (!art || !img?.currentSrc) return;
  const r = art.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const ghost = document.createElement('div');
  ghost.className = 'flip-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
  const copy = document.createElement('img');
  copy.src = img.currentSrc;
  copy.alt = '';
  ghost.appendChild(copy);
  document.body.appendChild(ghost);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const s = Math.max(vw / r.width, vh / r.height);
  const tx = (vw - r.width * s) / 2 - r.left;
  const ty = (vh - r.height * s) / 2 - r.top;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      ghost.classList.add('go');
      ghost.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`;
    }),
  );
  setTimeout(() => ghost.remove(), 520);
}

/**
 * Back from a title page: the reverse zoom — a full-screen copy of the poster shrinks into its card (380 ms), then
 * fades. Runs once the previous page has re-rendered and restored focus to that card; skipped if the card isn't on
 * screen any more, on glass-lite and with reduced motion.
 */
/** Back from a title page will zoom its poster back into the card (that zoom is the transition: no cross-fade, nav/pageFade.ts) */
export function zoomBackPending(): boolean {
  return !!last?.src && !reduce?.matches && !document.documentElement.classList.contains('glass-lite');
}

/** returns true when there is a card to return to (the caller then leaves the scroll position to the focus move) */
export function flipBack(): boolean {
  const want = last;
  last = null;
  if (!want) return false;
  const animate = !reduce?.matches && !document.documentElement.classList.contains('glass-lite') && !!want.src;
  const t0 = Date.now();
  const k0 = arrowsPressed();
  let held = 0;
  // (when the whole position is being put back, nav/restore.ts holds the page's own first focus off, for as long as that takes)
  const block = (key: string | null, restored?: string | null) => { if (!positionRemembered()) setRestoring(key, restored); };
  block(want.key);
  // the restore window ends after 1.2 s at most (the card never appeared: the page's own initial focus applies)
  const giveUp = setTimeout(() => block(null), 1200);
  let ended = false;
  const end = (restored: string | null) => {
    if (ended) return;
    ended = true;
    clearTimeout(giveUp);
    block(null, restored);
  };
  const find = (): void => {
    // the user is already moving: their focus wins over the restore (and there is nothing to zoom back into)
    if (arrowsPressed() !== k0) return end(getCurrentFocusKey());
    // focus goes back to the card it was opened from, which scrolls it into view like any focus move; the page's own
    // initial focus (polled every 50 ms) may land after ours, so keep reclaiming it until it has held for 3 checks
    if (getCurrentFocusKey() === want.key) held++;
    else if (!positionRemembered() && doesFocusableExist(want.key)) { // (nav/restore.ts finds the card itself: it may sit elsewhere in its row by now)
      setFocus(want.key);
      held = 0;
      // back to where the card was at once (Apple TV restores the position, it doesn't scroll there)
      const el = document.querySelector(`[data-fk="${want.key.replace(/["\\]/g, '')}"]`);
      const row = el?.closest('[data-row]') ?? el;
      if (row) {
        const top = row.getBoundingClientRect().top;
        if (top < window.innerHeight * 0.12 || top > window.innerHeight * 0.8) window.scrollTo({ top: Math.max(0, window.scrollY + top - window.innerHeight * 0.3), behavior: 'auto' });
      }
    }
    if (held >= 3) end(want.key);
    if (!animate || held < 3) {
      if ((held < 3 || animate) && Date.now() - t0 < 900) setTimeout(find, 50);
      return;
    }
    const card = document.querySelector(`[data-fk="${want.key.replace(/["\\]/g, '')}"]`);
    const art = card?.querySelector('.fx-tilt, .card-art') as HTMLElement | null;
    const r = art?.getBoundingClientRect();
    // wait (≤ 1.2 s) for the previous page to re-render and scroll back to the card
    if (!art || !r || !r.width || !r.height || r.bottom < 0 || r.top > window.innerHeight) {
      if (Date.now() - t0 < 1200) setTimeout(find, 50);
      return;
    }
    zoomBack(r, want.src!);
  };
  setTimeout(find, 60);
  return true;
}

function zoomBack(r: DOMRect, src: string): void {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const s = Math.max(vw / r.width, vh / r.height);
  const tx = (vw - r.width * s) / 2 - r.left;
  const ty = (vh - r.height * s) / 2 - r.top;
  const ghost = document.createElement('div');
  ghost.className = 'flip-ghost back';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;transition:none;transform:translate(${tx}px, ${ty}px) scale(${s})`;
  const copy = document.createElement('img');
  copy.src = src;
  copy.alt = '';
  ghost.appendChild(copy);
  document.body.appendChild(ghost);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      ghost.style.transition = '';
      ghost.style.transform = 'none';
      ghost.classList.add('go');
    }),
  );
  setTimeout(() => ghost.remove(), 720);
}
