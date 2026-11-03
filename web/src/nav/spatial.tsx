// D-pad / arrow-key navigation on top of @noriginmedia/norigin-spatial-navigation.
import {
  FocusContext, init, setFocus, getCurrentFocusKey, doesFocusableExist, useFocusable, type UseFocusableConfig,
} from '@noriginmedia/norigin-spatial-navigation';
import React, { createElement, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { focusKick } from './focusfx';
import { inputIsTouch, railRevealLeft } from './railReveal';

let inited = false;
export function initSpatialNav(): void {
  if (inited) return;
  inited = true;
  // DOM focus (for screen readers / TV accessibility services) is moved by Focusable right after the frame that shows
  // the new focus ring, not inside the key handler: element.focus() there forced a synchronous React flush + style
  // recalc before the frame (≈ 7 ms of the 4×-throttled key→paint p95).
  init({
    shouldFocusDOMNode: false, throttle: 0, throttleKeypresses: false, useGetBoundingClientRect: true,
    // round 10 (TV audit): measure every focusable at its layout size around its on-screen centre. The focused
    // element's own scale (1.06–1.10) made its rectangle overlap its neighbour, which then wasn't "to the right" any
    // more: Right from Get never reached Play, "H" on the search keyboard was unreachable.
    layoutAdapter: { measureLayout: async (component: { node: HTMLElement }) => ({ ...layoutRect(component.node), node: component.node }) } as never,
  });
  // Held ↑/↓ moves one row per press that has landed. The engine measures layouts asynchronously, so a press that arrives before the
  // previous one has moved focus is worked out from the old row: rows were skipped, or with the next row still unmounted focus ran
  // straight up to the top bar. A vertical press now waits for the focus to change (at most 280 ms), and key repeats in between are dropped.
  let vKey = '';
  let vAt = 0;
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const now = performance.now();
    const cur = getCurrentFocusKey();
    const settled = cur !== vKey || now - vAt > 280;
    if (!settled || (e.repeat && now - vAt < 55)) {
      if (e.repeat) { e.stopImmediatePropagation(); e.preventDefault(); return; }
      if (now - vAt < 55) { e.stopImmediatePropagation(); return; }
    }
    vKey = cur;
    vAt = now;
  }, true);
  // Show focus rings only once a remote/keyboard is used; pointer/touch hides them again.
  const html = document.documentElement;
  const isTV = /Tizen|Web0S|SMART-TV|SmartTV|AFT|BRAVIA|evsiuCinemaTV/i.test(navigator.userAgent);
  if (isTV) html.classList.add('kbd', 'tv');
  window.addEventListener('keydown', (e) => {
    if (e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === 'Tab') html.classList.add('kbd');
  }, true);
  window.addEventListener('pointerdown', () => !isTV && html.classList.remove('kbd'), true);
  // round 10 (TV audit): typing in a text field — OK / Enter submits its form, ←/→ move the caret — never reach the
  // D-pad engine (it listens on window). Before, OK in the password sheet re-pressed the profile tile behind it and
  // cleared the field, so a password profile couldn't sign in with a remote. ↑/↓ still leave the field.
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t || !(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) || t.type === 'checkbox' || t.type === 'radio' || t.type === 'range') return;
    if (e.key === 'Enter' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation();
  });
}

export { setFocus, getCurrentFocusKey, doesFocusableExist };

/** the element's untransformed size, centred where it is drawn (scale / lift on focus don't change what is beside it) */
function layoutRect(node: HTMLElement) {
  const r = node.getBoundingClientRect();
  const ow = node.offsetWidth;
  const oh = node.offsetHeight;
  // not scaled (or collapsed / not an HTMLElement box): exactly what is drawn — sub-pixel differences between the
  // layout and the drawn size must not move an edge (the off-screen sidebar ends exactly where the content starts)
  const scaled = r.width >= 1 && r.height >= 1 && ow > 0 && oh > 0 && (Math.abs(ow - r.width) > 1.5 || Math.abs(oh - r.height) > 1.5);
  const w = scaled ? ow : r.width;
  const h = scaled ? oh : r.height;
  const left = r.left + r.width / 2 - w / 2;
  const top = r.top + r.height / 2 - h / 2;
  return {
    x: left, y: top, width: w, height: h, left, top,
    get right() {
      return this.left + this.width;
    },
    get bottom() {
      return this.top + this.height;
    },
  };
}

/** Keep the focused element visible TV-style: horizontal rows scroll to keep the card off the edge; the page keeps the row near the upper third. */
const reduceMotion = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const gutters = new WeakMap<HTMLElement, number>();

function revealFocused(el: HTMLElement | null): void {
  if (!el) return;
  const behavior: ScrollBehavior = reduceMotion?.matches || document.documentElement.classList.contains('layout-tv') ? 'auto' : 'smooth';
  const track = el.closest('.row-track') as HTMLElement | null;
  if (track) {
    let gutter = gutters.get(track);
    if (gutter === undefined) gutters.set(track, (gutter = parseFloat(getComputedStyle(track).paddingLeft) || 32));
    const left = railRevealLeft({ offsetLeft: el.offsetLeft, offsetWidth: el.offsetWidth, scrollLeft: track.scrollLeft, clientWidth: track.clientWidth, gutter, byTouch: inputIsTouch() });
    if (left !== null) track.scrollTo({ left, behavior });
  }
  // a focus inside a sheet scrolls the sheet (never the page behind it): keep the focused control fully in view with a margin
  const sheet = el.closest('.modal') as HTMLElement | null;
  if (sheet && sheet.scrollHeight > sheet.clientHeight + 2) {
    const box = sheet.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const pad = 24;
    if (r.top < box.top + pad) sheet.scrollTo({ top: Math.max(0, sheet.scrollTop - (box.top + pad - r.top)), behavior });
    else if (r.bottom > box.bottom - pad) sheet.scrollTo({ top: sheet.scrollTop + (r.bottom - (box.bottom - pad)), behavior });
    return;
  }
  if (!document.documentElement.classList.contains('kbd')) return;
  const scroller = (el.closest('[data-scroll]') as HTMLElement | null) ?? null;
  const anchor = (el.closest('[data-row]') as HTMLElement | null) ?? el;
  const rect = anchor.getBoundingClientRect();
  if (anchor.hasAttribute('data-top')) {
    (scroller ?? window).scrollTo({ top: 0, behavior });
    return;
  }
  const vh = window.innerHeight;
  if (rect.top < vh * 0.12 || rect.bottom > vh * 0.92) {
    const target = (scroller ? scroller.scrollTop : window.scrollY) + rect.top - vh * 0.3;
    (scroller ?? window).scrollTo({ top: Math.max(0, target), behavior });
  }
}

let domFocusToken = 0;
function focusDomAfterPaint(el: HTMLElement | null): void {
  const token = ++domFocusToken;
  requestAnimationFrame(() =>
    setTimeout(() => {
      if (token !== domFocusToken || !el?.isConnected || document.activeElement === el) return;
      // round 10: a sheet's text field being typed in keeps the caret when the sheet puts the D-pad ring on its button
      const a = document.activeElement;
      // (nor does a late focus move for something behind the sheet take the caret out of it)
      if ((a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement) && a.closest('.modal') && (a.closest('.modal') === el.closest('.modal') || !el.closest('.modal'))) return;
      el.focus({ preventScroll: true });
    }, 0),
  );
}

/** what Enter (D-pad) and a click do: an `unavailable` control never runs its action, it runs `onBlocked` (the reason) instead */
export function activation(unavailable: string | undefined, onEnter?: () => void, onBlocked?: () => void): (() => void) | undefined {
  return unavailable ? onBlocked : onEnter;
}

type FocusableProps = {
  as?: 'button' | 'div' | 'a' | 'li';
  focusKey?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  onEnter?: () => void;
  onFocused?: () => void;
  onArrow?: UseFocusableConfig['onArrowPress'];
  label?: string;
  disabled?: boolean;
  /**
   * "Not available yet" (an unreleased title): the control stays focusable and readable on a TV / keyboard (unlike `disabled`, which
   * takes it out of the D-pad graph), looks greyed (.is-unavailable), says aria-disabled and never runs onEnter: Enter / click call
   * `onBlocked` instead (a toast with the reason), so a press is never a silent no-op. The value is the reason text.
   */
  unavailable?: string;
  onBlocked?: () => void;
  testId?: string;
  focusable?: boolean;
  title?: string;
  role?: string;
  selected?: boolean;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerLeave?: (e: React.PointerEvent) => void;
  /** extra DOM attributes (data-*) */
  extraProps?: Record<string, string | undefined>;
};

/** the focus key that had focus before the current one (the sidebar uses it to restore content focus) */
let currentKey: string | null = null;

export function Focusable({ as = 'button', focusKey, className = '', style, children, onEnter, onFocused, onArrow, label, disabled, unavailable, onBlocked, testId, focusable = true, title, role, selected, onKeyDown, onPointerMove, onPointerLeave, extraProps }: FocusableProps) {
  const { ref, focused, focusKey: realKey } = useFocusable({
    focusKey,
    focusable: focusable && !disabled,
    onEnterPress: () => activation(unavailable, onEnter, onBlocked)?.(),
    onArrowPress: onArrow,
    onFocus: () => {
      if (currentKey !== realKey) {
        currentKey = realKey;
      }
      revealFocused(ref.current as HTMLElement);
      focusKick(ref.current as HTMLElement);
      focusDomAfterPaint(ref.current as HTMLElement);
      onFocused?.();
    },
    accessibilityLabel: label,
  });
  return createElement(
    as,
    {
      ref,
      className: `focusable ${className}${focused ? ' is-focused' : ''}${unavailable ? ' is-unavailable' : ''}`,
      style,
      onClick: disabled ? undefined : activation(unavailable, onEnter, onBlocked),
      'aria-label': unavailable && label ? `${label}, ${unavailable}` : label,
      'aria-disabled': unavailable ? true : undefined,
      'data-testid': testId,
      'data-focused': focused ? 'true' : undefined,
      'data-fk': realKey,
      disabled: as === 'button' ? disabled : undefined,
      type: as === 'button' ? 'button' : undefined,
      tabIndex: as === 'button' ? undefined : -1,
      title: title ?? (unavailable || undefined),
      role,
      'aria-pressed': selected,
      onKeyDown,
      onPointerMove,
      onPointerLeave,
      ...extraProps,
    },
    children,
  );
}

/** A navigation region (row, tab bar, grid). Remembers its last focused child. */
export function FocusSection({ focusKey, className, children, boundary, style, as = 'div', row, top, testId, ariaLabel, focusable = true }: {
  focusKey?: string;
  /** false: the section (and so everything in it) is not a D-pad target (e.g. hidden in this layout) */
  focusable?: boolean;
  className?: string;
  children: ReactNode;
  boundary?: boolean;
  style?: CSSProperties;
  as?: 'div' | 'section' | 'nav' | 'header' | 'ul';
  row?: boolean;
  top?: boolean;
  testId?: string;
  ariaLabel?: string;
}) {
  const { ref, focusKey: key } = useFocusable({ focusKey, trackChildren: true, saveLastFocusedChild: true, isFocusBoundary: boundary, focusable });
  return (
    <FocusContext.Provider value={key}>
      {createElement(as, { ref, className, style, 'data-row': row ? '' : undefined, 'data-top': top ? '' : undefined, 'data-testid': testId, 'aria-label': ariaLabel }, children)}
    </FocusContext.Provider>
  );
}

/** Back from a title: the card focus is being restored to (nav/flip.ts). A page's initial focus stands down meanwhile,
 * or it would land after the restore and win (focus on the hero while the page shows the row). */
let restoringKey: string | null = null;
/** where focus ended up when the restore finished (the card, or wherever the user moved meanwhile) */
let restoredKey: string | null = null;
export function setRestoring(key: string | null, restored: string | null = null): void {
  restoringKey = key;
  restoredKey = key ? null : restored;
}

let arrowPresses = 0;
if (typeof window !== 'undefined') window.addEventListener('keydown', (e) => e.key.startsWith('Arrow') && arrowPresses++, { capture: true, passive: true });

/** Focus `key` once it exists (after async data renders) — unless the user has already moved the focus themselves
 * since the page asked (a remote press while the rows were still loading must not be undone by the initial focus). */
export function useInitialFocus(key: string | null, deps: unknown[] = []): void {
  const done = useRef(false);
  const presses = useRef(arrowPresses);
  useEffect(() => {
    done.current = false;
    presses.current = arrowPresses;
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!key || done.current) return;
    let tries = 0;
    // returns true when settled. Round 9: first try on the next task (after this commit's other effects — the Back
    // restore in App's Shell registers there), then every 50 ms; the old poll-only version always waited ≥ 50 ms
    const attempt = (): boolean => {
      tries++;
      if (restoringKey) return false; // wait for the restore to finish
      const cur = getCurrentFocusKey();
      if (arrowPresses !== presses.current && cur && doesFocusableExist(cur)) {
        done.current = true;
        return true;
      }
      if (restoredKey && cur === restoredKey && doesFocusableExist(cur)) {
        // focus was given back to where the user was: leave it there
        restoredKey = null;
        done.current = true;
        return true;
      }
      if (doesFocusableExist(key)) {
        setFocus(key);
        done.current = true;
        return true;
      }
      return tries > 40;
    };
    let t: ReturnType<typeof setInterval> | undefined;
    const first = setTimeout(() => {
      if (!attempt()) t = setInterval(() => attempt() && clearInterval(t), 50);
    }, 0);
    return () => (clearTimeout(first), clearInterval(t));
  });
}

// ---- Back key handling (Backspace / Escape / Tizen Return 10009 / webOS 461) ----
type BackFn = () => boolean | void;
const backStack: BackFn[] = [];

function pushBack(fn: BackFn): () => void {
  backStack.push(fn);
  return () => {
    const i = backStack.lastIndexOf(fn);
    if (i >= 0) backStack.splice(i, 1);
  };
}

export function useBackHandler(fn: BackFn, active = true): void {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!active) return;
    return pushBack(() => ref.current());
  }, [active]);
}

export function isBackKey(e: KeyboardEvent): boolean {
  if (e.key === 'Escape' || e.key === 'GoBack' || e.keyCode === 10009 || e.keyCode === 461) return true;
  if (e.key === 'Backspace') {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    return true;
  }
  return false;
}

/** Runs the top back handler; returns true when one consumed the event. */
export function runBackStack(): boolean {
  for (let i = backStack.length - 1; i >= 0; i--) {
    if (backStack[i]() !== false) return true;
  }
  return false;
}
