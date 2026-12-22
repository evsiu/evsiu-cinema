import postcss from 'postcss';
// PostCSS pass that keeps the stylesheet working on the oldest engine we ship to: Samsung Tizen 6.5 (Chromium 85).
// - selector lists that mix :focus-visible (Chromium 86) with other selectors are split, because one unknown
//   pseudo-class drops the whole rule (and with it the D-pad focus styles)
// - `inset` (Chromium 87) is rewritten to top/right/bottom/left
// - logical box properties (margin-inline, padding-block, inset-inline, *-inline-start ...: Chromium 87) become their physical
//   sides. The app is left-to-right only, so start = left and end = right. Without this the Zidoo's WebView 83 and Tizen 6.5
//   drop them: Settings lost its centring and sports rows their side padding (measured in real Chromium 83, 19 Dec 2026).
// - `aspect-ratio` (Chromium 88): explicit heights in an @supports-not block in app.css (checked by the audit test)
// - `color-mix()` (Chromium 111) needs a plain colour declared before it (checked by the CSS audit test)
const LOGICAL = /^(margin|padding|inset)-(inline|block)(?:-(start|end))?$/;
/** Space-separated values, keeping calc(...)/var(...) groups whole. */
function splitValue(v) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of v.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
// :is() / :where() arrived in Chromium 88. Older engines (the Zidoo's WebView 83, Tizen 6.5 = 85) drop every rule that uses them,
// so for those engines alone each such rule gets a copy with the groups written out as a plain selector list, inside
// `@supports not selector(:is(a))` (selector() queries exist since Chromium 83; modern engines skip the copy, so nothing changes
// there). Rules with :is inside :not(...) or :has(...) are left alone (no plain equivalent).
const NO_IS = 'not selector(:is(a))';
function closeParen(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}
function splitTop(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
/** One selector with its :is()/:where() groups expanded into plain selectors, or null when it can't be (or would be huge). */
export function expandIs(sel, limit = 64) {
  const m = /:(is|where)\(/.exec(sel);
  if (!m) return [sel];
  const before = sel.slice(0, m.index);
  if (/:(not|has)\([^)]*$/.test(before)) return null; // inside :not( / :has(
  const open = m.index + m[0].length - 1;
  const close = closeParen(sel, open);
  if (close < 0) return null;
  const args = splitTop(sel.slice(open + 1, close));
  const out = [];
  for (const a of args) {
    const rest = expandIs(before + a + sel.slice(close + 1), limit);
    if (!rest) return null;
    out.push(...rest);
    if (out.length > limit) return null;
  }
  return out;
}
const MODERN_PSEUDO = /:(focus-visible|has|is|where)\(|:focus-visible/;

// One highlight at a time (8 Dec 2026): in D-pad / keyboard mode (html.kbd) the pointer's :hover must not light a second control. A page that
// scrolls under a resting mouse, or a remote's web view, left a hovered tile looking selected next to the focused one. Every :hover selector
// is gated on "not in kbd mode". Plain :not() (Chromium 85 safe, so no rule is split or duplicated): it adds one class + one element of
// specificity, which only matters while the pointer is in charge, where a hover rule is meant to win anyway.
const ROOT_HEAD = /^(html|:root)((?:[.#[:][^\s>+~]*)?)/;
export function gateHover(sel) {
  if (!sel.includes(':hover') || /\.kbd\b/.test(sel)) return sel;
  const m = ROOT_HEAD.exec(sel);
  if (m) return `${m[1]}${m[2]}:not(.kbd)${sel.slice(m[0].length)}`;
  return `html:not(.kbd) ${sel}`;
}

export default function compat() {
  return {
    postcssPlugin: 'evsiu-compat',
    Rule(rule) {
      if (!rule.selectors) return;
      if (rule.selector.includes(':hover')) {
        const gated = rule.selectors.map(gateHover);
        if (gated.some((g, i) => g !== rule.selectors[i])) rule.selectors = gated;
      }
      if (/:(is|where)\(/.test(rule.selector) && !(rule.parent?.type === 'atrule' && rule.parent.params === NO_IS)) {
        const plain = [];
        for (const sel of rule.selectors) {
          if (!/:(is|where)\(/.test(sel)) continue;
          const e = expandIs(sel);
          if (e) plain.push(...e.filter((x) => !MODERN_PSEUDO.test(x)));
        }
        if (plain.length) {
          const at = rule.clone({ selectors: [...new Set(plain)] });
          const wrap = postcss.atRule({ name: 'supports', params: NO_IS });
          wrap.append(at);
          rule.after(wrap);
        }
      }
      if (rule.selectors.length < 2) return;
      const modern = rule.selectors.filter((s) => MODERN_PSEUDO.test(s));
      if (!modern.length || modern.length === rule.selectors.length) return;
      const legacy = rule.selectors.filter((s) => !MODERN_PSEUDO.test(s));
      const clone = rule.clone({ selectors: modern });
      rule.selectors = legacy;
      rule.after(clone);
    },
    Declaration(decl) {
      if (decl.prop === 'inset') {
        // replace (not prepend): the minifier would otherwise drop the longhands as overridden by the shorthand
        const [t, r = t, b = t, l = r] = splitValue(decl.value);
        decl.cloneBefore({ prop: 'top', value: t });
        decl.cloneBefore({ prop: 'right', value: r });
        decl.cloneBefore({ prop: 'bottom', value: b });
        decl.cloneBefore({ prop: 'left', value: l });
        decl.remove();
        return;
      }
      const m = LOGICAL.exec(decl.prop);
      if (!m) return;
      const [, box, axis, edge] = m; // margin|padding|inset, inline|block, start|end|undefined
      const sides = axis === 'inline' ? ['left', 'right'] : ['top', 'bottom'];
      const name = (side) => (box === 'inset' ? side : `${box}-${side}`);
      if (edge) {
        decl.cloneBefore({ prop: name(edge === 'start' ? sides[0] : sides[1]) });
      } else {
        const [a, b = a] = splitValue(decl.value);
        decl.cloneBefore({ prop: name(sides[0]), value: a });
        decl.cloneBefore({ prop: name(sides[1]), value: b });
      }
      decl.remove();
    },
  };
}
compat.postcss = true;
