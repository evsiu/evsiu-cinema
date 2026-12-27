import { Icon } from './Icon';
import type { SwarmLoaderProps } from '../fx/SwarmLoader';
import { BASE_FX, FX_MIN_PX } from '../fx/prepareFx';
import { hueFill } from '../fx/loaderPalette';
import { createPortal } from 'react-dom';
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { availabilityLabel, isPlayable } from '../../../shared/availability';
import type { Availability } from '../../../shared/types';
import { comingBadge, isUnreleased, type UnreleasedInfo } from '../../../shared/release-gate';
import { useApp } from '../app/context';
import { preparingHere } from '../data/store';
import { friendlyError } from '../app/errors';
import { useSilent, whenServerAnswers } from '../app/reach';

export { friendlyError };
import { setToastAction, TOAST_KEY, toastActionKey, toastCameFrom } from '../nav/toastKey';
import { doesFocusableExist, Focusable, FocusSection, getCurrentFocusKey, recoverFocus, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { isTvLayout } from '../app/layout';
import { fadeSwap } from '../nav/pageFade';

export { Art } from './art';

/** Coonley ring: hairline tracks + 6px value arc (concentric, after the Coonley Playhouse windows). */
export function CoonleyRing({ progress, size = 56, steps, label }: { progress: number; size?: number; steps?: number; label?: string }) {
  const r1 = 44;
  const r2 = 32;
  const r3 = 20;
  const c1 = 2 * Math.PI * r1;
  const c2 = 2 * Math.PI * r2;
  const p = Math.max(0, Math.min(1, progress));
  const stepFrac = steps ? Math.min(1, Math.floor(p * steps) / steps) : p;
  return (
    <svg className="coonley" width={size} height={size} viewBox="0 0 100 100" role="img" aria-label={label ?? `Preparing ${Math.round(p * 100)}%`}>
      <circle cx="50" cy="50" r={r1} className="cr-track" />
      <circle cx="50" cy="50" r={r1} className="cr-value" strokeDasharray={`${c1 * p} ${c1}`} transform="rotate(-90 50 50)" />
      <circle cx="50" cy="50" r={r2} className="cr-track" />
      <circle cx="50" cy="50" r={r2} className="cr-value cr-thin" strokeDasharray={`${c2 * stepFrac} ${c2}`} transform="rotate(-90 50 50)" />
      <circle cx="50" cy="50" r={r3} className="cr-track" />
      <circle cx="50" cy="50" r={8} className="cr-core" />
    </svg>
  );
}

/** On demand is what most titles are, so it gets no mark: the yellow ring that sat on every poster and hero is gone (friend's notes,
 *  11 Dec 2026). The word still says it where words show (hero, title page); a poster shows nothing for it. */
const quietMark = (a: Availability, gated: boolean) => a.state === 'ondemand' && !gated;

/** true when a poster's corner should carry an availability mark at all (not for a plain On demand title) */
export const posterMarkShown = (t: { availability: Availability; unreleased?: UnreleasedInfo }) =>
  !quietMark(t.availability, t.availability.state !== 'ready' && t.availability.state !== 'partial' && isUnreleased({ unreleased: t.unreleased }));

/** what a card or page says about a title: the server's word, or "Getting ready" from the moment Play asked for it on this device (a list
 *  read before that still says On demand) */
export const shownAvailability = (t: { id: string; availability: Availability }): Availability =>
  !isPlayable(t.availability) && t.availability.state !== 'preparing' && preparingHere(t.id) ? { state: 'preparing', progress: 0.1 } : t.availability;

/** Availability is always mark + word, never colour alone (On demand, the default, is the one quiet exception: word only). */
export function AvailabilityMark({ a, long, compact, unreleased }: { a: Availability; long?: boolean; compact?: boolean; unreleased?: UnreleasedInfo }) {
  // a title that isn't out cannot be fetched: "Get" would be a lie, so the mark says when it comes ("Not released yet — Nov 20, 2026")
  const gated = a.state !== 'ready' && a.state !== 'partial' && isUnreleased({ unreleased });
  const label = gated ? (long ? unreleased!.label : comingBadge({ unreleased }) || 'Coming soon') : availabilityLabel(a);
  return (
    <span className={`avail avail-${a.state}${gated ? ' avail-unreleased' : ''}${compact ? ' compact' : ''}`} data-availability={a.state} data-unreleased={gated ? 'true' : undefined}>
      {a.state === 'preparing' ? (
        <CoonleyRing progress={a.progress ?? 0} size={compact ? 14 : 18} label={label} />
      ) : quietMark(a, gated) ? null : (
        <span className="avail-mark" aria-hidden="true" />
      )}
      <span className="avail-word">{label}</span>
    </span>
  );
}

export function Seal({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="seal" title={title}>
      {children}
    </span>
  );
}

export function Badge({ children, kind }: { children: ReactNode; kind?: 'outline' | 'solid' }) {
  return <span className={`badge ${kind ?? 'outline'}`}>{children}</span>;
}

/** `hue`: the title's own hue (fx/titleHue): the fill takes it (hints of colour, idea 3); without one the fill stays as it was */
export function ProgressBar({ value, className = '', hue = null }: { value: number; className?: string; hue?: number | null }) {
  return (
    <span className={`progress ${className}${hue != null ? ' hued' : ''}`} style={hue != null ? ({ ['--th' as string]: String(hue), ['--thc' as string]: hueFill(hue) } as CSSProperties) : undefined} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </span>
  );
}

/** the swarm loader's code is its own chunk (it only shows after SPINNER_DELAY_MS, and the 250 KB first-load budget is tight): fetched at
 *  startup once the first screen is up, so it is in memory long before any wait reaches the delay */
const loadSwarm = () => import('../fx/SwarmLoader');
const SwarmLoader = lazy(() => loadSwarm().then((m) => ({ default: m.SwarmLoader })));
if (typeof window !== 'undefined') {
  const warm = () => void loadSwarm().catch(() => {});
  if ('requestIdleCallback' in window) (window as Window & { requestIdleCallback: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback(warm, { timeout: 1500 });
  else setTimeout(warm, 600);
}

/** The site's ONE loader: the tightening swarm (fx/SwarmLoader). No frosted square; visible on any art. `progress` (0..1) is optional: leave it
 *  out and the swarm idles (breathes, never implies an end). See SwarmLoaderProps for ready / failed / stalled / art / taskKey. */
export function GlassLoader({ size = 48, fx, ...rest }: Omit<SwarmLoaderProps, 'size'> & { size?: number }) {
  const px = Math.round(size * 1.25);
  // loaders of 80 px and up get the livelier gradient (the fx chunk loads once); the small ones stay solid and unadorned.
  // until its chunk is in (only at the very first moments of a launch): the same box, empty, so nothing moves when it arrives
  const box = <span className={`meta-loader swarm-loader ml-run${rest.className ? ` ${rest.className}` : ''}`} role="status" aria-label={rest.label ?? 'Loading'} style={{ ['--ml' as string]: `${px}px` }} />;
  return (
    <Suspense fallback={box}>
      <SwarmLoader size={px} fx={fx ?? (px >= FX_MIN_PX ? BASE_FX : undefined)} {...rest} />
    </Suspense>
  );
}

/** A page wait shorter than this shows no loader at all (most in-app moves on a LAN finish in 150-450 ms: the swarm used to flash up for
 *  them and cost its canvas + renderer set-up on the busiest frames of the move). Longer waits show it, fading in. */
export const SPINNER_DELAY_MS = 260;
/** one wait often passes through several loaders (route Suspense -> the page's own data wait): they count as ONE wait, so the delay is
 *  not paid twice and a loader that was already showing carries on at once (never loader / nothing / loader) */
let waitStart = -Infinity;
let lastAlive = -Infinity;
let lastShown = false;
const HANDOFF_MS = 400;

export function Spinner({ label = 'Loading', overlay = false }: { label?: string; /** batch 9: drawn over the page instead of in its flow, so the page that replaces it does not push anything (route-level Suspense) */ overlay?: boolean }) {
  const [shown, setShown] = useState(() => {
    const now = performance.now();
    const chained = now - lastAlive < HANDOFF_MS;
    if (!chained) waitStart = now;
    return chained && (lastShown || now - waitStart >= SPINNER_DELAY_MS);
  });
  useEffect(() => {
    const alive = window.setInterval(() => (lastAlive = performance.now()), 100);
    lastAlive = performance.now();
    return () => {
      window.clearInterval(alive);
      lastAlive = performance.now();
    };
  }, []);
  useEffect(() => {
    lastShown = shown;
    if (shown) return;
    const t = window.setTimeout(() => setShown(true), Math.max(0, SPINNER_DELAY_MS - (performance.now() - waitStart)));
    return () => window.clearTimeout(t);
  }, [shown]);
  return (
    <div className={`${overlay ? 'spinner spinner-overlay' : 'spinner'}${shown ? ' spinner-shown' : ''}`} role="status" aria-label={label} aria-busy="true" data-testid="spinner">
      {shown && <GlassLoader size={48} label={label} />}
    </div>
  );
}

/**
 * The picture on an empty / error scene: one thin line glyph, nothing around it (no disc, no badge), like Apple's
 * "content unavailable" views (styles/fx.css .state-scene). Still on every device, so it costs nothing on Fire TV.
 */
const SCENES: Record<string, string> = {
  // arrow coming down onto a shelf
  downloads: '<path d="M32 9v31M19 28l13 13 13-13M13 53h38"/>',
  // plain magnifier
  search: '<circle cx="27" cy="27" r="16"/><path d="M39 39l14 14"/>',
  // four screens, the last one still free
  multiview: '<rect x="7" y="12" width="22" height="17" rx="4"/><rect x="35" y="12" width="22" height="17" rx="4"/><rect x="7" y="35" width="22" height="17" rx="4"/><rect x="35" y="35" width="22" height="17" rx="4" stroke-dasharray="3 4.5"/>',
  // a stack of titles (My List, grids)
  list: '<rect x="7" y="21" width="50" height="35" rx="6"/><path d="M13 14h38M19 7h26"/>',
  // cloud with a slash: the server did not answer
  error: '<path d="M21 49h25a10 10 0 0 0 2-19.8A15 15 0 0 0 21 24a12.5 12.5 0 0 0 0 25z"/><path d="M12 12l40 40"/>',
  // an empty tray
  empty: '<path d="M9 37l8-21a4 4 0 0 1 3.7-2.6h22.6A4 4 0 0 1 47 16l8 21v12a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4z"/><path d="M9 37h13a10 10 0 0 0 20 0h13"/>',
};
export function StateScene({ kind = 'empty' }: { kind?: keyof typeof SCENES | string }) {
  return <svg className="state-scene" aria-hidden="true" data-scene={kind} viewBox="0 0 64 64" dangerouslySetInnerHTML={{ __html: SCENES[kind] ?? SCENES.empty! }} />;
}

/** Back (history) and Home actions every dead-end state offers; the first action takes focus on arrival (TV). */
function StateActions({ prefix, primary }: { prefix: string; primary?: { label: string; onEnter: () => void; testId?: string } }) {
  const nav = useNavigate();
  const first = primary ? `${prefix}-primary` : `${prefix}-back`;
  useInitialFocus(first, [first]);
  const back = () => (window.history.length > 1 ? nav(-1) : nav('/'));
  return (
    <FocusSection focusKey={prefix} className="state-actions" row>
      {primary && (
        <Focusable className="btn btn-capsule btn-solid" focusKey={`${prefix}-primary`} onEnter={primary.onEnter} testId={primary.testId}>
          {primary.label}
        </Focusable>
      )}
      <Focusable className={`btn btn-pill${primary ? '' : ' btn-solid'}`} focusKey={`${prefix}-back`} onEnter={back} testId={`${prefix.toLowerCase()}-back`}>
        Back
      </Focusable>
      <Focusable className="btn btn-pill" focusKey={`${prefix}-home`} onEnter={() => nav('/')} testId={`${prefix.toLowerCase()}-home`}>
        Home
      </Focusable>
    </FocusSection>
  );
}

export function ErrorNote({ error, retry }: { error: Error; retry?: () => void }) {
  const { profile, setProfile, source } = useApp();
  const f = friendlyError(error, !!profile?.isKids);
  const canRetry = retry && f.kind !== 'blocked' && f.kind !== 'missing' && f.kind !== 'session';
  // round 10: a session that really ended (the inline sign-in was declined) still leads somewhere: Who's watching
  const session = f.kind === 'session' ? { label: 'Choose profile', onEnter: () => (source.logout(), setProfile(null)), testId: 'error-profiles' } : undefined;
  // the server was away and is back: the page loads by itself, nobody has to press Try again
  const silent = useSilent();
  const wasSilent = useRef(false);
  useEffect(() => {
    if (f.kind === 'offline') void whenServerAnswers();
  }, [f.kind]);
  useEffect(() => {
    if (wasSilent.current && !silent && canRetry) retry();
    wasSilent.current = silent;
  }, [silent]); // eslint-disable-line react-hooks/exhaustive-deps
  // said once as a small notice; the compact card below only keeps the way out (Try again / Back / Home)
  const { toast } = useApp();
  useEffect(() => {
    toast(f.title, 'err');
  }, [f.title]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`page state-page error-note compact state-${f.kind}`} role="alert" data-testid="error-note" data-error-kind={f.kind}>
      <h1 className="state-title">{f.title}</h1>
      <p className="state-body">{f.body}</p>
      <StateActions prefix="ERR" primary={session ?? (canRetry ? { label: 'Try again', onEnter: retry, testId: 'error-retry' } : undefined)} />
    </div>
  );
}

/** An empty page (nothing downloaded, nothing to show): a sentence, then actions that always lead somewhere. */
export function EmptyState({ title, body, primary, testId = 'empty-state', scene }: { title: string; body?: string; primary?: { label: string; onEnter: () => void; testId?: string }; testId?: string; scene?: string }) {
  return (
    <div className="state-page empty-state" data-testid={testId}>
      <StateScene kind={scene ?? 'empty'} />
      <h2 className="state-title">{title}</h2>
      {body && <p className="state-body">{body}</p>}
      <StateActions prefix="EMPTY" primary={primary} />
    </div>
  );
}

export function Modal({ open, onClose: close, children, title, className = '', focusKey = 'MODAL', preferred }: { open: boolean; onClose: () => void; children: ReactNode; title?: string; className?: string; focusKey?: string; /** the control the focus starts on (default: the first) */ preferred?: string }) {
  // a sheet rises in on its own (sheet-in); closing it (Back, the scrim, the X) fades it out over the page instead of cutting (nav/pageFade.ts)
  const onClose = () => fadeSwap(close);
  useBackHandler(() => {
    onClose();
  }, open);
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);
  // round 10 (TV audit): a sheet takes the D-pad focus when it opens (unless its own code already put focus inside),
  // and gives it back to where it was when it closes — the invite sheet used to leave focus on the page underneath
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const before = getCurrentFocusKey();
    const t = setTimeout(() => {
      const inside = box.current?.querySelector('[data-focused="true"]');
      if (!inside && box.current?.querySelector('[data-fk]')) {
        // a text field the sheet focused itself (password, name) keeps the caret; the D-pad ring goes to its buttons
        const typing = document.activeElement instanceof HTMLInputElement && box.current.contains(document.activeElement) ? document.activeElement : null;
        setFocus(preferred && doesFocusableExist(preferred) ? preferred : focusKey);
        if (typing) requestAnimationFrame(() => setTimeout(() => typing.isConnected && typing.focus({ preventScroll: true }), 30));
      }
    }, 60);
    return () => {
      clearTimeout(t);
      // closing: back to the control that opened it (if it is still there and nothing else took focus meanwhile)
      setTimeout(() => {
        if (before && document.querySelector(`[data-fk="${before}"]`) && !document.querySelector('[data-focused="true"]')) setFocus(before);
      }, 30);
    };
  }, [open, focusKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  // rendered at the body: inside the page it sat in the page's stacking context, so the tab bar / back button (z 50+, outside it) painted over the sheet
  return createPortal(
    <div className="modal-scrim" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <FocusSection focusKey={focusKey} boundary className={`modal glass glass-dark ${className}`}>
        <div onClick={(e) => e.stopPropagation()} ref={box}>
          <button type="button" className="modal-x" aria-label="Close" onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
          {title && <h2 className="modal-title">{title}</h2>}
          {children}
        </div>
      </FocusSection>
    </div>,
    document.body,
  );
}

/** a toast's action is a button a pointer can press; a remote has no pointer, so Menu runs the newest toast that has one (the toast says so on a TV).
 * It never takes the D-pad focus: a toast that grabbed focus would pull it off the page. */
/** leaving the toast: back to the control the highlight came from (or the first one on screen when that is gone) */
function leaveToast(): void {
  const back = toastCameFrom();
  if (back && doesFocusableExist(back)) setFocus(back);
  else recoverFocus();
}
function ToastButton({ label, run, tv }: { label: string; run: () => void; tv: boolean }) {
  // the toast went (its time was up, or it was pressed) with the highlight on it
  useEffect(() => () => void (getCurrentFocusKey() === TOAST_KEY && setTimeout(leaveToast, 0)), []);
  return (
    <Focusable className="toast-act" focusKey={TOAST_KEY} onEnter={run} onArrow={() => (leaveToast(), false)} testId="toast-action">
      {label}
      {tv && <small> (↓ or Menu)</small>}
    </Focusable>
  );
}
export function Toasts({ toasts }: { toasts: { id: number; text: string; kind?: string; action?: { label: string; run: () => void } }[] }) {
  const withAction = [...toasts].reverse().find((t) => t.action);
  const run = withAction?.action?.run;
  useEffect(() => {
    if (!run) return;
    setToastAction(run);
    const onKey = (e: KeyboardEvent) => {
      if (!toastActionKey(e) || e.repeat || e.defaultPrevented) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => (setToastAction(null), window.removeEventListener('keydown', onKey));
  }, [run]);
  const tv = isTvLayout();
  return (
    <div className="toasts" aria-live="polite" data-nofocus="">
      {toasts.map((t) => (
        <div key={t.id} className={`toast glass glass-dark ${t.kind ?? ''}`}>
          {t.kind && <span className={`avail-mark mark-${t.kind}`} aria-hidden="true" />}
          {t.text}
          {t.action && (t === withAction ? <ToastButton label={t.action.label} run={t.action.run} tv={tv} /> : <button type="button" className="toast-act" onClick={t.action.run}>{t.action.label}</button>)}
        </div>
      ))}
    </div>
  );
}
