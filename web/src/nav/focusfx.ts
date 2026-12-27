// The focus engine's motion (tvOS HIG: focus is shown by scale + motion; layered parallax with a specular sheen;
// motion starts fast and decelerates, never bounces). CSS does the drawing — scale 1.10 / lift −8 px / shadow on the
// focused card, a 3D tilt from --rx/--ry with the artwork and title layers parallaxing against it, a sheen positioned
// by the same tilt, and an idle micro-wobble. This module only feeds the tilt:
//   • D-pad: a small tilt toward the direction you moved (≤ 4°), relaxing to flat over 600 ms;
//   • pointer / touch: tilt follows the pointer over the card (±4°).
// Every effect is transform/opacity only (compositor). On glass-lite (TVs, low-end) CSS drops the tilt and parallax
// and keeps scale + shadow + sheen.

type Dir = 'left' | 'right' | 'up' | 'down';
let lastDir: Dir | null = null;
let lastKeyAt = 0;
const MAX = 4;

if (typeof window !== 'undefined') {
  window.addEventListener(
    'keydown',
    (e) => {
      const d = e.key === 'ArrowLeft' ? 'left' : e.key === 'ArrowRight' ? 'right' : e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : null;
      if (d) {
        lastDir = d;
        lastKeyAt = performance.now();
      }
    },
    { capture: true, passive: true },
  );
}

const reduce = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const lite = () => document.documentElement.classList.contains('glass-lite') || !!reduce?.matches;

const relaxTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

function setTilt(el: HTMLElement, rx: number, ry: number) {
  el.style.setProperty('--rx', rx.toFixed(2));
  el.style.setProperty('--ry', ry.toFixed(2));
}

/** A card got focus from the remote: lean toward the move, then settle. */
export function focusKick(el: HTMLElement | null): void {
  if (!el || !el.classList.contains('fx') || lite()) return;
  const fresh = performance.now() - lastKeyAt < 250;
  const d = fresh ? lastDir : null;
  if (!d) return;
  const [rx, ry] = d === 'right' ? [0, MAX * 0.75] : d === 'left' ? [0, -MAX * 0.75] : d === 'down' ? [-MAX * 0.6, 0] : [MAX * 0.6, 0];
  clearTimeout(relaxTimers.get(el));
  el.classList.remove('fx-relax');
  setTilt(el, rx, ry);
  relaxTimers.set(
    el,
    setTimeout(() => {
      el.classList.add('fx-relax');
      setTilt(el, 0, 0);
    }, 300),
  );
}

let raf = 0;
let rafFor: HTMLElement | null = null;
/** pointer over a card: tilt follows it (one style write per frame) */
export function pointerTilt(e: { currentTarget: EventTarget; clientX: number; clientY: number; pointerType?: string }): void {
  const el = e.currentTarget as HTMLElement;
  if (lite()) return;
  const x = e.clientX;
  const y = e.clientY;
  if (raf) cancelAnimationFrame(raf);
  rafFor = el;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const r = el.getBoundingClientRect();
    const nx = Math.max(-1, Math.min(1, ((x - r.left) / r.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((y - r.top) / r.height) * 2 - 1));
    el.classList.remove('fx-relax');
    setTilt(el, -ny * MAX, nx * MAX);
  });
}

export function pointerLeave(e: { currentTarget: EventTarget }): void {
  const el = e.currentTarget as HTMLElement;
  // a lean still waiting for its frame would land after this and leave the card crooked
  if (raf && rafFor === el) {
    cancelAnimationFrame(raf);
    raf = 0;
  }
  el.classList.add('fx-relax');
  setTilt(el, 0, 0);
}
