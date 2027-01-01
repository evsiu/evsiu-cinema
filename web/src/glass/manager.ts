// Liquid Glass for every floating surface of the media app. One manager, no per-component wiring: any element matching GLASS_SEL gets
//   - a computed specular rim (a hairline lit from the top left, sized to that element) as the top layer of its background (--gl-spec), and
//   - in Chromium, its own displacement filter (Snell-law bezel map, 3-channel dispersion) through an inline backdrop-filter: url(#filter) ....
// Ported from the evsiu dashboard (src/ui/glass/manager.ts, v12 "Clear" pass); the CSS side lives in styles/glass.css and reads the attributes below.
//   data-gl="lens"   Chromium, filter live: the backdrop is bent at the bezel, the interior stays sharp
//   data-gl="clear"  frost + rim only (Safari / iPad / Firefox, and every element that did not win a lens slot)
//   (no attribute)   flat: html.glass-lite (TV / low end), reduced transparency, forced colours: the CSS flat fill, this module does nothing
// Performance rules (no per-frame work anywhere in this file):
//   - maps are built once per size (LRU cache) and only after the size has been stable for a moment;
//   - at most MAX_LENS filtered elements and MAX_LENS_PX filtered pixels are live at once, chosen by priority among the elements on screen
//     (overlays > player chrome > bars > segmented controls > chips); the rest keep the frost + rim;
//   - an element over a playing video (inside .vp) must be small (the backdrop is re-filtered every video frame);
//   - an element inside another glass element never gets a filter of its own (a nested backdrop only sees its parent).
import { detectTier, dispUrl, specUrl, toneTable, type GlassTier } from './lens';

const GROUPS: string[] = [
  // the top bar with its round buttons, Back and the phone's bar first: on screen all the time, so they never lose their lens to what scrolls by or pops up
  // (they flipped between the clear lens and the frosted look when they did). Their tint, blur and dimming: styles/top-bar.css
  '.tabbar, .phonebar, .route-back, .tabbar-wrap .icon-btn',
  // overlays: sheets, menus, modals, toasts
  // (.about-sheet is the CONTENT of the About modal, not a surface: listing it drew a second panel inside the sheet whose rim cut across the tagline)
  '.modal, .actions-menu, .season-menu, .top-search-sheet, .reauth-sheet, .program-sheet, .guide-peek, .toast, .tmenu, .ta-pop',
  // player chrome
  '.vp-panel, .vp-bottom, .vp-strip, .vp-back, .mv-audio, .vol-track-wrap',
  // floating buttons
  '.icon-btn.glass, .page-find.glass, .search-box.glass, .metal-pill .btn',
  // segmented controls
  '.sg-rail, .sg-seg, .gp-seg, .glass-seg, .set-rail',
  // chips and buttons on cards
  '.chip:not(.on), .btn:not(.btn-primary):not(.btn-capsule), .sg-day:not(.on)',
];
const GLASS_SEL = GROUPS.join(', ');

/** Most filtered elements live at once, and the most filtered pixels (an element's own area counts once). */
const MAX_LENS = 10;
const MAX_LENS_PX = 360_000;
/** One element above this stays frost + rim (a pixel map costs more than the effect earns); over a playing video the bar is lower. */
const MAX_AREA = 260_000;
const MAX_AREA_VIDEO = 180_000;
/** Peak refraction at the rim as a share of the bezel width (the dashboard's Clear value). */
const SHIFT = 1.0;
const DISPERSION = 0.05;
const FALLOFF = 1.45;

type Rec = {
  el: HTMLElement; prio: number; W: number; H: number; R: number; B: number; key: string;
  vis: boolean; nested: boolean; timer: number; mode: '' | 'clear' | 'lens'; id: string;
};
const recs = new Map<HTMLElement, Rec>();
const cache = new Map<string, { disp: string; spec: string }>();
let host: SVGDefsElement | null = null;
let seq = 0;
let tier: GlassTier = 'flat';
let io: IntersectionObserver | null = null;
let ro: ResizeObserver | null = null;
let allocRaf = 0;

function ensureHost(): SVGDefsElement {
  if (host?.isConnected) return host;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  host = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  svg.appendChild(host);
  document.body.appendChild(svg);
  return host;
}

function filterMarkup(id: string, W: number, H: number, shift: number, href: string, blur: number, dim: number): string {
  const sc = 2 * shift, D = DISPERSION;
  // blur inside the filter, then alpha back to 1: the blur treats everything outside the element as transparent, which would leave the outer ~2 sigma of the bezel
  // half-transparent (showing the sharp backdrop through it); un-premultiplying and forcing alpha 1 renormalises the edge instead
  const pre = blur > 0.4 ? `<feGaussianBlur in="SourceGraphic" stdDeviation="${blur}" result="b0"/>\n<feColorMatrix in="b0" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1" result="src"/>\n` : '';
  const t = toneTable(dim);
  const tone = dim > 0.01 ? `<feComponentTransfer in="${pre ? 'src' : 'SourceGraphic'}" result="tone"><feFuncR type="table" tableValues="${t}"/><feFuncG type="table" tableValues="${t}"/><feFuncB type="table" tableValues="${t}"/></feComponentTransfer>\n` : '';
  const src = tone ? 'tone' : pre ? 'src' : 'SourceGraphic';
  return `<filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}" color-interpolation-filters="sRGB">
${pre}${tone}<feImage href="${href}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="none" result="map"/>
<feDisplacementMap in="${src}" in2="map" scale="${(sc * (1 + D)).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="dR"/>
<feColorMatrix in="dR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="cR"/>
<feDisplacementMap in="${src}" in2="map" scale="${sc.toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="dG"/>
<feColorMatrix in="dG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="cG"/>
<feDisplacementMap in="${src}" in2="map" scale="${(sc * (1 - D)).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="dB"/>
<feColorMatrix in="dB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="cB"/>
<feBlend in="cR" in2="cG" mode="screen" result="rg"/><feBlend in="rg" in2="cB" mode="screen"/></filter>`;
}

/** The lens, set inline so it beats every rule in the cascade and is never inherited by a glass element nested inside this one (Chromium only).
 *  The blur lives INSIDE the element's own filter (feGaussianBlur before the displacement), not as a CSS blur() next to the url(): measured in Chromium, a blur()
 *  after a url() reference filter in backdrop-filter does not blur at all (text stays sharp behind a 12 px blur), and a blur() before it leaves the bezel unblurred.
 *  (The dashboard puts url() first with 1-3 px blurs, where nobody sees it; the tab bar and menus here need the real blur.) */
const lensFilter = (id: string) => `url(#${id}) saturate(var(--lg-sat))`; // the dimming is the filter's own tone curve (--gl-dim), not a flat brightness()
/** The element's blur radius (--gl-blur, set by the glass.css variant): it is folded into its own filter. */
const numVar = (el: HTMLElement, name: string, dflt: number) => { const v = parseFloat(getComputedStyle(el).getPropertyValue(name)); return Number.isFinite(v) ? Math.max(0, v) : dflt; };
const blurOf = (el: HTMLElement) => numVar(el, '--gl-blur', 1.5);
/** The element's adaptive dimming strength (--gl-dim, 0..0.6, set by the glass.css variant): the share a white backdrop is pulled down by. */
const dimOf = (el: HTMLElement) => Math.min(0.6, numVar(el, '--gl-dim', 0.35));

/** The element's corner radius in px (999px pills, 50% circles and plain lengths), clamped to what fits. */
function radiusOf(el: HTMLElement, W: number, H: number): number {
  const raw = getComputedStyle(el).borderTopLeftRadius.split(' ')[0] || '0';
  let r = parseFloat(raw) || 0;
  if (raw.endsWith('%')) r = (r / 100) * Math.min(W, H);
  return Math.max(2, Math.min(r || 14, W / 2, H / 2));
}

const themeGain = () => (document.documentElement.dataset.theme === 'day' ? 1 : 0.8);

/** True when an ancestor makes a "backdrop root" (opacity below 1, filter, mask, clip-path, blend mode): the lens then only sees that ancestor's own layer,
 *  which is empty, and the filter's alpha-to-1 step paints it solid black. Every page fades in with opacity and the Browse genre lane has a mask, so the
 *  Play / + / chip buttons showed as black discs while a page opened (Edison, 11 Dec: "the + button is not liquid glass on some pages").
 *  Such an element keeps the frost + rim (clear) until the ancestor settles. `seen` caches ancestors within one allocation pass. */
function underBackdropRoot(el: HTMLElement, seen?: Map<Element, boolean>): boolean {
  const path: Element[] = [];
  let hit = false;
  for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
    const known = seen?.get(a);
    if (known !== undefined) { hit = known; break; }
    path.push(a);
    const s = getComputedStyle(a);
    const mask = s.maskImage || (s as unknown as { webkitMaskImage?: string }).webkitMaskImage || 'none';
    if (parseFloat(s.opacity) < 1 || s.filter !== 'none' || mask !== 'none' || s.clipPath !== 'none' || s.mixBlendMode !== 'normal') { hit = true; break; }
  }
  if (seen) for (const a of path) seen.set(a, hit);
  return hit;
}

function inVideo(el: HTMLElement): boolean {
  return !!el.closest('.vp, .multiview');
}

// ---- measuring: size -> rim image (cached) ----
function measure(r: Rec) {
  const el = r.el;
  if (!el.isConnected) return;
  const W = Math.round(el.offsetWidth), H = Math.round(el.offsetHeight);
  if (!W || !H) {
    if (r.W) { r.W = 0; r.H = 0; r.key = ''; clearEl(r); queueAlloc(); }
    return;
  }
  const R = radiusOf(el, W, H), B = Math.max(8, Math.min(28, Math.min(W, H) / 2));
  const key = `${W}x${H}r${Math.round(R)}b${Math.round(B)}g${themeGain()}`;
  r.nested = !!el.parentElement?.closest(GLASS_SEL);
  // CSS drops the nested element's own backdrop-filter: inside a filtered parent it only sees that parent's layer and paints a shifted ghost of the page
  el.toggleAttribute('data-gl-nested', r.nested);
  if (key === r.key) { queueAlloc(); return; }
  r.W = W; r.H = H; r.R = R; r.B = B; r.key = key;
  const dpr = Math.min(2, Math.ceil(window.devicePixelRatio || 1));
  const sk = `s${dpr}${key}`;
  let c = cache.get(sk);
  if (!c) {
    c = { spec: specUrl(W, H, dpr, R, themeGain()), disp: '' };
    cache.set(sk, c);
    if (cache.size > 80) cache.delete(cache.keys().next().value as string);
  }
  el.style.setProperty('--gl-spec', `url(${c.spec})`);
  if (r.mode === 'lens') r.mode = 'clear'; // size changed: the filter must be rebuilt by the next allocation
  queueAlloc();
}

function clearEl(r: Rec) {
  r.el.style.removeProperty('backdrop-filter');
  r.el.style.removeProperty('--gl-spec');
  r.el.removeAttribute('data-gl');
  r.el.removeAttribute('data-gl-nested');
  if (r.id) host?.querySelector('#' + r.id)?.remove();
  r.id = ''; r.mode = '';
}

// ---- allocation: who gets a live filter (runs on changes only, never per frame) ----
function queueAlloc() {
  if (allocRaf) return;
  allocRaf = requestAnimationFrame(() => { allocRaf = 0; allocate(); });
}

function allocate() {
  if (tier === 'flat') return;
  const cand: Rec[] = [];
  const roots = new Map<Element, boolean>();
  for (const r of recs.values()) {
    if (!r.key) continue;
    // every measured element carries the rim (clear); lens is a privilege
    if (r.mode === '') { r.el.dataset.gl = 'clear'; r.mode = 'clear'; }
    if (tier === 'lens' && r.vis && !r.nested && r.W * r.H <= (inVideo(r.el) ? MAX_AREA_VIDEO : MAX_AREA) && !underBackdropRoot(r.el, roots)) cand.push(r);
  }
  cand.sort((a, b) => a.prio - b.prio);
  const win = new Set<Rec>();
  let px = 0;
  for (const r of cand) {
    const a = r.W * r.H;
    if (win.size >= MAX_LENS) break;
    if (px + a > MAX_LENS_PX) continue;
    win.add(r); px += a;
  }
  for (const r of recs.values()) {
    if (!r.key) continue;
    if (win.has(r)) {
      if (r.mode === 'lens') continue;
      const sk = `s${Math.min(2, Math.ceil(window.devicePixelRatio || 1))}${r.key}`;
      const c = cache.get(sk);
      if (!c) continue;
      if (!c.disp) c.disp = dispUrl(r.W, r.H, r.R, r.B, FALLOFF);
      const id = r.id || `lgm${++seq}`;
      const defs = ensureHost();
      defs.querySelector('#' + id)?.remove();
      defs.insertAdjacentHTML('beforeend', filterMarkup(id, r.W, r.H, r.B * SHIFT, c.disp, blurOf(r.el), dimOf(r.el)));
      r.id = id;
      r.el.style.setProperty('backdrop-filter', lensFilter(id));
      r.el.dataset.gl = 'lens';
      r.mode = 'lens';
    } else if (r.mode === 'lens') {
      r.el.style.removeProperty('backdrop-filter');
      r.el.dataset.gl = 'clear';
      if (r.id) host?.querySelector('#' + r.id)?.remove();
      r.id = ''; r.mode = 'clear';
    }
  }
  const html = document.documentElement.dataset;
  html.glassTier = tier;
  html.glassLens = String(win.size);
}

/** Drop the lens on every lens element inside `root` right away (no frame of black); the end event re-allocates. No style check here: at transitionrun
 *  the computed opacity is still the start value (1 for a fade-out), and an allocation mid-fade sees the real value anyway. */
function demoteInside(root: Element) {
  let any = false;
  for (const r of recs.values()) {
    if (r.mode !== 'lens' || r.el === root || !root.contains(r.el)) continue;
    r.el.style.removeProperty('backdrop-filter');
    r.el.dataset.gl = 'clear';
    if (r.id) host?.querySelector('#' + r.id)?.remove();
    r.id = ''; r.mode = 'clear'; any = true;
  }
  if (any) document.documentElement.dataset.glassLens = String([...recs.values()].filter((r) => r.mode === 'lens').length);
}

// ---- lifecycle ----
function priorityOf(el: HTMLElement): number {
  for (let i = 0; i < GROUPS.length; i++) if (el.matches(GROUPS[i])) return i;
  return GROUPS.length;
}

function schedule(r: Rec, soon: boolean) {
  if (r.timer) clearTimeout(r.timer);
  // the first measure is immediate; resizes wait until the size settles (width transitions fire the observer every frame)
  r.timer = window.setTimeout(() => { r.timer = 0; measure(r); }, soon ? 0 : 110);
}

function attach(el: HTMLElement) {
  if (recs.has(el)) return;
  const r: Rec = { el, prio: priorityOf(el), W: 0, H: 0, R: 0, B: 0, key: '', vis: true, nested: false, timer: 0, mode: '', id: '' };
  recs.set(el, r);
  io?.observe(el);
  ro?.observe(el);
  if (tier !== 'flat') schedule(r, true);
}

function detach(r: Rec) {
  if (r.timer) clearTimeout(r.timer);
  io?.unobserve(r.el);
  ro?.unobserve(r.el);
  if (r.id) host?.querySelector('#' + r.id)?.remove();
  recs.delete(r.el);
}

function sweep() {
  for (const r of [...recs.values()]) if (!r.el.isConnected) detach(r);
}

/** finds the glass elements on the page (startGlass sets it) */
let scan: () => void = () => {};

function retier() {
  const t = detectTier();
  const rebuilt = t !== tier;
  const wasFlat = tier === 'flat';
  tier = t;
  document.documentElement.dataset.glassTier = t;
  if (t === 'flat') {
    for (const r of [...recs.values()]) { clearEl(r); detach(r); }
    document.documentElement.dataset.glassLens = '0';
    return;
  }
  if (rebuilt) {
    for (const r of recs.values()) { r.key = ''; r.mode = ''; r.el.removeAttribute('data-gl'); r.el.style.removeProperty('backdrop-filter'); if (r.id) host?.querySelector('#' + r.id)?.remove(); r.id = ''; }
  }
  for (const r of recs.values()) schedule(r, true);
  if (wasFlat) scan();
}

/** Mount once (main.tsx imports ./boot). Returns the stop function. Re-reads the tier when glass-lite / layout-tv / theme change. */
export function startGlass(): () => void {
  tier = detectTier();
  document.documentElement.dataset.glassTier = tier;
  io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((es) => {
    let changed = false;
    for (const e of es) { const r = recs.get(e.target as HTMLElement); if (r && r.vis !== e.isIntersecting) { r.vis = e.isIntersecting; changed = true; } }
    if (changed) queueAlloc();
  }, { rootMargin: '80px' });
  ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((es) => {
    for (const e of es) { const r = recs.get(e.target as HTMLElement); if (r && tier !== 'flat') schedule(r, !r.key); }
  });

  // an ancestor that starts fading (page enter, reveal hold, row dimming) or gets a mask turns the lens black for the whole fade: drop to clear as it
  // starts, give the lens back when it ends. Only events whose target holds a lens element do any work.
  const FADE = /^(opacity|filter|mask|-webkit-mask|clip-path|all)/;
  const onStart = (e: Event) => {
    if (tier !== 'lens' || !(e.target instanceof Element)) return;
    if (e.type.startsWith('transition') && !FADE.test((e as TransitionEvent).propertyName)) return;
    demoteInside(e.target);
  };
  const onEnd = (e: Event) => {
    if (tier !== 'lens' || !(e.target instanceof Element)) return;
    if (e.type.startsWith('transition') && !FADE.test((e as TransitionEvent).propertyName)) return;
    queueAlloc();
  };
  const fadeEvents: [string, (e: Event) => void][] = [['transitionrun', onStart], ['animationstart', onStart], ['transitionend', onEnd], ['transitioncancel', onEnd], ['animationend', onEnd], ['animationcancel', onEnd]];
  for (const [n, f] of fadeEvents) document.addEventListener(n, f, true);

  const added = new Set<HTMLElement>();
  let scanRaf = 0;
  const flush = () => {
    scanRaf = 0;
    sweep();
    for (const n of added) {
      if (!n.isConnected) continue;
      if (n.matches(GLASS_SEL)) attach(n);
      n.querySelectorAll<HTMLElement>(GLASS_SEL).forEach(attach);
    }
    added.clear();
  };
  scan = () => { added.add(document.body); flush(); };
  const mo = new MutationObserver((ms) => {
    // flat glass (every TV, Fast mode) is plain CSS: nothing to find, measure or watch. Every picture and card that came in was searched, and every
    // button and panel watched by two observers, for nothing (1 Jan 2027)
    if (tier === 'flat') return;
    for (const m of ms) m.addedNodes.forEach((n) => { if (n instanceof HTMLElement) added.add(n); });
    if (!scanRaf) scanRaf = requestAnimationFrame(flush);
  });
  mo.observe(document.body, { childList: true, subtree: true });

  // glass-lite, layout-tv, the forced mode and the theme live on <html>
  // the <html> class list also flips on every held D-pad key (nav-hold), sidebar toggles and page restores; the tier only depends on these three
  // inputs, so the (matchMedia x3, CSS.supports x3, userAgentData) detection runs only when one of them changed
  const tierInputs = () => { const h = document.documentElement; return `${h.classList.contains('glass-lite')}|${h.classList.contains('glass-baked')}|${h.classList.contains('layout-tv')}|${h.dataset.glassForce ?? ''}`; };
  let seen = tierInputs();
  const reread = new MutationObserver((ms) => {
    // a theme change re-draws every rim (its brightness depends on the theme); a tier change (glass-lite, layout-tv, forced mode) rebuilds everything
    const now = tierInputs();
    const inputsChanged = now !== seen;
    seen = now;
    if (inputsChanged && detectTier() !== tier) return retier();
    if (ms.some((m) => m.attributeName === 'data-theme')) for (const r of recs.values()) { r.key = ''; if (tier !== 'flat') schedule(r, true); }
  });
  reread.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-glass-force', 'data-theme'] });
  const mqs = ['(prefers-reduced-transparency: reduce)', '(prefers-contrast: more)', '(forced-colors: active)'].map((q) => matchMedia(q));
  const onMq = () => retier();
  mqs.forEach((m) => m.addEventListener?.('change', onMq));
  retier();
  if (tier !== 'flat') scan();

  return () => {
    mo.disconnect(); reread.disconnect(); io?.disconnect(); ro?.disconnect();
    for (const [n, f] of fadeEvents) document.removeEventListener(n, f, true);
    mqs.forEach((m) => m.removeEventListener?.('change', onMq));
    if (scanRaf) cancelAnimationFrame(scanRaf);
    if (allocRaf) cancelAnimationFrame(allocRaf);
    for (const r of [...recs.values()]) { clearEl(r); detach(r); }
    host?.parentElement?.remove(); host = null;
    scan = () => {};
  };
}
