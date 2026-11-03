// Which queue priority a picture gets from where its card sits (pure). 1 = on screen now, 2 = just outside it in the direction the page
// is moving (or either side when still), 3 = behind. `order` is the distance to the viewport in px: nearest first.
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export function artPriority(r: Box, vw: number, vh: number, dirX: number, dirY: number): { prio: 1 | 2 | 3; order: number } {
  const dx = Math.max(0, r.left - vw, -r.right);
  const dy = Math.max(0, r.top - vh, -r.bottom);
  if (dx === 0 && dy === 0) return { prio: 1, order: 0 };
  const aheadX = dx === 0 ? true : r.left >= vw ? dirX >= 0 : dirX <= 0;
  const aheadY = dy === 0 ? true : r.top >= vh ? dirY >= 0 : dirY <= 0;
  return { prio: aheadX && aheadY ? 2 : 3, order: dx + dy };
}
