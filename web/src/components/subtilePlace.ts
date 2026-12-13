// Where the Spotlight Stack goes: beside the lifted tile (right if it fits inside the safe area, else left), centred on the tile
// vertically and clamped to the safe area; no side fits (a phone, a tile in the middle of a narrow screen) -> a bottom sheet.
export interface Rect {
  l: number;
  t: number;
  w: number;
  h: number;
}
export interface Placement {
  variant: 'stack' | 'sheet';
  side: 'right' | 'left' | 'bottom';
  x: number;
  y: number;
}

export function placeStack(tile: Rect, panel: { w: number; h: number }, vp: { w: number; h: number }, o: { gap?: number; safeX?: number; safeY?: number; forceSheet?: boolean } = {}): Placement {
  const gap = o.gap ?? 28;
  const sx = o.safeX ?? Math.max(24, Math.round(vp.w * 0.04));
  const sy = o.safeY ?? Math.max(24, Math.round(vp.h * 0.05));
  const y = Math.round(Math.min(Math.max(tile.t + tile.h / 2 - panel.h / 2, sy), Math.max(sy, vp.h - sy - panel.h)));
  if (!o.forceSheet) {
    const right = tile.l + tile.w + gap;
    if (right + panel.w <= vp.w - sx) return { variant: 'stack', side: 'right', x: Math.round(right), y };
    const left = tile.l - gap - panel.w;
    if (left >= sx) return { variant: 'stack', side: 'left', x: Math.round(left), y };
  }
  return { variant: 'sheet', side: 'bottom', x: 0, y: 0 };
}

/** the lifted tile is kept fully inside the safe area when the rail had it half off screen (a tile that is off screen vertically too is brought in) */
export function liftedRect(tile: Rect, vp: { w: number; h: number }, safeX: number, safeY = 24): Rect {
  const l = Math.min(Math.max(tile.l, safeX), Math.max(safeX, vp.w - safeX - tile.w));
  const t = Math.min(Math.max(tile.t, safeY), Math.max(safeY, vp.h - safeY - tile.h));
  return { ...tile, l, t };
}

/**
 * Opened from the tile's "..." button or a right-click (Edison, 12 Dec: the list must line up with what was clicked): the list's top
 * sits level with the button (or the pointer) and its side edge right next to it: right of it when that fits inside the safe area,
 * else left of the tile (so the list never covers the tile it is about), at the same height; nudged up only as far as needed to stay on
 * screen. Neither side fits -> the bottom sheet.
 */
export function placeNear(btn: Rect, panel: { w: number; h: number }, vp: { w: number; h: number }, o: { gap?: number; safeX?: number; safeY?: number; tile?: Rect } = {}): Placement {
  const gap = o.gap ?? 8;
  const sx = o.safeX ?? Math.max(24, Math.round(vp.w * 0.04));
  const sy = o.safeY ?? Math.max(24, Math.round(vp.h * 0.05));
  const y = Math.round(Math.min(Math.max(btn.t, sy), Math.max(sy, vp.h - sy - panel.h)));
  const right = btn.l + btn.w + gap;
  if (right + panel.w <= vp.w - sx) return { variant: 'stack', side: 'right', x: Math.round(right), y };
  const left = Math.min(btn.l, o.tile?.l ?? btn.l) - gap - panel.w;
  if (left >= sx) return { variant: 'stack', side: 'left', x: Math.round(left), y };
  return { variant: 'sheet', side: 'bottom', x: 0, y: 0 };
}
