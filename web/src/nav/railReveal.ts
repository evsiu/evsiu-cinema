/**
 * Where a horizontal rail should scroll so the focused card is off the edge (D-pad / keyboard focus), or null when
 * it is already clear. Pure, so it is unit-tested without a DOM.
 *
 * `byTouch`: the focus came from a finger (a tap, or the tail of a flick). The card is under the finger, so it is
 * already visible, and a programmatic scrollTo would cancel the momentum / fight the drag in progress (the "stuck
 * rail"); touch never moves a rail from focus.
 */
export function railRevealLeft(o: { offsetLeft: number; offsetWidth: number; scrollLeft: number; clientWidth: number; gutter: number; byTouch: boolean }): number | null {
  if (o.byTouch) return null;
  const { offsetLeft, offsetWidth, scrollLeft, clientWidth, gutter } = o;
  // the least scroll that clears the edge, with a part of the next card showing ahead (the row reads as continuing): a card past the right
  // edge brings itself plus a peek in, instead of jumping to the left gutter, which moved the whole rail by a screen on one press
  if (offsetLeft - scrollLeft < gutter) return Math.max(0, offsetLeft - gutter);
  const peek = Math.min(offsetWidth * 0.3, 80);
  if (offsetLeft + offsetWidth - scrollLeft > clientWidth - gutter) return Math.max(0, offsetLeft + offsetWidth + gutter + peek - clientWidth);
  return null;
}

/** the last input was a finger / pen (a key press clears it): set by the capture listeners below */
let touchInput = false;
export const inputIsTouch = (): boolean => touchInput;
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => void (touchInput = e.pointerType === 'touch' || e.pointerType === 'pen'), { capture: true, passive: true });
  window.addEventListener('touchstart', () => void (touchInput = true), { capture: true, passive: true });
  window.addEventListener('keydown', () => void (touchInput = false), { capture: true, passive: true });
}
