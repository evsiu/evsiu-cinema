// No "Show more" buttons: a 1-px marker at the end of a long list asks for the next page while the end is still 1.5 screens
// below (scrolling, a finger or the D-pad all get there the same way). Re-mount it (key) after each page so it can fire again.
import { useEffect, useRef } from 'react';

export function MoreOnScroll({ onNear, testId = 'more-sentinel' }: { onNear: () => void; testId?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return onNear();
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && (io.disconnect(), onNear()), { rootMargin: '0px 0px 150% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <span ref={ref} className="more-sentinel" style={{ display: 'block', height: 1, gridColumn: '1 / -1' }} aria-hidden="true" data-testid={testId} />;
}
