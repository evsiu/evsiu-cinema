import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { TitleSummary } from '../../../shared/types';
import { PosterCard } from './cards';
import { EmptyState } from './ui';
import { FocusSection } from '../nav/spatial';
import { extraOverscan, itemRange, nearEnd, OVERSCAN_DOWN, OVERSCAN_UP, rowCount, rowOf, scrollForIndex, visibleRows } from './gridWindow';

/** where the D-pad was in each grid when the page was left (module-level: Back to the page returns to this card) */
const positions = new Map<string, number>();
export const rememberGridPosition = (key: string, index: number): void => {
  positions.set(key, index);
  if (positions.size > 8) positions.delete(positions.keys().next().value as string);
};

/** the grid's top edge in its scroller's coordinates (the wrapper's own box, so the padding standing in for the rows above the window is inside it) */
const topIn = (el: HTMLElement, sc: HTMLElement | null): number => (sc ? el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop : el.getBoundingClientRect().top + window.scrollY);

/** one card; memoised so a window shift re-renders only the cards that came in (the others keep their props) */
const GridCard = memo(function GridCard({ t, index, prefix, storeKey }: { t: TitleSummary; index: number; prefix: string; storeKey?: string }) {
  return <PosterCard t={t} focusKey={`${prefix}-${index}`} onFocused={storeKey ? () => rememberGridPosition(storeKey, index) : undefined} />;
});

const FALLBACK = { cols: 6, rowH: 0, gap: 0 };

/**
 * The poster grid of Browse, windowed: only the rows near the viewport are in the DOM (the rest are padding of the same height), so
 * a TV renders ~60 cards however many titles are loaded. Rows have one fixed height (measured from the first row, re-measured on
 * resize). Focus keys stay `${focusPrefix}-${index}`, so D-pad focus, Back restore and tests address cards by index.
 */
export function VirtualGrid({ items, focusPrefix = 'GRID', empty, storeKey, restore, onNearEnd }: { items: TitleSummary[]; focusPrefix?: string; empty?: string; storeKey?: string; restore?: boolean; onNearEnd?: () => void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [m, setM] = useState(FALLBACK);
  const saved = restore && storeKey ? positions.get(storeKey) : undefined;
  const [range, setRange] = useState<[number, number]>(() => {
    const rows = rowCount(items.length, FALLBACK.cols);
    if (saved !== undefined) {
      const r = rowOf(saved, FALLBACK.cols);
      return [Math.max(0, r - 3), Math.min(rows, r + 5)];
    }
    return [0, Math.min(rows, 6)];
  });
  const mRef = useRef(m);
  mRef.current = m;
  const countRef = useRef(items.length);
  countRef.current = items.length;
  const nearRef = useRef(onNearEnd);
  nearRef.current = onNearEnd;

  const scroller = (): HTMLElement | null => (wrap.current?.closest('[data-scroll]') as HTMLElement | null) ?? null;
  const metrics = useCallback(() => {
    const grid = wrap.current?.firstElementChild as HTMLElement | null;
    if (!grid || !grid.children.length) return null;
    const cs = getComputedStyle(grid);
    const cols = Math.max(1, cs.gridTemplateColumns.split(' ').filter(Boolean).length);
    const gap = parseFloat(cs.rowGap) || 0;
    return { cols, gap, grid, cs };
  }, []);
  const update = useCallback(() => {
    const w = wrap.current;
    const cur = mRef.current;
    if (!w || cur.rowH <= 0) return;
    const sc = scroller();
    const top = sc ? sc.scrollTop : window.scrollY;
    const viewH = sc ? sc.clientHeight : window.innerHeight;
    const gridTop = topIn(w, sc);
    const rows = rowCount(countRef.current, cur.cols);
    // scroll speed: a fast scroll mounts more rows ahead in its direction (and asks for the next page sooner); a slow one keeps the small window
    const nowMs = performance.now();
    const prev = lastScroll.current;
    lastScroll.current = { top, at: nowMs };
    const v = prev && nowMs > prev.at ? ((top - prev.top) / (nowMs - prev.at)) * 1000 : 0;
    const extra = extraOverscan(v, cur.rowH, (document.documentElement.classList.contains('layout-tv') || document.documentElement.classList.contains('glass-lite')) ? 3 : 6);
    const next = visibleRows(top, viewH, gridTop, cur.rowH, rows, OVERSCAN_UP + (v < 0 ? extra : 0), OVERSCAN_DOWN + (v > 0 ? extra : 0));
    setRange((r) => (r[0] === next[0] && r[1] === next[1] ? r : next));
    if (nearEnd(next, rows, 6 + extra)) nearRef.current?.();
  }, []);
  const lastScroll = useRef<{ top: number; at: number } | null>(null);
  const rangeRef = useRef(range);
  rangeRef.current = range;

  // measure the columns and the fixed row pitch from the first rendered row; again after a resize
  const measured = useRef(false);
  useLayoutEffect(() => {
    if (measured.current) return;
    const g = metrics();
    if (!g) return;
    let h = 0;
    for (let i = 0; i < Math.min(g.cols, g.grid.children.length); i++) h = Math.max(h, (g.grid.children[i] as HTMLElement).offsetHeight);
    if (h <= 0) return;
    measured.current = true;
    setM({ cols: g.cols, gap: g.gap, rowH: h + g.gap });
  });
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        measured.current = false;
        setM(FALLBACK); // natural row heights again, then measured afresh
      }, 150);
    };
    window.addEventListener('resize', onResize);
    return () => (window.removeEventListener('resize', onResize), clearTimeout(t));
  }, []);

  // Back: put the card the D-pad was on about a third down the screen before anything else scrolls
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || saved === undefined || m.rowH <= 0 || !wrap.current) return;
    restored.current = true;
    const sc = scroller();
    const gridTop = topIn(wrap.current, sc);
    const y = scrollForIndex(saved, m.cols, m.rowH, gridTop, sc ? sc.clientHeight : window.innerHeight);
    if (sc) sc.scrollTop = y;
    else window.scrollTo(0, y);
  }, [m.rowH, m.cols, saved]);

  // the window follows the scroll (one update per frame) and the list growing
  useEffect(() => {
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => ((raf = 0), update()));
    };
    const sc = scroller();
    (sc ?? window).addEventListener('scroll', onScroll, { passive: true });
    // An arrow press before that update has run would choose among the rows of the old place (a jump to the top, then Down: a card 21 rows
    // away, taken off the page a moment later, and the press was lost). The rows are drawn first; the move is worked out after this.
    const onKey = (e: KeyboardEvent) => {
      if (e.key.startsWith('Arrow') && lastScroll.current && Math.abs((sc ? sc.scrollTop : window.scrollY) - lastScroll.current.top) > mRef.current.rowH) flushSync(update);
    };
    window.addEventListener('keydown', onKey, true);
    return () => ((sc ?? window).removeEventListener('scroll', onScroll), window.removeEventListener('keydown', onKey, true), cancelAnimationFrame(raf));
  }, [update]);
  useLayoutEffect(update, [update, m, items.length]);

  if (!items.length) return <EmptyState title={empty ?? 'Nothing here yet.'} />;
  const rows = rowCount(items.length, m.cols);
  const [r0, r1] = m.rowH > 0 ? [Math.min(range[0], rows), Math.min(range[1], rows)] : [0, Math.min(rows, 6)];
  const [i0, i1] = itemRange([r0, r1], m.cols, items.length);
  const pitch = m.rowH;
  return (
    <div ref={wrap} className="vgrid-wrap" style={pitch > 0 ? { paddingTop: r0 * pitch, paddingBottom: Math.max(0, rows - r1) * pitch } : undefined} data-testid="vgrid" data-total={items.length}>
      <FocusSection focusKey={focusPrefix} className="title-grid vgrid" style={pitch > 0 ? { gridAutoRows: `${pitch - m.gap}px` } : undefined}>
        {items.slice(i0, i1).map((t, k) => (
          <GridCard key={t.id} t={t} index={i0 + k} prefix={focusPrefix} storeKey={storeKey} />
        ))}
      </FocusSection>
    </div>
  );
}
