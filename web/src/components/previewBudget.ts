// The browser side of the tile-preview policy (shared/live/previewDevice.ts is the pure part): reads what this device can do, keeps ONE decoder
// budget for every surface on the page (Live strip, Watch stage, time rail), and remembers which tiles failed. See docs/live-previews.md.
import { useCallback, useEffect, useRef, useState } from 'react';
import { arbitrateSlots, previewPolicy, type PreviewEnv, type PreviewPolicy, type SlotRequest } from '../../../shared/live/previewDevice';
import { useApp } from '../app/context';
import { RETRY_AFTER_MS } from './livePreviewPlan';

type Nav = Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };

/** what this device is, right now (cheap: read when a policy is asked for) */
export function readPreviewEnv(autoplayOff = false): PreviewEnv {
  const n = (typeof navigator !== 'undefined' ? navigator : {}) as Nav;
  const w = (typeof window !== 'undefined' ? window : {}) as unknown as { MediaSource?: unknown; ManagedMediaSource?: unknown };
  const d = typeof document !== 'undefined' ? document : undefined;
  let nativeHls = false;
  try {
    nativeHls = !!d?.createElement('video').canPlayType('application/vnd.apple.mpegurl');
  } catch {
    /* no media element */
  }
  const mq = (q: string) => typeof matchMedia !== 'undefined' && matchMedia(q).matches;
  return {
    ua: n.userAgent ?? '',
    tvLayout: !!d?.documentElement.classList.contains('layout-tv'),
    narrow: mq('(max-width: 760px)'),
    touch: (n.maxTouchPoints ?? 0) > 0,
    mse: w.MediaSource !== undefined,
    managedMse: w.ManagedMediaSource !== undefined,
    nativeHls,
    deviceMemory: n.deviceMemory,
    cores: n.hardwareConcurrency,
    saveData: !!n.connection?.saveData,
    reducedMotion: mq('(prefers-reduced-motion: reduce)'),
    autoplayOff,
    mainPlayer: d?.documentElement.hasAttribute('data-mini-player') ? 'mini' : 'none',
    autoplayBlocked,
  };
}

// ---------- shared state (module level: one budget per page) ----------
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());
let autoplayBlocked = false;
/** a muted play() was refused (iOS Low Power Mode, a strict policy): every tile keeps its still for the rest of the session */
export function noteAutoplayBlocked(): void {
  if (autoplayBlocked) return;
  autoplayBlocked = true;
  emit();
}
/** tests */
export function resetPreviewBudget(): void {
  autoplayBlocked = false;
  owners.clear();
  emit();
}

interface Owner extends SlotRequest { budget: number }
const owners = new Map<string, Owner>();
let seq = 0;

function grantsNow(): Record<string, string[]> {
  const reqs = [...owners.values()];
  // the budget is the page's: the smallest one asked for (every surface reads the same policy, so they agree)
  const budget = reqs.length ? Math.min(...reqs.map((r) => r.budget)) : 0;
  return arbitrateSlots(reqs, budget);
}

/** the current policy; re-read when the mini player docks / closes, a play is refused, or the setting changes */
export function usePreviewPolicy(): PreviewPolicy {
  const { settings } = useApp();
  const off = settings.autoplayPreviews === false;
  const [policy, setPolicy] = useState<PreviewPolicy>(() => previewPolicy(readPreviewEnv(off)));
  useEffect(() => {
    const read = () =>
      setPolicy((cur) => {
        const next = previewPolicy(readPreviewEnv(off));
        return JSON.stringify(next) === JSON.stringify(cur) ? cur : next;
      });
    read();
    listeners.add(read);
    let mo: MutationObserver | undefined;
    if (typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(read);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mini-player', 'class'] });
    }
    window.addEventListener('resize', read);
    return () => {
      listeners.delete(read);
      mo?.disconnect();
      window.removeEventListener('resize', read);
    };
  }, [off]);
  return policy;
}

/** false while the tab is hidden: previews stop at once and come back */
export function useDocVisible(): boolean {
  const [v, setV] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const f = () => setV(!document.hidden);
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);
  return v;
}

/**
 * This surface's share of the page-wide budget. `wanted` is what it would like to play (already limited to on-screen tiles, best first);
 * the result is the subset that may play now. `bump()` marks the surface as the one the person is on (focus / hover / touch): it is served first.
 */
export function usePreviewGrant(owner: string, wanted: string[], budget: number): { granted: string[]; bump: () => void } {
  const [granted, setGranted] = useState<string[]>([]);
  const key = wanted.join(',');
  const me = useRef<Owner>();
  if (!me.current) me.current = { owner, ids: [], touch: 0, order: ++seq, budget };
  useEffect(() => {
    const o = me.current!;
    o.ids = key ? key.split(',') : [];
    o.budget = budget;
    owners.set(owner, o);
    emit();
    return () => {
      if (owners.get(owner) === o) owners.delete(owner);
      emit();
    };
  }, [owner, key, budget]);
  useEffect(() => {
    const pull = () => {
      const g = grantsNow()[owner] ?? [];
      setGranted((cur) => (cur.join(',') === g.join(',') ? cur : g));
    };
    pull();
    listeners.add(pull);
    return () => void listeners.delete(pull);
  }, [owner]);
  const bump = useCallback(() => {
    const o = me.current!;
    const t = Date.now();
    if (t - o.touch < 150) return;
    o.touch = t;
    emit();
  }, []);
  return { granted, bump };
}

/** tiles whose preview failed lately: skipped for RETRY_AFTER_MS, then tried again (the person can still open the channel) */
export function usePreviewFailures(): { failed: ReadonlySet<string>; fail: (id: string) => void } {
  const [at, setAt] = useState<Record<string, number>>({});
  useEffect(() => {
    const next = Math.min(...Object.values(at).map((t) => t + RETRY_AFTER_MS), Infinity);
    if (next === Infinity) return;
    const t = setTimeout(() => setAt((m) => ({ ...m })), Math.max(50, next - Date.now()));
    return () => clearTimeout(t);
  }, [at]);
  const fail = useCallback((id: string) => setAt((m) => ({ ...m, [id]: Date.now() })), []);
  const failed = new Set(Object.keys(at).filter((id) => Date.now() - at[id]! < RETRY_AFTER_MS));
  return { failed, fail };
}
