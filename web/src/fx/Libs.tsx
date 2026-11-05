// libraries.dev pieces (border-beam, thinking-orbs), used sparingly and only where the device can afford them: Effects = Full on a
// non-TV layout. On TVs / Lite / Off they render nothing extra (children pass straight through), so the Fire TV Stick pays nothing.
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { currentFx } from '../app/fx';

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
