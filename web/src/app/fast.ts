// Fast mode (Settings > Appearance, 1 Jan 2027): this device does only what the page needs. Everything that moves, glows, blurs, plays by itself or is
// fetched for its looks is left out, and every wait that exists only to make a change look smooth is skipped.
// It wins over Motion, Glass effects, Autoplay previews and Seasonal decorations while it is on and never changes what they are set to, so turning it off
// brings the device back exactly as it was. Kept on this device, like the layout: a slow bedroom TV can be fast while the phone stays pretty.
//
// The switch itself is a leaf (no imports from the app): app/fx.ts, app/glass.ts, art/sizes.ts, nav/pageFade.ts ... ask fastMode().
import { useSyncExternalStore } from 'react';
import { load, save } from '../data/store';

/** ?fast=1 / ?fast=0 for this visit (tests, comparing the two) */
function param(): boolean | null {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('fast');
    return q === '1' ? true : q === '0' ? false : null;
  } catch {
    return null;
  }
}

let on: boolean | undefined;
const subs = new Set<() => void>();

/** Fast mode is on (this device) */
export function fastMode(): boolean {
  return (on ??= param() ?? load<unknown>('fast', false) === true);
}

/** html.fast; called once at start, before the glass and the motion are decided. Its style sheet is fetched only by a device that uses it */
export function applyFast(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('fast', fastMode());
  if (fastMode()) void import('../styles/fast.css').catch(() => undefined);
}

/** the caller applies the glass again afterwards (app/glass.ts refreshGlass), which the motion follows */
export function setFast(next: boolean): void {
  on = next;
  save('fast', next);
  applyFast();
  subs.forEach((f) => f());
}

/** for a component that looks different in Fast mode */
export function useFast(): boolean {
  return useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), fastMode, fastMode);
}

/** how a scroll the app starts itself should move: at once with Motion off (so in Fast mode) or when the system asks for less motion */
export function scrollHow(): ScrollBehavior {
  const fx = typeof document !== 'undefined' ? document.documentElement.dataset.fx : undefined;
  if (fx === 'off') return 'auto';
  return fx !== 'full' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}
