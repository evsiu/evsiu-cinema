// The loader's metaball look from a 2D canvas (no WebGL): a field sized to the loader's real pixels (sharp, not an upscaled smear),
// thresholded with a soft anti-aliased edge. Everything stays inside the canvas: nothing is cut off at the edges.
// What it draws is the "Bead ring" scene (fx/loaderScenes.ts, chosen in docs/loader-options-2026-11-05.md): twelve beads on a ring,
// the lit ones bridge into a liquid arc that grows with progress, the leading bead is the biggest. Unknown progress: a short lit
// run chases round the ring. Ready: the ring merges into one blob, pops and settles green. Failed: the beads separate and dim.
// `lowCost` (a slow device): a smaller field, 20 fps and fewer beads; it keeps the loader a loader (never a plain ring).
import { useEffect, useRef } from 'react';
import type { LoaderFrame } from './loaderProgress';
import { conceptById, fieldSize, moodAlpha, moodColors, renderField, rgb, sceneBalls } from './loaderScenes';

export { fieldSize };
export const LOADER_CONCEPT = 'beads';

export default function MetaCanvas({ frame, size, lowCost = false }: { frame: LoaderFrame; size: number; lowCost?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const f = useRef(frame);
  f.current = frame;
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const F = fieldSize(size, window.devicePixelRatio || 1, lowCost);
    c.width = F;
    c.height = F;
    const img = ctx.createImageData(F, F);
    const con = conceptById(LOADER_CONCEPT);
    const t0 = performance.now();
    const gap = lowCost ? 50 : 33;
    let last = 0;
    let raf = 0;
    let shown: number | null = f.current.progress; // eased, so a jump between real steps is a glide
    let st = f.current.state;
    let since = 0;
    let base = f.current.colors.map(rgb);
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < gap) return;
      const dt = Math.min(0.2, (now - last) / 1000);
      last = now;
      const fr = f.current;
      const t = (now - t0) / 1000;
      if (fr.state !== st) {
        st = fr.state;
        since = t;
      }
      if (st === 'run') base = fr.colors.map(rgb);
      const target = fr.progress;
      shown = target == null ? null : shown == null ? target : shown + (target - shown) * Math.min(1, dt * 3.5);
      const ts = st === 'run' ? 0 : t - since;
      const balls = sceneBalls(con, { t, p: shown, low: lowCost, st, ts });
      renderField(img.data, F, balls, moodColors(base, st, ts), moodAlpha(st, ts));
      ctx.putImageData(img, 0, 0);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, lowCost]);
  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}
