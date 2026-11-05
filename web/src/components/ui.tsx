import { Icon } from './Icon';
import { createPortal } from 'react-dom';
import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { availabilityLabel } from '../../../shared/availability';
import type { Availability } from '../../../shared/types';
import { comingBadge, isUnreleased, type UnreleasedInfo } from '../../../shared/release-gate';
import { useApp } from '../app/context';
import { friendlyError } from '../app/errors';

export { friendlyError };
import { Focusable, FocusSection, getCurrentFocusKey, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';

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

/** Availability is always mark + word, never colour alone. */
export function AvailabilityMark({ a, long, compact, unreleased }: { a: Availability; long?: boolean; compact?: boolean; unreleased?: UnreleasedInfo }) {
  // a title that isn't out cannot be fetched: "Get" would be a lie, so the mark says when it comes ("Not released yet — Nov 20, 2026")
  const gated = a.state !== 'ready' && a.state !== 'partial' && isUnreleased({ unreleased });
  const label = gated ? (long ? unreleased!.label : comingBadge({ unreleased }) || 'Coming soon') : availabilityLabel(a, long);
  return (
    <span className={`avail avail-${a.state}${gated ? ' avail-unreleased' : ''}${compact ? ' compact' : ''}`} data-availability={a.state} data-unreleased={gated ? 'true' : undefined}>
      {a.state === 'preparing' ? (
        <CoonleyRing progress={a.progress ?? 0} size={compact ? 14 : 18} label={label} />
      ) : (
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

export function ProgressBar({ value, className = '' }: { value: number; className?: string }) {
  return (
    <span className={`progress ${className}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value * 100)}>
      <span style={{ width: `${Math.max(2, Math.min(100, value * 100))}%` }} />
    </span>
  );
}

// Indeterminate loader: a flat wheel of twelve gradient dots that turns while each dot flaps open and shut, the opening rippling round the ring; one
// period for both, so it loops seamlessly.
// Written straight to the SVG per frame (no React re-render); a still wheel when the device asks for reduced motion.
const N = 12;
const RING = Array.from({ length: N }, (_, i) => [Math.sin((i / N) * Math.PI * 2) * 30, -Math.cos((i / N) * Math.PI * 2) * 30] as const);
const TURN_S = 3.6; // one lap of the ring = one full open-and-close of every dot
const TAU = Math.PI * 2;

export function GlassLoader({ size = 48, label = 'Loading' }: { size?: number; label?: string }) {
  const g = useRef<SVGGElement>(null);
  useEffect(() => {
    const root = g.current;
    if (!root) return;
    const dots = Array.from(root.children) as SVGGElement[];
    const still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    const t0 = performance.now();
    const draw = (now: number) => {
      // The ring turns once per TURN_S, and every dot opens and closes (a lit face waxing and waning, like a flap) once per
      // TURN_S with a phase of exactly i / N of a cycle, so the opening ripples round the ring. Everything has the same period,
      // so lap after lap is the same picture — no seam where it starts over.
      const cyc = still ? 0 : (((now - t0) / 1000 / TURN_S) % 1 + 1) % 1;
      const c = Math.cos(cyc * TAU), s = Math.sin(cyc * TAU);
      for (let i = 0; i < N; i++) {
        const x = RING[i]![0] * c - RING[i]![1] * s;
        const y = RING[i]![0] * s + RING[i]![1] * c;
        const lit = Math.cos((cyc * 2 - i / N) * TAU); // two flaps per lap, travelling round
        const el = dots[i]!;
        el.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
        const body = el.children[1] as SVGEllipseElement;
        body.setAttribute('rx', Math.abs(lit * 3.8).toFixed(2));
        body.setAttribute('class', lit >= 0 ? 'gl-lit' : 'gl-dark');
      }
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <span className="glass-loader" role="status" aria-label={label} style={{ ['--gl' as string]: `${size}px` }}>
      <svg viewBox="-42 -42 84 84" width={size * 1.5} height={size * 1.5} aria-hidden="true">
        <defs>
          <linearGradient id="gl-orb" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#5b49e0" />
            <stop offset=".55" stopColor="#4a86f5" />
            <stop offset="1" stopColor="#ecd2ff" />
          </linearGradient>
        </defs>
        <g ref={g}>
          {Array.from({ length: N }, (_, i) => (
            <g key={i}>
              <circle r="3.8" className="gl-base" />
              <ellipse ry="3.8" rx="3.8" className="gl-lit" />
            </g>
          ))}
        </g>
      </svg>
    </span>
  );
}

export function Spinner({ label = 'Loading', overlay = false }: { label?: string; /** batch 9: drawn over the page instead of in its flow, so the page that replaces it does not push anything (route-level Suspense) */ overlay?: boolean }) {
  return (
    <div className={overlay ? 'spinner spinner-overlay' : 'spinner'} role="status" aria-label={label}>
      <span className="fx-sliver" aria-hidden="true" />
      <GlassLoader size={48} label={label} />
    </div>
  );
}

/** The picture on an empty / error scene: own line art on a soft disc (styles/fx.css .state-scene). One slow float on Full, still otherwise. */
const SCENES: Record<string, string> = {
  downloads: '<path d="M12 14v34m0 0-11-11m11 11 11-11"/><path d="M4 56h40"/>',
  search: '<circle cx="26" cy="26" r="15"/><path d="M37 37l16 16"/><path d="M20 26h12"/>',
  multiview: '<rect x="6" y="10" width="23" height="18" rx="4"/><rect x="35" y="10" width="23" height="18" rx="4"/><rect x="6" y="36" width="23" height="18" rx="4"/><rect x="35" y="36" width="23" height="18" rx="4" stroke-dasharray="3 5"/>',
  list: '<path d="M18 8h28a4 4 0 0 1 4 4v44l-18-12-18 12V12a4 4 0 0 1 4-4z"/><path d="M32 20v14M25 27h14"/>',
  error: '<path d="M10 40a14 14 0 0 1 4-27 18 18 0 0 1 34 6 11 11 0 0 1 2 21z"/><path d="M32 26v10M32 43v1"/>',
  empty: '<circle cx="32" cy="32" r="22"/><path d="M22 28h.1M42 28h.1M24 43c5-5 11-5 16 0"/>',
};
export function StateScene({ kind = 'empty' }: { kind?: keyof typeof SCENES | string }) {
  return (
    <span className="state-scene" aria-hidden="true" data-scene={kind}>
      <svg viewBox="0 0 64 64" dangerouslySetInnerHTML={{ __html: SCENES[kind] ?? SCENES.empty! }} />
    </span>
  );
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
  // said once as a small notice; the compact card below only keeps the way out (Try again / Back / Home)
  const { toast } = useApp();
  useEffect(() => {
    toast(f.title, 'err');
  }, [f.title]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`page state-page error-note compact state-${f.kind}`} role="alert" data-testid="error-note" data-error-kind={f.kind}>
      <span className="state-mark" aria-hidden="true" />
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

export function Modal({ open, onClose, children, title, className = '', focusKey = 'MODAL' }: { open: boolean; onClose: () => void; children: ReactNode; title?: string; className?: string; focusKey?: string }) {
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
        setFocus(focusKey);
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
  }, [open, focusKey]);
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

export function Toasts({ toasts }: { toasts: { id: number; text: string; kind?: string }[] }) {
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast glass glass-dark ${t.kind ?? ''}`}>
          {t.kind && <span className={`avail-mark mark-${t.kind}`} aria-hidden="true" />}
          {t.text}
        </div>
      ))}
    </div>
  );
}
