// An <svg> draws in its own units, so a font-size written in them lands at an unknown size on screen (a 100-unit chart on a 350px phone
// scales 3.5x, a 760-unit chart 0.46x). This hook measures how many user units one screen pixel is (`u`), puts it on the svg as `--u` and returns it,
// so CSS can size chart text in real pixels (sports-fit.css: calc(var(--u) * 14px)) and a component can space its labels to match.
import { useEffect, useRef, useState } from 'react';

export function useSvgUnit<T extends SVGSVGElement = SVGSVGElement>(): { ref: React.RefObject<T>; u: number } {
  const ref = useRef<T>(null);
  const [u, setU] = useState(1);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const m = el.getScreenCTM ? el.getScreenCTM() : null;
      const a = m ? Math.hypot(m.a, m.b) : 0;
      if (!(a > 0)) return;
      const next = 1 / a;
      el.style.setProperty('--u', String(next));
      setU((prev) => (Math.abs(next - prev) / prev > 0.03 ? next : prev));
    };
    measure();
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  return { ref, u };
}
