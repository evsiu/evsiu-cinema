// The same metaball look from a 2D canvas (no WebGL): a field sized to the loader's real pixels (so it is sharp, not an upscaled
// 48 px smear), thresholded with a soft anti-aliased edge. Everything is kept inside the canvas: nothing is cut off at the edges.
// `lowCost` (a slow device): a smaller field, 20 fps and fewer balls; it keeps the loader a loader (never a plain ring).
import { useEffect, useRef } from 'react';
import type { LoaderFrame } from './loaderProgress';

const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export function fieldSize(cssPx: number, dpr: number, lowCost: boolean): number {
  const want = Math.round(cssPx * Math.min(2, Math.max(1, dpr)) * 0.5); // half the device pixels: sharp once smoothed, a quarter of the work
  return Math.max(40, Math.min(lowCost ? 56 : 104, want));
}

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
    const d = img.data;
    const t0 = performance.now();
    const gap = lowCost ? 50 : 33;
    let last = 0;
    let raf = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < gap) return;
      last = now;
      const fr = f.current;
      const t = ((now - t0) / 1000) * fr.speed * 1.6;
      const n = Math.max(1, Math.min(lowCost ? 6 : 10, Math.ceil(fr.count)));
      const cols = fr.colors.map(rgb);
      const balls: Array<{ x: number; y: number; r2: number; c: [number, number, number] }> = [];
      // unit space 0..1: orbit <= .2 and blob radius <= .145, so the furthest edge stays under .35 (a .1 margin all round)
      const orbit = (0.235 + 0.05 * Math.sin(t * 0.7)) * (1.1 - fr.size * 0.3);
      for (let i = 0; i < n; i++) {
        const a = t * (0.8 + (i % 3) * 0.25) + i * 2.399;
        const o = orbit * (0.6 + 0.4 * ((i % 4) / 3));
        const frac = i === n - 1 ? Math.min(1, fr.count - (n - 1)) : 1;
        const r = (0.062 + fr.size * 0.05) * Math.max(0.35, frac) * F;
        balls.push({ x: F / 2 + Math.cos(a) * o * F, y: F / 2 + Math.sin(a * 1.13) * o * F, r2: r * r, c: cols[i % cols.length]! });
      }
      for (let y = 0; y < F; y++) {
        for (let x = 0; x < F; x++) {
          let s = 0, cr = 0, cg = 0, cb = 0;
          for (const b of balls) {
            const dx = x - b.x, dy = y - b.y, v = b.r2 / (dx * dx + dy * dy + 0.01);
            s += v; cr += b.c[0] * v; cg += b.c[1] * v; cb += b.c[2] * v;
          }
          const k = (y * F + x) * 4;
          d[k] = cr / s; d[k + 1] = cg / s; d[k + 2] = cb / s;
          d[k + 3] = Math.min(1, Math.max(0, (s - 1.0) * 3.2)) * 255; // wider edge ramp = anti-aliased, not stair-stepped
        }
      }
      ctx.putImageData(img, 0, 0);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, lowCost]);
  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}
