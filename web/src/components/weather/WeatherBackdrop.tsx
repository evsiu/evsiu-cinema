// WeatherBackdrop: a cartoon sky behind a venue (or any card). Lazy chunk: import it with React.lazy from the page.
// Shapes: Meteocons by Bas Milius (MIT); scene composition and CSS animation are ours (wx-scene.ts). Animates transform and opacity only.
// Renderer note: this is the DOM + CSS-animation scene (fx2). It sits behind this one component API so the renderer can be swapped.
// Rules: never an ancestor of a <video>; on a TV only the small Lite scene runs and it stops after 10 minutes without a key press;
// everything is removed when the component unmounts (route leave).
import { useEffect, useRef, useState } from 'react';
import './wx-scene.css';
import { mountScene } from './wx-scene';
import { IDLE_STOP_MS, pickWeatherTier, skyClass, type WxCondition, type WxEnv, type WxTier } from './wx-tier';

export interface WeatherBackdropProps {
  condition: WxCondition;
  isDay: boolean;
  /** a ceiling: 'auto' follows the Effects setting (html[data-fx]) and prefers-reduced-motion */
  tier?: WxTier | 'auto';
  size?: 'chip' | 'hero' | 'auto';
  intensity?: 1 | 2 | 3;
  /** legibility gradient on the left/bottom, default true */
  scrim?: boolean;
  className?: string;
}

function readEnv(hero: boolean): WxEnv {
  const html = document.documentElement;
  const fx = html.dataset.fx;
  let reduced = false;
  try {
    reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    /* no matchMedia */
  }
  return { fx: fx === 'full' || fx === 'lite' || fx === 'off' ? fx : null, reducedMotion: reduced, tv: html.classList.contains('layout-tv') || html.classList.contains('native-tv'), hero };
}

type Scene = { set: (o: Record<string, unknown>) => unknown; destroy: () => void; root: HTMLElement };

export default function WeatherBackdrop({ condition, isDay, tier = 'auto', size = 'auto', intensity = 2, scrim = true, className }: WeatherBackdropProps) {
  const host = useRef<HTMLDivElement>(null);
  const layers = useRef<{ el: HTMLElement; scene: Scene | null }[]>([]);
  const first = useRef(true);
  const lastKey = useRef('');
  const [fxTick, setFxTick] = useState(0);
  const [idle, setIdle] = useState(false);
  const [failed, setFailed] = useState(false);

  // follow the Effects setting live
  useEffect(() => {
    const mo = new MutationObserver(() => setFxTick((n) => n + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fx'] });
    return () => mo.disconnect();
  }, []);
  // TV: the loop stops after 10 minutes without a key press or touch (a press wakes it)
  useEffect(() => {
    if (!readEnv(false).tv) return;
    let t = setTimeout(() => setIdle(true), IDLE_STOP_MS);
    const wake = () => {
      clearTimeout(t);
      setIdle(false);
      t = setTimeout(() => setIdle(true), IDLE_STOP_MS);
    };
    window.addEventListener('keydown', wake);
    window.addEventListener('pointerdown', wake);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('pointerdown', wake);
    };
  }, []);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const hero = size === 'hero' || (size === 'auto' && (el.clientWidth * el.clientHeight > 420000 || el.clientHeight >= 360));
    let t = pickWeatherTier(tier, readEnv(hero));
    if (idle) t = 'off';
    const key = `${condition}|${isDay}`;
    const cur = layers.current[layers.current.length - 1];
    try {
      if (cur?.scene && key === lastKey.current) {
        cur.scene.set({ tier: t, size, intensity, scrim });
        return;
      }
      // a new condition: build the next scene in a fresh layer and cross-fade (the first one just appears)
      const layer = document.createElement('div');
      layer.className = 'wxl' + (first.current ? ' in' : '');
      el.appendChild(layer);
      const scene = mountScene(layer, { condition, isDay, tier: t, size, intensity, scrim }) as Scene;
      const old = layers.current.slice();
      layers.current = [{ el: layer, scene }];
      lastKey.current = key;
      if (!first.current) {
        requestAnimationFrame(() => requestAnimationFrame(() => layer.classList.add('in')));
        old.forEach((o) => o.el.classList.remove('in'));
      }
      first.current = false;
      window.setTimeout(() => old.forEach((o) => (o.scene?.destroy(), o.el.remove())), 900);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [condition, isDay, tier, size, intensity, scrim, fxTick, idle]);

  // route leave: nothing keeps running
  useEffect(
    () => () => {
      layers.current.forEach((l) => (l.scene?.destroy(), l.el.remove()));
      layers.current = [];
    },
    [],
  );
  return (
    <div ref={host} className={`wx-host ${className ?? ''}`.trim()} aria-hidden="true" data-testid="weather-backdrop" data-wx={`${condition}-${isDay ? 'd' : 'n'}`}>
      {failed && <div className={skyClass(condition, isDay)} />}
    </div>
  );
}
