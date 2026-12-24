// A sub-tab answers the press at once (24 Dec 2026, Edison: "switching between tabs and subtabs ... still lag"). Its mark used to change together with the
// page under it, after 0.05 to 0.17 s of building on a phone or a TV. Now the pressed one of a group (Live: Guide / Channels / Recordings) is shown as
// chosen in the next frame, and the page follows. Only the look moves ahead: right before React draws the real change everything is put back,
// so React always finds the classes it wrote itself.

/** how the app's groups mark their chosen control */
const ON = ['on', 'active', 'is-selected'];
let pressed: { el: HTMLElement; at: number } | null = null;

/** a control was pressed (nav/spatial.tsx, before its own handler runs) */
export function noteControl(el: HTMLElement | null): void {
  pressed = el ? { el, at: performance.now() } : null;
}

/** shows the control just pressed as the chosen one of its group; returns what puts it back, or null when it is not one of a group with one choice */
export function markPressed(): (() => void) | null {
  const p = pressed;
  pressed = null;
  if (!p || performance.now() - p.at > 50 || p.el.getAttribute('aria-pressed') !== 'false') return null;
  const chosen = Array.from(p.el.parentElement?.children ?? []).filter((x) => x.getAttribute('aria-pressed') === 'true') as HTMLElement[];
  const was = chosen[0];
  const cls = was && chosen.length === 1 ? ON.find((c) => was.classList.contains(c)) : undefined;
  if (!was || !cls) return null;
  const both = [was, p.el];
  // no fade of its own: the frame that shows it may be the last one before the page is built
  for (const el of both) el.style.transition = 'none';
  let on = true;
  const show = () => {
    if (!on) return;
    was.classList.remove(cls);
    p.el.classList.add(cls);
  };
  show();
  // (a click also moves the focus ring here, and React then writes the control's classes anew: once more just before the frame)
  requestAnimationFrame(show);
  return () => {
    on = false;
    was.classList.add(cls);
    p.el.classList.remove(cls);
    // (after React's own change has been drawn, else the mark would fade in a second time)
    requestAnimationFrame(() => requestAnimationFrame(() => both.forEach((el) => (el.style.transition = ''))));
  };
}
