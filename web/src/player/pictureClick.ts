// A click on the picture itself (not on the controls), 9 Dec: like YouTube / any desktop player, a mouse click plays or pauses and a
// double-click goes full screen. A tap on a touch screen keeps the phone/tablet norm (show / hide the controls). A TV remote's OK
// arrives as a click with detail 0 (no pointer): that stays with the D-pad rules.

export type PictureClick = 'toggle' | 'close-menus' | 'controls';

export function pictureClick(o: { pointer: string; detail: number; hoverNone: boolean; menuOpen: boolean }): PictureClick {
  if (o.detail === 0) return 'controls'; // keyboard / remote OK, not a pointer
  const touch = o.pointer === 'touch' || o.pointer === 'pen' || (o.pointer === '' && o.hoverNone);
  if (touch) return 'controls';
  if (o.menuOpen) return 'close-menus'; // first click outside an open menu only closes it (YouTube does the same)
  return 'toggle';
}

/** a device whose main pointer cannot hover (phone, tablet, TV): taps there are not mouse clicks */
export function hoverNone(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(hover: none)').matches;
  } catch {
    return false;
  }
}

type FsDoc = Document & { webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => void };

export const isFullscreen = (): boolean => !!((document as FsDoc).fullscreenElement || (document as FsDoc).webkitFullscreenElement);
/** the browser can put the page full screen (an iPhone can't: only its own video player) */
export const canFullscreen = (): boolean => {
  const el = document.documentElement as FsEl;
  return !!(el.requestFullscreen || el.webkitRequestFullscreen);
};

/** double-click on the picture: full screen on / off (the whole app, so the controls and menus come along) */
export function toggleFullscreen(): void {
  const d = document as FsDoc;
  try {
    if (d.fullscreenElement || d.webkitFullscreenElement) {
      if (d.exitFullscreen) void d.exitFullscreen().catch(() => undefined);
      else d.webkitExitFullscreen?.();
      return;
    }
    const el = document.documentElement as FsEl;
    if (el.requestFullscreen) void el.requestFullscreen().catch(() => undefined);
    else el.webkitRequestFullscreen?.();
  } catch {
    /* not allowed here: nothing happens */
  }
}
