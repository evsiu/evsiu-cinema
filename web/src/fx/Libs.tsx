// libraries.dev pieces (border-beam, thinking-orbs), used sparingly and only where the device can afford them: Effects = Full on a
// non-TV layout. On TVs / Lite / Off they render nothing extra (children pass straight through), so the Fire TV Stick pays nothing.
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { currentFx } from '../app/fx';
import { getCurrentFocusKey, setFocus } from '../nav/spatial';
import { layerOpen } from '../components/subtileStore';

const BorderBeam = lazy(() => import('border-beam').then((m) => ({ default: m.BorderBeam })));
const ThinkingOrb = lazy(() => import('thinking-orbs').then((m) => ({ default: m.ThinkingOrb })));

function canAfford(): boolean {
  const html = document.documentElement;
  return currentFx() === 'full' && !html.classList.contains('layout-tv') && !html.classList.contains('native-tv');
}

export function useCanAfford(): boolean {
  const [ok, setOk] = useState(canAfford);
  useEffect(() => {
    const on = () => setOk(canAfford());
    window.addEventListener('evsiu-glass', on);
    return () => window.removeEventListener('evsiu-glass', on);
  }, []);
  return ok;
}

/** a slow glow along the bottom edge of what it wraps (search bar) */
export function LineBeam({ children, active = true }: { children: ReactNode; active?: boolean }) {
  const ok = useCanAfford();
  if (!ok || !active) return <>{children}</>;
  return (
    <Suspense fallback={children}>
      <BorderBeam size="line">{children}</BorderBeam>
    </Suspense>
  );
}

/** a small thinking orb for "searching…" style states */
export function StatusOrb({ state = 'searching', size = 20 }: { state?: 'searching' | 'working' | 'connecting'; size?: 20 | 64 }) {
  const ok = useCanAfford();
  if (!ok) return null;
  return (
    <Suspense fallback={null}>
      <span className="status-orb" aria-hidden="true">
        <ThinkingOrb state={state} size={size} theme="dark" />
      </span>
    </Suspense>
  );
}

// ---- lazy pieces that must never remount what they wrap when they arrive: load once (idle), render the plain children until then ----
function lazyImpl<P>(load: () => Promise<{ default: ComponentType<P> }>) {
  let C: ComponentType<P> | null = null;
  let started: Promise<void> | null = null;
  const subs = new Set<() => void>();
  const start = () => {
    if (started) return;
    started = load().then(
      (m) => {
        C = m.default;
        subs.forEach((f) => f());
      },
      () => undefined,
    );
  };
  return {
    start,
    /** the loaded component once it has arrived (null: not wanted, or still loading) */
    use(enabled: boolean): ComponentType<P> | null {
      const [, tick] = useState(0);
      useEffect(() => {
        if (!enabled) return;
        const f = () => tick((n) => n + 1);
        subs.add(f);
        start();
        return () => void subs.delete(f);
      }, [enabled]);
      return enabled ? C : null;
    },
  };
}

const gooeyFan = lazyImpl<{ children: ReactNode; pitch: number }>(() => import('./GooeyFanImpl'));
const gooeyTabs = lazyImpl<{ x: number; y?: number; w: number; h: number; seg?: boolean }>(() => import('./GooeyTabsImpl'));
const metalPill = lazyImpl<{ children: ReactNode }>(() => import('./MetalPillImpl'));
const focusBeam = lazyImpl<{ w: number; h: number; r: number }>(() => import('./FocusBeamImpl'));
const liveBeam = lazyImpl<{ children: ReactNode; className?: string }>(() => import('./LiveBeamImpl'));

/** the Subtile list fans out of its first item as liquid (capable devices; plain list otherwise) */
export function GooeyFan({ children }: { children: ReactNode }) {
  const ok = useCanAfford();
  const Impl = gooeyFan.use(ok);
  return Impl ? <Impl pitch={72}>{children}</Impl> : <>{children}</>;
}
/** start loading the layer's liquid while the app is idle, so the first open already has it */
export function warmSubtileFx(): void {
  if (canAfford()) gooeyFan.start();
}

/** the top bar's liquid indicator behind the active tab (measures `.tabbar .tab.active`) */
export function TabGoo({ path }: { path: string }) {
  const ok = useCanAfford();
  const Impl = gooeyTabs.use(ok);
  const [box, setBox] = useState<{ x: number; w: number; h: number } | null>(null);
  useEffect(() => {
    if (!ok) return;
    const measure = () => {
      const bar = document.querySelector<HTMLElement>('.tabbar');
      const tab = bar?.querySelector<HTMLElement>('.tab.active');
      if (!bar || !tab || !bar.offsetWidth) return setBox(null);
      setBox({ x: tab.offsetLeft, w: tab.offsetWidth, h: tab.offsetHeight });
    };
    measure();
    const t = setTimeout(measure, 120); // after the tab's own class change has painted
    window.addEventListener('resize', measure);
    return () => (clearTimeout(t), window.removeEventListener('resize', measure));
  }, [ok, path, Impl]);
  if (!ok || !Impl || !box) return null;
  return <Impl x={box.x} w={box.w} h={box.h} />;
}

/**
 * the same liquid indicator behind the selected segment (`.seg.on`) of a segmented control: Live's tabs, Sports' Home / Watch / Leagues,
 * a league's tabs. Place it as the first child of the `.sg-seg` section; it measures its parent. `sel` is whatever changes with the
 * selection (re-measure). Capable devices only: on a TV / Lite / Off it renders nothing and the plain pill stays.
 */
export function SegGoo({ sel }: { sel: string }) {
  void sel;
  return null; // retired: the metaball look lives in the loader only (one consistent use); the plain pill stays
}

export function SegGooRetired({ sel }: { sel: string }) {
  const ok = useCanAfford();
  const Impl = gooeyTabs.use(ok);
  const probe = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const host = probe.current?.parentElement;
    if (!ok || !host) return;
    host.classList.add('seg-goo-host'); // positioned, so the tab offsets below are relative to it
    const measure = () => {
      const tab = host.querySelector<HTMLElement>('.seg.on');
      if (!tab || !host.offsetWidth) return setBox(null);
      setBox({ x: tab.offsetLeft, y: tab.offsetTop, w: tab.offsetWidth, h: tab.offsetHeight });
    };
    measure();
    const t = setTimeout(measure, 120);
    window.addEventListener('resize', measure);
    return () => (clearTimeout(t), window.removeEventListener('resize', measure));
  }, [ok, sel, Impl]);
  useEffect(() => {
    const host = probe.current?.parentElement;
    return () => host?.classList.remove('seg-goo-host');
  }, []);
  // the pill under the selection is the blob's job once it is drawn (CSS: .sg-seg.has-seg-goo)
  useEffect(() => {
    const host = probe.current?.parentElement;
    if (!host || !Impl || !box) return;
    host.classList.add('has-seg-goo');
    return () => host.classList.remove('has-seg-goo');
  }, [Impl, box]);
  return (
    <>
      <span ref={probe} className="seg-goo-probe" aria-hidden="true" />
      {ok && Impl && box ? <Impl x={box.x} y={box.y} w={box.w} h={box.h} seg /> : null}
    </>
  );
}

/** a liquid-metal ring on the primary Play / Resume pill (capable devices only; the pill itself is untouched elsewhere) */
export function MetalPill({ children }: { children: ReactNode }) {
  const ok = useCanAfford();
  const Impl = metalPill.use(ok);
  const had = useRef(false);
  // the pill is wrapped the moment the library arrives: give the D-pad focus back to what had it
  useEffect(() => {
    if (!Impl || had.current) return;
    had.current = true;
    const k = getCurrentFocusKey();
    if (k) setTimeout(() => setFocus(k), 60);
  }, [Impl]);
  return Impl ? <Impl>{children}</Impl> : <>{children}</>;
}

/** one subtle beam that follows the focused tile (a single instance for the app; nothing on a TV / Lite / Off) */
export function FocusBeam() {
  const ok = useCanAfford();
  const Impl = focusBeam.use(ok);
  const [r, setR] = useState<{ x: number; y: number; w: number; h: number; r: number } | null>(null);
  useEffect(() => {
    if (!ok) return setR(null);
    let raf = 0;
    let stable = 0;
    let last = '';
    const frame = () => {
      raf = 0;
      const el = layerOpen() ? null : document.querySelector<HTMLElement>('html.kbd .card.fx.is-focused .card-art');
      if (!el) {
        if (last) setR(null);
        last = '';
        return;
      }
      const b = el.getBoundingClientRect();
      const key = `${Math.round(b.left)}|${Math.round(b.top)}|${Math.round(b.width)}|${Math.round(b.height)}`;
      if (key !== last) {
        last = key;
        stable = 0;
        const rad = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 12;
        setR({ x: b.left, y: b.top, w: b.width, h: b.height, r: rad });
      } else stable++;
      if (stable < 40) raf = requestAnimationFrame(frame);
    };
    const kick = () => {
      stable = 0;
      if (!raf) raf = requestAnimationFrame(frame);
    };
    document.addEventListener('focusin', kick, true);
    document.addEventListener('scroll', kick, true);
    window.addEventListener('resize', kick);
    document.addEventListener('keydown', kick, true);
    kick();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener('focusin', kick, true);
      document.removeEventListener('scroll', kick, true);
      window.removeEventListener('resize', kick);
      document.removeEventListener('keydown', kick, true);
    };
  }, [ok]);
  if (!ok || !Impl || !r) return null;
  return createPortal(
    <div className="focus-beam" aria-hidden="true" data-testid="focus-beam" style={{ transform: `translate3d(${r.x}px,${r.y}px,0)` }}>
      <Impl w={r.w} h={r.h} r={r.r} />
    </div>,
    document.body,
  );
}

/** the pulse around a LIVE badge (the badge keeps its own ping; this is the library's slow ring on capable devices) */
export function LiveBeam({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  const ok = useCanAfford();
  const Impl = liveBeam.use(ok);
  return Impl ? <Impl className={inline ? 'live-beam-inline' : 'live-beam-host'}>{children}</Impl> : <>{children}</>;
}
