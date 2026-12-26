import { hasFlexGap } from './flexGapDetect';
// Flex `gap` fallback for engines that lack it (Chromium < 84). The Zidoo Z9X 8K ships Android System WebView 83 and its
// firmware offers no way to switch the WebView, so without this every flex row/column there loses its spacing (19 Dec 2026).
// Grid gap works on those engines and flex `gap` is still parsed (computed column-gap/row-gap read back), it just isn't
// applied. So, on such engines only: find the flex containers that have a gap and give their in-flow children the space as a
// margin on the side facing the next item. Every modern engine returns at the first check and pays nothing.
//
// How the space is laid (CSS below, keyed by data-fg on the container; each child carries its parent's sizes in --fgpc/--fgpr):
//   row: margin-right on every in-flow child but the last      row-reverse: margin-left
//   column: margin-bottom on every in-flow child but the last  column-reverse: margin-top
//   wrap (row): margin-right + margin-bottom on every in-flow child, then the lines are measured: the item ending each line
//   (data-fge) drops its right margin and the last line (data-fgb) its bottom margin
// The margin goes on the item BEFORE the gap, so `margin-left: auto` (push-right) on the next item keeps working. A child's own
// margin on that side is read once (--fgm*) and added, as native gap adds to margins. An auto margin on that very side is left alone
// (data-fgk names a child's auto sides): the next item then carries the gap on its leading side.
// data-fgx marks children that take no gap: absolutely/fixed positioned, display:none, and the last in-flow child.
// Text runs are flex items too: an element right after one carries data-fgt (gap on its leading side).

const MODES = ['r', 'rr', 'c', 'cr', 'w'] as const;
type Mode = (typeof MODES)[number];

const CSS = `
html.no-flexgap [data-fg=r]>[data-fgp]:not([data-fgx]):not([data-fgk~=right]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=rr]>[data-fgp]:not([data-fgx]):not([data-fgk~=left]){margin-left:calc(var(--fgpc) + var(--fgml,0px))!important}
html.no-flexgap [data-fg=c]>[data-fgp]:not([data-fgx]):not([data-fgk~=bottom]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
html.no-flexgap [data-fg=cr]>[data-fgp]:not([data-fgx]):not([data-fgk~=top]){margin-top:calc(var(--fgpr) + var(--fgmt,0px))!important}
html.no-flexgap [data-fg=w]>[data-fgp]:not([data-fgx]):not([data-fgk~=right]):not([data-fge]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=w]>[data-fgp]:not([data-fgx]):not([data-fgk~=bottom]):not([data-fgb]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
html.no-flexgap [data-fg=w][data-fgpb]::before,html.no-flexgap [data-fg=w][data-fgpa]::after{margin-bottom:var(--fgself-r)!important}
html.no-flexgap [data-fg=r]>[data-fgp][data-fgt]:not([data-fgk~=left]),html.no-flexgap [data-fg=w]>[data-fgp][data-fgt]:not([data-fgk~=left]){margin-left:calc(var(--fgpc) + var(--fgml,0px))!important}
html.no-flexgap [data-fg=rr]>[data-fgp][data-fgt]:not([data-fgk~=right]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=c]>[data-fgp][data-fgt]:not([data-fgk~=top]){margin-top:calc(var(--fgpr) + var(--fgmt,0px))!important}
html.no-flexgap [data-fg=cr]>[data-fgp][data-fgt]:not([data-fgk~=bottom]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
`;
// ?flexgap=sim on a modern engine: turn native flex gap off on the containers this module handles and run the fallback,
// so its layout can be compared against the native one (tests/e2e flexgap check).
const SIM_CSS = `html.flexgap-sim [data-fg]{column-gap:0!important;row-gap:0!important}`;

/** Top-level selector list split (commas inside :not(...) / attribute values stay put). */
export function splitSelectors(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === quote && text[i - 1] !== '\\') quote = ''; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  out.push(text.slice(start).trim());
  return out.filter(Boolean);
}

/** Which layout a flex container needs, or null when it has no gap to fake. */
export function modeFor(direction: string, wrap: string, cg: number, rg: number): Mode | null {
  const isWrap = wrap === 'wrap' || wrap === 'wrap-reverse';
  if (isWrap && !direction.startsWith('column')) return cg > 0 || rg > 0 ? 'w' : null;
  if (direction === 'row') return cg > 0 ? 'r' : null;
  if (direction === 'row-reverse') return cg > 0 ? 'rr' : null;
  if (direction === 'column') return rg > 0 ? 'c' : null;
  if (direction === 'column-reverse') return rg > 0 ? 'cr' : null;
  return null;
}

function px(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

let selector = '';
/** the sides of an item that the stylesheets can make auto (`margin-left: auto` pushes it to the far side), each as a selector list */
const SIDES = { top: ['margin-top', 'margin-block-start'], right: ['margin-right', 'margin-inline-end'], bottom: ['margin-bottom', 'margin-block-end'], left: ['margin-left', 'margin-inline-start'] } as const;
type Side = keyof typeof SIDES;
const sideNames = Object.keys(SIDES) as Side[];
const autoSelector: Record<Side, string> = { top: '', right: '', bottom: '', left: '' };
/** where the gap goes on the item before it, and on the item after it when that one can't take it */
const TRAIL: Record<Mode, Side> = { r: 'right', rr: 'left', c: 'bottom', cr: 'top', w: 'right' };
let harvested = -1;

function collect(rules: CSSRuleList, into: Set<string>, auto: Record<Side, Set<string>>): void {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.type === 1) {
      const sr = r as CSSStyleRule;
      const s = sr.style;
      if (s.getPropertyValue('column-gap') || s.getPropertyValue('row-gap') || s.getPropertyValue('gap')) {
        for (const part of splitSelectors(sr.selectorText)) if (!part.includes('::')) into.add(part);
      }
      for (const side of sideNames) if (SIDES[side].some((m) => s.getPropertyValue(m) === 'auto')) {
        for (const part of splitSelectors(sr.selectorText)) if (!part.includes('::')) auto[side].add(part);
      }
    } else if ('cssRules' in r) {
      try { collect((r as CSSGroupingRule).cssRules, into, auto); } catch { /* cross-origin or odd rule */ }
    }
  }
}

/** Every selector (from loaded stylesheets) that sets a gap, as one querySelectorAll list. Re-read when sheets change. */
function harvest(): void {
  const sheets = document.styleSheets;
  if (sheets.length === harvested) return;
  harvested = sheets.length;
  const found = new Set<string>();
  const auto = { top: new Set<string>(), right: new Set<string>(), bottom: new Set<string>(), left: new Set<string>() };
  for (let i = 0; i < sheets.length; i++) {
    try { collect(sheets[i].cssRules, found, auto); } catch { /* cross-origin sheet */ }
  }
  const frag = document.createDocumentFragment();
  const valid = (list: Iterable<string>, seed: string[]) => {
    for (const sel of list) {
      try { frag.querySelector(sel); seed.push(sel); } catch { /* selector this engine can't run (it never applied either) */ }
    }
    return seed.join(',');
  };
  selector = valid(found, ['[style*="gap"]']);
  for (const side of sideNames) autoSelector[side] = valid(auto[side], []);
}

/** the sides on which this item has an auto margin (which computes as a used length, so it is told from the rules) */
function autoSides(c: HTMLElement | SVGElement): Side[] {
  return sideNames.filter((side) => c.style.getPropertyValue(`margin-${side}`) === 'auto' || (autoSelector[side] && c.matches(autoSelector[side])));
}

function clear(el: HTMLElement): void {
  el.removeAttribute('data-fg');
  for (let c = el.firstElementChild; c; c = c.nextElementSibling) { c.removeAttribute('data-fgx'); c.removeAttribute('data-fgt'); }
}

let sim = false;

function fix(el: Element): void {
  if (!(el instanceof HTMLElement)) return;
  const cs = getComputedStyle(el);
  const flex = cs.display === 'flex' || cs.display === 'inline-flex';
  // sim: the override zeroes the native gap on handled containers, so read it back from where the first pass kept it
  let columnGap = cs.columnGap;
  let rowGap = cs.rowGap;
  if (sim && el.dataset.fgsim) [columnGap, rowGap] = el.dataset.fgsim.split('|');
  const mode = flex ? modeFor(cs.flexDirection, cs.flexWrap, px(columnGap), px(rowGap)) : null;
  if (!mode) {
    if (el.hasAttribute('data-fg')) clear(el);
    return;
  }
  if (el.getAttribute('data-fg') !== mode) el.setAttribute('data-fg', mode);
  const cg = columnGap === 'normal' ? '0px' : columnGap;
  const rg = rowGap === 'normal' ? '0px' : rowGap;
  if (sim && !el.dataset.fgsim) el.dataset.fgsim = `${cg}|${rg}`;
  // Flex items in order: elements, plus runs of non-blank text (each run is an anonymous flex item that the gap also spaces).
  // An element followed by another item gets the gap after it; an element right after a text run also gets it before it (data-fgt).
  let lastEl: Element | null = null;
  let tailText = false;
  let prevText = false;
  let prevKeep = false; // a child whose margin on the gap's side is auto takes no gap itself, so the item after it carries it on its leading side
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) {
      if (n.textContent && n.textContent.trim()) { prevText = true; tailText = true; prevKeep = false; }
      continue;
    }
    if (n.nodeType !== 1) continue;
    const c = n as Element;
    // the sizes go on each child (custom properties inherit, so a child that is itself a container would hide ours)
    if (c instanceof HTMLElement || c instanceof SVGElement) {
      const first = !c.hasAttribute('data-fgp');
      // (looked at again on every pass for the few that have one: `:last-child { margin-right: auto }` moves on when an item is added)
      const autos = first || c.hasAttribute('data-fgk') ? autoSides(c) : [];
      if (autos.length) c.setAttribute('data-fgk', autos.join(' '));
      else c.removeAttribute('data-fgk');
      if (first) {
        // first sight: our rules only match children marked data-fgp, so this reads the child's own margins
        const m = getComputedStyle(c);
        const own = (side: Side, v: string) => (px(v) && !autos.includes(side) ? v : '0px'); // always set: custom properties inherit
        c.style.setProperty('--fgmt', own('top', m.marginTop));
        c.style.setProperty('--fgmr', own('right', m.marginRight));
        c.style.setProperty('--fgmb', own('bottom', m.marginBottom));
        c.style.setProperty('--fgml', own('left', m.marginLeft));
        c.setAttribute('data-fgp', '');
      }
      if (c.style.getPropertyValue('--fgpc') !== cg) c.style.setProperty('--fgpc', cg);
      if (c.style.getPropertyValue('--fgpr') !== rg) c.style.setProperty('--fgpr', rg);
    }
    const ccs = getComputedStyle(c);
    const out = ccs.display === 'none' || ccs.position === 'absolute' || ccs.position === 'fixed';
    toggle(c, 'data-fgx', out);
    toggle(c, 'data-fgt', !out && (prevText || prevKeep));
    const keep = (c.getAttribute('data-fgk') ?? '').split(' ').includes(TRAIL[mode]);
    if (!out) { lastEl = c; prevText = false; tailText = false; prevKeep = keep; }
  }
  if (lastEl && mode !== 'w' && !tailText) lastEl.setAttribute('data-fgx', '');
  if (mode === 'w') wraps.add(el);
}

function toggle(e: Element, attr: string, on: boolean): void {
  if (on !== e.hasAttribute(attr)) { if (on) e.setAttribute(attr, ''); else e.removeAttribute(attr); }
}

const wraps = new Set<HTMLElement>();

/** Wrap containers: find where each line ends (layout reads batched for the whole set, after every write above). Lines come from
 * where the items really sit (CSS `order` can move them away from DOM order): an item starts a new line when its top is at or
 * below the bottom of the line so far. Line ends lose their right margin, the last line its bottom margin. A ::before / ::after
 * flex item that takes a whole line (a forced line break) gets a row gap of its own (data-fgpb / data-fgpa). Marks change the
 * layout they were read from, so the read repeats once if a pass moved anything. */
function settleWraps(): void {
  const all = [...wraps];
  wraps.clear();
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    const kidsOf = all.map((el) => Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasAttribute('data-fgx')));
    const rects = kidsOf.map((kids) => kids.map((k) => k.getBoundingClientRect()));
    const pseudo = all.map((el) => [pseudoLine(el, '::before'), pseudoLine(el, '::after')]);
    kidsOf.forEach((kids, i) => {
      const r = rects[i];
      const idx = kids.map((_, j) => j).sort((a, b) => r[a].top - r[b].top || r[a].left - r[b].left);
      const lines: number[][] = [];
      let bottom = -Infinity;
      for (const j of idx) {
        if (!lines.length || r[j].top >= bottom - 0.5) { lines.push([j]); bottom = r[j].bottom; }
        else { lines[lines.length - 1].push(j); bottom = Math.max(bottom, r[j].bottom); }
      }
      const end = new Set(lines.map((line) => line.reduce((m, j) => (r[j].left > r[m].left ? j : m), line[0])));
      const last = new Set(lines.length ? lines[lines.length - 1] : []);
      kids.forEach((k, j) => {
        changed = mark(k, 'data-fge', end.has(j)) || changed;
        changed = mark(k, 'data-fgb', last.has(j)) || changed;
      });
      const el = all[i];
      changed = mark(el, 'data-fgpb', pseudo[i][0]) || changed;
      changed = mark(el, 'data-fgpa', pseudo[i][1]) || changed;
      if (pseudo[i][0] || pseudo[i][1]) el.style.setProperty('--fgself-r', sim && el.dataset.fgsim ? el.dataset.fgsim.split('|')[1] : getComputedStyle(el).rowGap);
    });
    if (!changed) break;
  }
}

/** A ::before / ::after that is an in-flow flex item spanning the whole line (flex-basis or width 100%): a forced line break. */
function pseudoLine(el: HTMLElement, which: '::before' | '::after'): boolean {
  const ps = getComputedStyle(el, which);
  if (ps.content === 'none' || ps.content === 'normal' || ps.display === 'none' || ps.position === 'absolute' || ps.position === 'fixed') return false;
  return ps.flexBasis === '100%' || ps.width === `${el.clientWidth}px` || ps.width === '100%';
}

function mark(e: Element, attr: string, on: boolean): boolean {
  if (e.hasAttribute(attr) === on) return false;
  toggle(e, attr, on);
  return true;
}

function fixWithin(root: Element): void {
  if (!selector) return;
  if (root.matches(selector)) fix(root);
  const found = root.querySelectorAll(selector);
  for (let i = 0; i < found.length; i++) fix(found[i]);
}

let started = false;

/** Install the fallback when the engine has no flex gap (or ?flexgap=sim). Returns whether it is active. */
export function startFlexGapFallback(): boolean {
  if (started || typeof document === 'undefined') return started;
  sim = /[?&]flexgap=sim\b/.test(location.search);
  if (!sim && hasFlexGap()) return false;
  started = true;
  // the fallback's custom properties describe one element each: never let a child pick up its parent's value
  // (--fgself-r stays inheritable: the container's own ::before / ::after read it)
  const reg = (window.CSS as unknown as { registerProperty?: (d: object) => void } | undefined)?.registerProperty;
  if (reg) for (const name of ['--fgpc', '--fgpr', '--fgmt', '--fgmr', '--fgmb', '--fgml']) {
    try { reg.call(window.CSS, { name, syntax: '<length>', inherits: false, initialValue: '0px' }); } catch { /* already registered */ }
  }
  const html = document.documentElement;
  html.classList.add('no-flexgap');
  if (sim) html.classList.add('flexgap-sim');
  const style = document.createElement('style');
  style.textContent = CSS + (sim ? SIM_CSS : '');
  document.head.appendChild(style);

  const roots = new Set<Element>();
  let full = true;
  let queued = false;
  const run = () => {
    queued = false;
    harvest();
    if (full) { full = false; roots.clear(); fixWithin(html); }
    else { for (const r of roots) if (r.isConnected) fixWithin(r); roots.clear(); }
    if (wraps.size) settleWraps();
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(run); } };

  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') {
        if (m.target === html || m.target === document.body) full = true;
        else roots.add(m.target as Element);
        continue;
      }
      // a container's children changed: re-mark its last in-flow child; new subtrees: look for containers inside
      if (m.target instanceof Element && m.target.hasAttribute('data-fg')) roots.add(m.target);
      m.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        const e = n as Element;
        if (e.tagName === 'STYLE' || e.tagName === 'LINK') { full = true; e.addEventListener('load', () => { full = true; queue(); }, { once: true }); }
        else roots.add(e);
      });
    }
    queue();
  }).observe(html, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  let t = 0;
  addEventListener('resize', () => { clearTimeout(t); t = window.setTimeout(() => { full = true; queue(); }, 150); });
  queue();
  return true;
}

export { hasFlexGap };
export const __test = { MODES };
