// D-pad / arrow-key navigation on top of @noriginmedia/norigin-spatial-navigation.
import {
  FocusContext, init, setFocus, getCurrentFocusKey, doesFocusableExist, useFocusable, type UseFocusableConfig,
} from '@noriginmedia/norigin-spatial-navigation';
import React, { createElement, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { focusKick } from './focusfx';

let inited = false;
export function initSpatialNav(): void {
  if (inited) return;
  inited = true;
  // DOM focus (for screen readers / TV accessibility services) is moved by Focusable right after the frame that shows
  // the new focus ring, not inside the key handler: element.focus() there forced a synchronous React flush + style
  // recalc before the frame (≈ 7 ms of the 4×-throttled key→paint p95).
  init({ shouldFocusDOMNode: false, throttle: 0, throttleKeypresses: false, useGetBoundingClientRect: true });
  // Show focus rings only once a remote/keyboard is used; pointer/touch hides them again.
  const html = document.documentElement;
  const isTV = /Tizen|Web0S|SMART-TV|SmartTV|AFT|BRAVIA/i.test(navigator.userAgent);
  if (isTV) html.classList.add('kbd', 'tv');
  window.addEventListener('keydown', (e) => {
    if (e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === 'Tab') html.classList.add('kbd');
  }, true);
  window.addEventListener('pointerdown', () => !isTV && html.classList.remove('kbd'), true);
}

export { setFocus, getCurrentFocusKey, doesFocusableExist };

/** Keep the focused element visible TV-style: horizontal rows scroll to keep the card off the edge; the page keeps the row near the upper third. */
const reduceMotion = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const gutters = new WeakMap<HTMLElement, number>();

export function revealFocused(el: HTMLElement | null): void {
  if (!el) return;
  const behavior: ScrollBehavior = reduceMotion?.matches ? 'auto' : 'smooth';
  const track = el.closest('.row-track') as HTMLElement | null;
  if (track) {
    let gutter = gutters.get(track);
    if (gutter === undefined) gutters.set(track, (gutter = parseFloat(getComputedStyle(track).paddingLeft) || 32));
    const left = el.offsetLeft - gutter;
    if (el.offsetLeft - track.scrollLeft < gutter || el.offsetLeft + el.offsetWidth - track.scrollLeft > track.clientWidth - gutter) {
      track.scrollTo({ left: Math.max(0, left), behavior });
    }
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
      if (token === domFocusToken && el?.isConnected && document.activeElement !== el) el.focus({ preventScroll: true });
    }, 0),
  );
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
let previousKey: string | null = null;
export const previousFocusKey = () => previousKey;

export function Focusable({ as = 'button', focusKey, className = '', style, children, onEnter, onFocused, onArrow, label, disabled, testId, focusable = true, title, role, selected, onKeyDown, onPointerMove, onPointerLeave, extraProps }: FocusableProps) {
  const { ref, focused, focusKey: realKey } = useFocusable({
    focusKey,
    focusable: focusable && !disabled,
    onEnterPress: () => onEnter?.(),
    onArrowPress: onArrow,
    onFocus: () => {
      if (currentKey !== realKey) {
        previousKey = currentKey;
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
      className: `focusable ${className}${focused ? ' is-focused' : ''}`,
      style,
      onClick: disabled ? undefined : onEnter,
      'aria-label': label,
      'data-testid': testId,
      'data-focused': focused ? 'true' : undefined,
      'data-fk': realKey,
      disabled: as === 'button' ? disabled : undefined,
      type: as === 'button' ? 'button' : undefined,
      tabIndex: as === 'button' ? undefined : -1,
      title,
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
export function FocusSection({ focusKey, className, children, boundary, style, as = 'div', row, top, testId, ariaLabel }: {
  focusKey?: string;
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
  const { ref, focusKey: key } = useFocusable({ focusKey, trackChildren: true, saveLastFocusedChild: true, isFocusBoundary: boundary, focusable: true });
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

export function pushBack(fn: BackFn): () => void {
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
