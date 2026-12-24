// A press during a page's cross-fade counts (24 Dec 2026). While a View Transition runs, the browser puts a picture of the page over the page and
// gives every mouse click and tap to that picture: a second tab pressed within the first 0.3 to 0.7 s did nothing at all, in every browser
// (`pointer-events: none` on the picture does not change it). Now the press ends the fade, and the click goes to what is under it.
//
// Only to something that was on the screen before the switch as well (the top bar, a page's own row of sub-tabs): whoever presses that early
// aimed at the old page, and what the new page has in that spot is not what they meant.

/** watches one transition; returns what stops watching (call it when the transition has finished) */
export function passPresses(d: Document, skip: () => void): () => void {
  if (typeof MutationObserver === 'undefined' || !d.body) return () => undefined;
  const added: Node[] = [];
  const born = new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => added.push(n))));
  born.observe(d.body, { childList: true, subtree: true });
  let pressed = false;
  const down = (e: PointerEvent) => {
    // the picture is part of the root: a press on a real element needs no help
    if (e.target !== d.documentElement || e.button !== 0) return;
    pressed = true;
    skip();
  };
  const click = (e: MouseEvent) => {
    if (e.target !== d.documentElement) return;
    pressed = false;
    skip(); // (the finger was already down when the fade began)
    const at = { x: e.clientX, y: e.clientY };
    const land = (again: boolean) => {
      const el = d.elementFromPoint(at.x, at.y);
      // the picture goes away with the next frame at the latest
      if ((!el || el === d.documentElement) && again) return void requestAnimationFrame(() => land(false));
      if (!el || el === d.documentElement || added.some((n) => n.contains(el))) return;
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, clientX: at.x, clientY: at.y }));
    };
    land(true);
  };
  d.addEventListener('pointerdown', down, true);
  d.addEventListener('click', click, true);
  return () => {
    const stop = () => {
      born.disconnect();
      d.removeEventListener('pointerdown', down, true);
      d.removeEventListener('click', click, true);
    };
    // a press that ended the fade is still on its way up (a slow finger: its click comes after the transition)
    if (pressed) setTimeout(stop, 700);
    else stop();
  };
}
