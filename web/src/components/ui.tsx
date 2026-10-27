import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { availabilityLabel } from '../../../shared/availability';
import type { Availability } from '../../../shared/types';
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
export function AvailabilityMark({ a, long, compact }: { a: Availability; long?: boolean; compact?: boolean }) {
  const label = availabilityLabel(a, long);
  return (
    <span className={`avail avail-${a.state}${compact ? ' compact' : ''}`} data-availability={a.state}>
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

// Indeterminate loader: twelve shaded spheres in real 3D (perspective projection, depth-scaled and depth-dimmed) that turn
// like a loading wheel in space and drift between formations (ring, sphere, helix, disc). Positions are computed per frame and
// written straight to the SVG (no React re-render); a still tilted ring when the device asks for reduced motion.
const N = 12;
type V3 = readonly [number, number, number];
const R = 30;
const RING3: V3[] = Array.from({ length: N }, (_, i) => [Math.cos((i / N) * Math.PI * 2) * R, Math.sin((i / N) * Math.PI * 2) * R, 0]);
const SPHERE3: V3[] = Array.from({ length: N }, (_, i) => {
  const y = 1 - ((i + 0.5) / N) * 2; // fibonacci sphere
  const r = Math.sqrt(1 - y * y);
  const th = i * 2.399963;
  return [Math.cos(th) * r * R, y * R, Math.sin(th) * r * R];
});
const HELIX3: V3[] = Array.from({ length: N }, (_, i) => [Math.cos((i / N) * Math.PI * 4) * R * 0.8, (i / (N - 1) - 0.5) * R * 2, Math.sin((i / N) * Math.PI * 4) * R * 0.8]);
const DISC3: V3[] = Array.from({ length: N }, (_, i) => (i === 0 ? [0, 0, 0] : [Math.cos(((i - 1) / (N - 1)) * Math.PI * 2) * R, 0, Math.sin(((i - 1) / (N - 1)) * Math.PI * 2) * R]));
const FORMS3 = [RING3, SPHERE3, HELIX3, DISC3];
const ease = (x: number) => x * x * (3 - 2 * x);
const HOLD = 2.2;
const MORPH = 1.1;
const CAM = 150; // camera distance: bigger = flatter perspective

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
      const t = still ? 0 : (now - t0) / 1000;
      const cyc = HOLD + MORPH;
      const k = Math.floor(t / cyc) % FORMS3.length;
      const local = t % cyc;
      const m = local < HOLD ? 0 : ease((local - HOLD) / MORPH);
      const A = FORMS3[k]!;
      const B = FORMS3[(k + 1) % FORMS3.length]!;
      const ay = still ? 0.9 : t * 1.5; // turn about the vertical axis
      const ax = still ? 0.55 : 0.55 + Math.sin(t * 0.7) * 0.35; // tilt toward the viewer, nodding
      const cy = Math.cos(ay), sy = Math.sin(ay), cx = Math.cos(ax), sx = Math.sin(ax);
      const pts = dots.map((el, i) => {
        const x0 = A[i]![0] + (B[i]![0] - A[i]![0]) * m;
        const y0 = A[i]![1] + (B[i]![1] - A[i]![1]) * m;
        const z0 = A[i]![2] + (B[i]![2] - A[i]![2]) * m;
        const x1 = x0 * cy + z0 * sy; // about Y
        const z1 = -x0 * sy + z0 * cy;
        const y2 = y0 * cx - z1 * sx; // about X
        const z2 = y0 * sx + z1 * cx;
        const f = CAM / (CAM + z2);
        return { el, x: x1 * f, y: y2 * f, z: z2, f };
      });
      pts.sort((a, b) => b.z - a.z); // far first, so near spheres paint over far ones
      for (const p of pts) {
        const depth = (p.z + R) / (2 * R); // 0 near … 1 far
        p.el.setAttribute('transform', `translate(${p.x.toFixed(2)} ${p.y.toFixed(2)}) scale(${(p.f * 1.05).toFixed(3)})`);
        p.el.setAttribute('opacity', (1 - Math.min(1, Math.max(0, depth)) * 0.55).toFixed(2));
        root.appendChild(p.el);
      }
      if (!still) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <span className="glass-loader" role="status" aria-label={label} style={{ ['--gl' as string]: `${size}px` }}>
      <svg viewBox="-46 -46 92 92" width={size * 1.5} height={size * 1.5} aria-hidden="true">
        <defs>
          <radialGradient id="gl-sph" cx="35%" cy="30%" r="75%">
            <stop offset="0" stopColor="#f3e3ff" />
            <stop offset=".35" stopColor="#8a8cf5" />
            <stop offset=".75" stopColor="#4a5be0" />
            <stop offset="1" stopColor="#2b2490" />
          </radialGradient>
        </defs>
        <g ref={g}>
          {Array.from({ length: N }, (_, i) => (
            <g key={i}>
              <circle r="5" className="gl-orb" />
            </g>
          ))}
        </g>
      </svg>
    </span>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="spinner" role="status" aria-label={label}>
      <GlassLoader size={48} label={label} />
    </div>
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
  return (
    <div className={`page state-page error-note state-${f.kind}`} role="alert" data-testid="error-note" data-error-kind={f.kind}>
      <span className="state-mark" aria-hidden="true" />
      <h1 className="state-title">{f.title}</h1>
      <p className="state-body">{f.body}</p>
      <StateActions prefix="ERR" primary={session ?? (canRetry ? { label: 'Try again', onEnter: retry, testId: 'error-retry' } : undefined)} />
    </div>
  );
}

/** An empty page (nothing downloaded, nothing to show): a sentence, then actions that always lead somewhere. */
export function EmptyState({ title, body, primary, testId = 'empty-state' }: { title: string; body?: string; primary?: { label: string; onEnter: () => void; testId?: string }; testId?: string }) {
  return (
    <div className="state-page empty-state" data-testid={testId}>
      <span className="state-mark" aria-hidden="true" />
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
  return (
    <div className="modal-scrim" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <FocusSection focusKey={focusKey} boundary className={`modal glass glass-dark ${className}`}>
        <div onClick={(e) => e.stopPropagation()} ref={box}>
          {title && <h2 className="modal-title">{title}</h2>}
          {children}
        </div>
      </FocusSection>
    </div>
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
