// Windowing maths for the Browse grid (pure, so it is unit-tested): which rows of a fixed-row-height grid to keep in the DOM.
// A Fire TV WebView froze when the grid rendered every loaded title at once (thousands of cards, each with ~20 nodes and its own
// compositor layer); only the rows near the viewport are mounted and the rest are spacers of the same total height.

export const OVERSCAN_UP = 2;
export const OVERSCAN_DOWN = 3;

export const rowOf = (index: number, cols: number): number => Math.floor(index / Math.max(1, cols));
export const rowCount = (count: number, cols: number): number => Math.ceil(count / Math.max(1, cols));

/**
 * The rows [start, end) to mount. `gridTop` is the grid's top edge in page coordinates, `scrollTop` / `viewH` the scroller's position and
 * height, `rowH` the fixed row pitch (card + gap). Always at least one row when there are any; always clamped to the grid.
 */
export function visibleRows(scrollTop: number, viewH: number, gridTop: number, rowH: number, rows: number, up = OVERSCAN_UP, down = OVERSCAN_DOWN): [number, number] {
  if (rows <= 0 || rowH <= 0) return [0, 0];
  const first = Math.floor((scrollTop - gridTop) / rowH);
  const last = Math.ceil((scrollTop + viewH - gridTop) / rowH);
  const start = Math.max(0, Math.min(rows - 1, first - up));
  const end = Math.min(rows, Math.max(start + 1, last + down));
  return [start, end];
}

/**
 * Extra rows to keep ahead in the direction of travel while the person scrolls fast: what the scroll will cover in `lookaheadMs`, in rows, so
 * the cards (and their posters) are mounted before they arrive. `cap` bounds the DOM on a weak device. Slow or still: nothing extra.
 */
export function extraOverscan(velocityPxPerS: number, rowH: number, cap = 6, lookaheadMs = 350): number {
  if (rowH <= 0 || !Number.isFinite(velocityPxPerS)) return 0;
  const rows = Math.ceil((Math.abs(velocityPxPerS) * lookaheadMs) / 1000 / rowH);
  return rows <= OVERSCAN_DOWN ? 0 : Math.min(cap, rows - OVERSCAN_DOWN);
}

/** the item indexes of rows [start, end) */
export function itemRange(range: [number, number], cols: number, count: number): [number, number] {
  return [Math.min(count, range[0] * cols), Math.min(count, range[1] * cols)];
}

/** is the window close enough to the end of the list that the next page should be fetched now (within `ahead` rows)? */
export function nearEnd(range: [number, number], rows: number, ahead = 6): boolean {
  return rows > 0 && range[1] >= rows - ahead;
}

/** the page scroll position that puts `index`'s row about `frac` of the way down the viewport (Back restores the position this way) */
export function scrollForIndex(index: number, cols: number, rowH: number, gridTop: number, viewH: number, frac = 0.3): number {
  return Math.max(0, gridTop + rowOf(index, cols) * rowH - viewH * frac);
}
