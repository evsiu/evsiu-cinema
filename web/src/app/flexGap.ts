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
// margin on that side is read once (--fgm*) and added, as native gap adds to margins; a child with an auto margin is skipped.
// data-fgx marks children that take no gap: absolutely/fixed positioned, display:none, and the last in-flow child.
// Text runs are flex items too: an element right after one carries data-fgt (gap on its leading side).

const MODES = ['r', 'rr', 'c', 'cr', 'w'] as const;
type Mode = (typeof MODES)[number];

const CSS = `
html.no-flexgap [data-fg=r]>[data-fgp]:not([data-fgx]):not([data-fgk]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=rr]>[data-fgp]:not([data-fgx]):not([data-fgk]){margin-left:calc(var(--fgpc) + var(--fgml,0px))!important}
html.no-flexgap [data-fg=c]>[data-fgp]:not([data-fgx]):not([data-fgk]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
html.no-flexgap [data-fg=cr]>[data-fgp]:not([data-fgx]):not([data-fgk]){margin-top:calc(var(--fgpr) + var(--fgmt,0px))!important}
html.no-flexgap [data-fg=w]>[data-fgp]:not([data-fgx]):not([data-fgk]):not([data-fge]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=w]>[data-fgp]:not([data-fgx]):not([data-fgk]):not([data-fgb]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
html.no-flexgap [data-fg=r]>[data-fgp][data-fgt]:not([data-fgk]),html.no-flexgap [data-fg=w]>[data-fgp][data-fgt]:not([data-fgk]){margin-left:calc(var(--fgpc) + var(--fgml,0px))!important}
html.no-flexgap [data-fg=rr]>[data-fgp][data-fgt]:not([data-fgk]){margin-right:calc(var(--fgpc) + var(--fgmr,0px))!important}
html.no-flexgap [data-fg=c]>[data-fgp][data-fgt]:not([data-fgk]){margin-top:calc(var(--fgpr) + var(--fgmt,0px))!important}
html.no-flexgap [data-fg=cr]>[data-fgp][data-fgt]:not([data-fgk]){margin-bottom:calc(var(--fgpr) + var(--fgmb,0px))!important}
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
let autoSelector = '';
let harvested = -1;

function collect(rules: CSSRuleList, into: Set<string>, auto: Set<string>): void {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.type === 1) {
      const sr = r as CSSStyleRule;
      const s = sr.style;
      if (s.getPropertyValue('column-gap') || s.getPropertyValue('row-gap') || s.getPropertyValue('gap')) {
        for (const part of splitSelectors(sr.selectorText)) if (!part.includes('::')) into.add(part);
      }
      if (['margin-top', 'margin-right', 'margin-bottom', 'margin-left'].some((m) => s.getPropertyValue(m) === 'auto')) {
        for (const part of splitSelectors(sr.selectorText)) if (!part.includes('::')) auto.add(part);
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
  const auto = new Set<string>();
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
  autoSelector = valid(auto, ['[style*="auto"]']);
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
  let prevKeep = false; // an auto-margin child takes no gap itself, so the item after it carries it on its leading side
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) {
      if (n.textContent && n.textContent.trim()) { prevText = true; tailText = true; prevKeep = false; }
      continue;
    }
    if (n.nodeType !== 1) continue;
    const c = n as Element;
    // the sizes go on each child (custom properties inherit, so a child that is itself a container would hide ours)
    if (c instanceof HTMLElement || c instanceof SVGElement) {
      if (!c.hasAttribute('data-fgp')) {
        // first sight: our rules only match children marked data-fgp, so this reads the child's own margins. An auto margin
        // (push to the far side) computes as a used length: such a child is left alone (data-fgk), its free space already
        // sits where the gap would go.
        if (autoSelector && c.matches(autoSelector)) c.setAttribute('data-fgk', '');
        else {
          const m = getComputedStyle(c);
          if (px(m.marginTop)) c.style.setProperty('--fgmt', m.marginTop);
          if (px(m.marginRight)) c.style.setProperty('--fgmr', m.marginRight);
          if (px(m.marginBottom)) c.style.setProperty('--fgmb', m.marginBottom);
          if (px(m.marginLeft)) c.style.setProperty('--fgml', m.marginLeft);
        }
        c.setAttribute('data-fgp', '');
      }
      if (c.style.getPropertyValue('--fgpc') !== cg) c.style.setProperty('--fgpc', cg);
      if (c.style.getPropertyValue('--fgpr') !== rg) c.style.setProperty('--fgpr', rg);
    }
    const ccs = getComputedStyle(c);
    const out = ccs.display === 'none' || ccs.position === 'absolute' || ccs.position === 'fixed';
    toggle(c, 'data-fgx', out);
    const keep = c.hasAttribute('data-fgk');
    toggle(c, 'data-fgt', !out && !keep && (prevText || prevKeep));
    if (!out) { lastEl = c; prevText = false; tailText = false; prevKeep = keep; }
  }
  if (lastEl && mode !== 'w' && !tailText) lastEl.setAttribute('data-fgx', '');
  if (mode === 'w') wraps.add(el);
}

function toggle(e: Element, attr: string, on: boolean): void {
  if (on !== e.hasAttribute(attr)) { if (on) e.setAttribute(attr, ''); else e.removeAttribute(attr); }
}

const wraps = new Set<HTMLElement>();

/** Wrap containers: find where each line ends (one layout read for the whole batch, after every write above). */
function settleWraps(): void {
  const all = [...wraps];
  wraps.clear();
  const kidsOf = all.map((el) => Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hasAttribute('data-fgx')));
  for (const kids of kidsOf) for (const k of kids) { k.removeAttribute('data-fge'); k.removeAttribute('data-fgb'); }
  // a new line starts where an item sits no further right than the one before it (row wrap, left to right)
  const lefts = kidsOf.map((kids) => kids.map((k) => k.offsetLeft));
  kidsOf.forEach((kids, i) => {
    const l = lefts[i];
    let lastLine = 0;
    for (let j = 1; j < kids.length; j++) if (l[j] <= l[j - 1]) lastLine = j;
    kids.forEach((k, j) => {
      if (j === kids.length - 1 || l[j + 1] <= l[j]) k.setAttribute('data-fge', '');
      if (j >= lastLine) k.setAttribute('data-fgb', '');
    });
  });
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
