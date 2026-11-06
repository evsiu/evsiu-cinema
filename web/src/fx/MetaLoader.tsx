// The loader (the bead-ring scene, docs/loader-options-2026-11-05.md). Three tiers (fx/loaderTier.ts): the real GPU shader, our small canvas version, or a plain ring with an arc.
// No frosted square: it stays visible on any art with a static soft dark scrim behind it (no blur, no backdrop-filter).
// `progress` (0..1, the share of real steps done) drives the "almost there" cues; leave it out for a calm indeterminate loop.
// `art` is a same-origin image URL whose colours the palette is built from.
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { cachedPalette, paletteFor } from './artPalette';
import { DEFAULT_PALETTE } from './loaderPalette';
import { failedFrame, indeterminateFrame, loaderFrame } from './loaderProgress';
import { hasWebgl2, resolveLoaderTier, SLOW_FRAME_MS, tooSlow, type LoaderTier } from './loaderTier';
import type { FxTier } from '../app/fx';

const MetaCanvas = lazy(() => import('./MetaCanvas'));

const PROBE_KEY = 'evsiu-gpu-probe';
let probe: boolean | null = null;

function readProbe(): boolean | null {
  if (probe !== null) return probe;
  try {
    const v = localStorage.getItem(PROBE_KEY);
    if (v === '1') probe = true;
    else if (v === '0') probe = false;
  } catch {
    /* no storage */
  }
  return probe;
}
function writeProbe(ok: boolean) {
  probe = ok;
  try {
    localStorage.setItem(PROBE_KEY, ok ? '1' : '0');
  } catch {
    /* no storage */
  }
}

function currentTier(): LoaderTier {
  const html = document.documentElement;
  const fx = (html.dataset.fx as FxTier | undefined) ?? 'full';
  const tv = html.classList.contains('layout-tv') || html.classList.contains('native-tv');
  return resolveLoaderTier({ fx, webgl2: hasWebgl2(), tv, probe: readProbe() });
}

/** median frame interval watcher: after ~1.5 s of frames, report whether this device can afford what is on screen */
function useFrameWatch(active: boolean, onVerdict: (slow: boolean) => void) {
  useEffect(() => {
    if (!active) return;
    const ts: number[] = [];
    let raf = 0;
    let stop = false;
    const tick = (t: number) => {
      if (stop) return;
      ts.push(t);
      if (ts.length > 50) {
        const d = ts.slice(1).map((x, i) => x - ts[i]!);
        onVerdict(tooSlow(d));
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stop = true;
      cancelAnimationFrame(raf);
    };
  }, [active, onVerdict]);
}

export function MetaLoader({ size = 64, label = 'Loading', progress, art, failed = false }: { size?: number; label?: string; progress?: number; art?: string; failed?: boolean }) {
  const [tier, setTier] = useState<LoaderTier>(currentTier);
  const [lowCost, setLowCost] = useState(false);
  const [colors, setColors] = useState<string[]>(() => cachedPalette(art) ?? DEFAULT_PALETTE);
  const frame = failed ? failedFrame(progress ?? null, colors) : progress == null ? indeterminateFrame(colors) : loaderFrame(progress, colors);
  const arc = useRef(0);
  arc.current = progress == null ? 0.28 : Math.max(0.04, Math.min(1, progress));

  useEffect(() => {
    const on = () => setTier(currentTier());
    window.addEventListener('evsiu-glass', on);
    return () => window.removeEventListener('evsiu-glass', on);
  }, []);
  useEffect(() => {
    if (!art) return;
    let live = true;
    void paletteFor(art).then((p) => live && p && setColors(p));
    return () => {
      live = false;
    };
  }, [art]);

  // the frame watch: shader slow -> canvas (a TV that failed stays failed); canvas slow -> ring for the session
  useFrameWatch(tier !== 'ring', (slow) => {
    if (tier === 'shader') {
      if (slow) {
        writeProbe(false);
        setTier('canvas');
      } else if (readProbe() !== true) writeProbe(true);
    } else if (tier === 'canvas' && slow && !lowCost) {
      setLowCost(true); // a smaller, calmer canvas; still the metaballs (a plain ring is only for Effects Off / no canvas)
    }
  });

  const r = size / 2 - 4;
  const circ = 2 * Math.PI * r;
  return (
    <span className={`meta-loader ml-${tier}${frame.done ? ' ml-done' : ''}${failed ? ' ml-failed' : ''}`} role="status" aria-label={label} style={{ ['--ml' as string]: `${size}px` }}>
      {tier === 'ring' ? (
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} className="ml-rim" />
          <circle cx={size / 2} cy={size / 2} r={r} className="ml-track" />
          <circle cx={size / 2} cy={size / 2} r={r} className={`ml-arc${progress == null ? ' ml-spin' : ''}`} strokeDasharray={`${circ * arc.current} ${circ}`} />
        </svg>
      ) : (
        <Suspense fallback={<span style={{ width: size, height: size, display: 'block' }} />}>
          {/* the shader and canvas tiers draw the same bead-ring scene: the Paper shader cannot draw a progress arc (fx/MetaShader.tsx is now unused) */}
          <MetaCanvas frame={frame} size={size} lowCost={lowCost} />
        </Suspense>
      )}
    </span>
  );
}

export { SLOW_FRAME_MS };
