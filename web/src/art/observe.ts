// One shared IntersectionObserver per (scroller, margin) instead of one per picture: creating and tearing down an observer for
// every card that scrolls into a windowed grid was a visible slice of the main thread on a Fire Stick.

type Cb = (e: IntersectionObserverEntry) => void;
interface Shared {
  io: IntersectionObserver;
  cbs: Map<Element, Cb>;
}
const roots = new WeakMap<object, Map<string, Shared>>();
const WINDOW = {}; // the viewport as root

/** watch `el`; `cb` gets every change. Returns the unobserve function. `IntersectionObserver` must exist. */
export function watch(el: Element, root: Element | null, margin: string, cb: Cb): () => void {
  const byMargin = roots.get(root ?? WINDOW) ?? new Map<string, Shared>();
  roots.set(root ?? WINDOW, byMargin);
  let sh = byMargin.get(margin);
  if (!sh) {
    const cbs = new Map<Element, Cb>();
    const io = new IntersectionObserver(
      (es) => {
        for (const e of es) cbs.get(e.target)?.(e);
      },
      { root, rootMargin: margin },
    );
    sh = { io, cbs };
    byMargin.set(margin, sh);
  }
  const s = sh;
  s.cbs.set(el, cb);
  s.io.observe(el);
  return () => {
    s.cbs.delete(el);
    s.io.unobserve(el);
    if (!s.cbs.size) {
      s.io.disconnect();
      if (byMargin.get(margin) === s) byMargin.delete(margin);
    }
  };
}
