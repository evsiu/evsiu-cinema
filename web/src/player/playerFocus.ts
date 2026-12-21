// The DOM side of the player's key state machine (playerKeys.ts is the pure half): where the cursor is, and whether the bar has a row
// above / below it. Read once per key press, before the press is acted on.
import { getCurrentFocusKey, nextFocusKey } from '../nav/spatial';
import type { KeyEnv, Menu, PKey, Zone } from './playerKeys';

/** the part of the player the cursor is in (the focused element, or none when it is gone / outside the player) */
export function focusZone(root: HTMLElement | null): Zone {
  if (document.querySelector('.modal')) return 'modal';
  // the volume slider holding the browser's focus (a click on it, Tab) owns its arrows even when the D-pad cursor is elsewhere
  const dom = document.activeElement as HTMLElement | null;
  if (dom && root?.contains(dom) && dom.closest('.vol-track-wrap')) return 'vol';
  const el = document.querySelector<HTMLElement>('[data-focused="true"]');
  if (!el || !root || !root.contains(el)) return 'none';
  if (el.closest('.vol-track-wrap')) return 'vol';
  if (el.closest('.vp-strip')) return 'strip';
  if (el.closest('.vp-panel')) return 'panel';
  if (el.closest('.vp-more-row')) return 'more';
  if (el.closest('.vp-skip-wrap, .vp-next')) return 'card';
  if (el.closest('.vp-scrub-row')) return 'scrub';
  if (el.closest('.live-bar')) return 'live';
  if (el.closest('.vp-buttons')) return 'btns';
  return 'other';
}

export function readKeyEnv(root: HTMLElement | null, kind: PKey, base: { shown: boolean; live: boolean; held: boolean }): KeyEnv {
  const menu: Menu = root?.querySelector('.vp-strip') ? 'strip' : root?.querySelector('.vp-panel') ? 'panel' : root?.querySelector('.vp-more-row') ? 'more' : 'none';
  const zone = focusZone(root);
  const cur = getCurrentFocusKey();
  const vertical = kind === 'up' || kind === 'down';
  // (a read-only question: nextFocusKey never builds a row)
  const atTop = vertical && !!cur && zone !== 'none' ? nextFocusKey(cur, 'up') === null : false;
  const atBottom = vertical && !!cur && zone !== 'none' ? nextFocusKey(cur, 'down') === null : false;
  return { ...base, menu, zone, atTop, atBottom };
}

/** a key pressed while typing in a text box (the watch party's chat, its GIF search): it belongs to the box. The remote's own media
 *  keys still reach the player */
export function isTypingKey(e: KeyboardEvent): boolean {
  if (/^(Media|Channel)/.test(e.key ?? '')) return false;
  const t = e.target;
  if (t instanceof HTMLInputElement) return !['range', 'checkbox', 'radio', 'button', 'submit'].includes(t.type);
  return t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable);
}
