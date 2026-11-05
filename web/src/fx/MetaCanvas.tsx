// The same metaball look from a tiny 2D canvas (no WebGL): a low-resolution field, thresholded and scaled up with smoothing.
// ~48x48 field x <=10 blobs = ~23k cheap operations a frame, capped at 30 fps. Used on TVs until the GPU probe passes, and on Lite.
import { useEffect, useRef } from 'react';
import type { LoaderFrame } from './loaderProgress';

const FIELD = 48;
const rgb = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

export default function MetaCanvas({ frame, size }: { frame: LoaderFrame; size: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const f = useRef(frame);
  f.current = frame;
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    c.width = FIELD;
    c.height = FIELD;
    const img = ctx.createImageData(FIELD, FIELD);
    const d = img.data;
    const t0 = performance.now();
    let last = 0;
    let raf = 0;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 33) return; // 30 fps
      last = now;
      const fr = f.current;
      const t = ((now - t0) / 1000) * fr.speed * 1.6;
      const n = Math.max(1, Math.min(10, Math.ceil(fr.count)));
      const cols = fr.colors.map(rgb);
      const balls: Array<{ x: number; y: number; r: number; c: [number, number, number] }> = [];
      for (let i = 0; i < n; i++) {
        const a = t * (0.8 + (i % 3) * 0.25) + i * 2.399;
        const rad = (0.2 + 0.07 * Math.sin(t * 0.7 + i)) * FIELD * (1.2 - fr.size * 0.55);
        const frac = i === n - 1 ? Math.min(1, fr.count - (n - 1)) : 1;
        balls.push({ x: FIELD / 2 + Math.cos(a) * rad * 1.5, y: FIELD / 2 + Math.sin(a * 1.13) * rad * 1.5, r: (2.3 + fr.size * 3.6) * Math.max(0.3, frac), c: cols[i % cols.length]! });
      }
      for (let y = 0; y < FIELD; y++) {
        for (let x = 0; x < FIELD; x++) {
          let s = 0, cr = 0, cg = 0, cb = 0;
          for (const b of balls) {
            const dx = x - b.x, dy = y - b.y, v = (b.r * b.r) / (dx * dx + dy * dy + 0.01);
            s += v; cr += b.c[0] * v; cg += b.c[1] * v; cb += b.c[2] * v;
          }
          const k = (y * FIELD + x) * 4;
          d[k] = cr / s; d[k + 1] = cg / s; d[k + 2] = cb / s;
          d[k + 3] = Math.min(1, Math.max(0, (s - 0.9) * 6)) * 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}
