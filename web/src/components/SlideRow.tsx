// Slide buttons for a horizontally scrolling row. Wrap any row whose scroller is a descendant (`.tl-rail`, `.row-track`, `.sx-ticker`):
// the row keeps its own touch swipe, trackpad and sideways mouse-wheel scrolling (plain overflow-x), and this adds ‹ › buttons that page it
// by most of a screen and disable themselves at either end. The buttons are out of the D-pad order (focus scrolling already moves the row).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import '../styles/slide-row.css';

const SCROLLER = '.tl-rail, .row-track, .sx-ticker';

export function SlideRow({ children, className = '', testId }: { children: ReactNode; className?: string; testId?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [can, setCan] = useState({ l: false, r: false });
  const scroller = useCallback(() => box.current?.querySelector<HTMLElement>(SCROLLER) ?? null, []);
  const measure = useCallback(() => {
    const s = scroller();
    if (!s) return;
    const l = s.scrollLeft > 12;
    const r = s.scrollLeft < s.scrollWidth - s.clientWidth - 12;
    setCan((c) => (c.l === l && c.r === r ? c : { l, r }));
  }, [scroller]);
  // phones and TVs have no slide buttons (hover:none / D-pad): no observers, no scroll listener, no state churn on a Fire Stick
  const [wired] = useState(() => typeof document === 'undefined' || (!document.documentElement.classList.contains('layout-tv') && !document.documentElement.classList.contains('tv')));
  useEffect(() => {
    if (!wired) return;
    const s = scroller();
    if (!s) return;
    measure();
    s.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(s);
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    mo?.observe(s, { childList: true });
    return () => {
      s.removeEventListener('scroll', measure);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [wired, scroller, measure]);
  const go = (dir: -1 | 1) => {
    const s = scroller();
    if (s) s.scrollBy({ left: dir * Math.max(240, s.clientWidth * 0.85), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  return (
    <div ref={box} className={`slide-row ${className}`} data-testid={testId}>
      {children}
      <button type="button" tabIndex={-1} aria-label="Slide left" className="slide-btn l" data-testid="slide-left" disabled={!can.l} onClick={() => go(-1)}>‹</button>
      <button type="button" tabIndex={-1} aria-label="Slide right" className="slide-btn r" data-testid="slide-right" disabled={!can.r} onClick={() => go(1)}>›</button>
    </div>
  );
}
