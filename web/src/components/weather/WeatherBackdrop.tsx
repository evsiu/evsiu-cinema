// Animated weather scene behind a card / hero. Lazy: `const WeatherBackdrop = lazy(() => import('./WeatherBackdrop'))`, so none of the
// renderer code is in the initial bundle. The host must be position:relative; overflow:hidden (Chromium 85 / Tizen has no CSS
// `aspect-ratio`, so give the host an explicit height). Exactly one <canvas> is added.
import { useEffect, useRef } from 'react';
import { report } from '../../app/diag';
import { useFast } from '../../app/fast';
import { create, trackWeather, weatherDiagnostics, wxOverride, type Condition, type RendererKind, type Size, type Tier, type Weather } from './wx';

export interface WeatherBackdropProps {
  condition: Condition;
  isDay: boolean;
  /** 'auto': html[data-fx] (full|lite|off), then prefers-reduced-motion -> off. On TV pass 'lite'. */
  tier?: Tier | 'auto';
  size?: Size | 'auto';
  renderer?: RendererKind;
  blendMs?: number;
  className?: string;
}

export default function WeatherBackdrop({ condition, isDay, tier = 'auto', size = 'auto', renderer = 'gl', blendMs = 1500, className }: WeatherBackdropProps) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<Weather | null>(null);
  const ov = typeof location === 'undefined' ? {} : wxOverride(location.search); // ?wx=gl|2d|static
  const fast = useFast();
  const kind = ov.renderer ?? (fast ? '2d' : renderer); // Fast mode: one still frame, without the graphics chip
  const effTier: Tier | 'auto' = ov.tier ?? (fast ? 'off' : tier);
  useEffect(() => {
    const w = create(host.current as HTMLDivElement, { renderer: kind, tier: effTier, size });
    w.onTier = (t, why) => report('weather:tier', { tier: t, why, renderer: w.kind, fps: w.info().fps });
    api.current = w;
    const untrack = trackWeather(w);
    (window as unknown as { __evsiuWeather?: typeof weatherDiagnostics }).__evsiuWeather = weatherDiagnostics; // read by Settings -> About (no renderer code there)
    if (w.degraded || w.fallback) report('weather:renderer', { wanted: kind, got: w.fallback ? 'static' : w.kind });
    return () => { untrack(); w.destroy(); api.current = null; };
  }, [kind]); // one canvas for the life of the host
  useEffect(() => { api.current?.render(condition, isDay, effTier, size, { ms: blendMs }); }, [condition, isDay, effTier, size, blendMs]);
  return <div ref={host} className={className} style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }} aria-hidden="true" />;
}
