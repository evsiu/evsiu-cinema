// PostCSS pass that keeps the stylesheet working on the oldest engine we ship to: Samsung Tizen 6.5 (Chromium 85).
// - selector lists that mix :focus-visible (Chromium 86) with other selectors are split, because one unknown
//   pseudo-class drops the whole rule (and with it the D-pad focus styles)
// - `inset` (Chromium 87) is rewritten to top/right/bottom/left
// - `padding-inline`, `margin-block`, … (Chromium 87) are rewritten to their physical sides
// - an outline follows rounded corners only from Chromium 94: before that the focus ring is drawn as a shadow, which always did
// - `aspect-ratio` (Chromium 88): explicit heights in an @supports-not block in app.css (checked by the audit test)
// - `:is()` / `:where()` (Chromium 88) and `:not(:focus-visible)`: a spelled-out copy of the rule that only an engine without
//   them reads (@supports not selector(...)), so nothing changes anywhere else; see spellOut below
// - `color-mix()` (Chromium 111) needs a plain colour declared before it (checked by the CSS audit test); it moves into its own @supports,
//   because with a var() inside an old engine keeps the line and then paints nothing instead of using the one before
import postcss from 'postcss';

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

// Every other current engine knows these, so only what a Samsung TV can match is copied: it always has the TV layout
// and the night look (not always the plain glass: the Zidoo's own web view, Chromium 83, gets the clear one).
const NOT_ON_TV = /:not\(\.layout-tv\)|(?<!:not\()\[data-theme=['"]?day|:hover/;
const TYPE = /^(?:[a-z][\w-]*|\*)/i;
function splitTop(list) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && !depth) {
      out.push(list.slice(from, i).trim());
      from = i + 1;
    }
  }
  return [...out, list.slice(from).trim()];
}
const classWeight = (sel) => (sel.match(/[.[]|:(?!not\(|:)/g) ?? []).length;
/** the same selector without :is() / :where() / :not(:focus-visible), one per combination; null when it can't be written that way */
export function spellOut(sel) {
  const s = sel.replace(/:where\(:not\(:focus-visible\)\)|:not\(:focus-visible\)/g, '');
  const m = /:(?:is|where)\(/.exec(s);
  if (!m) return /:(focus-visible|has\()/.test(s) ? null : [s];
  let depth = 1;
  let end = m.index + m[0].length;
  for (; depth; end++) depth += s[end] === '(' ? 1 : s[end] === ')' ? -1 : 0;
  const before = s.slice(0, m.index);
  if ((before.match(/\(/g) ?? []).length !== (before.match(/\)/g) ?? []).length) return null; // inside a :not(): not a plain list
  const out = [];
  const arms = splitTop(s.slice(m.index + m[0].length, end - 1));
  // :is() weighs as much as its heaviest entry, so the lighter ones are brought up to it (`:not(._)` is a class that never exists)
  const heaviest = m[0] === ':is(' ? Math.max(...arms.map(classWeight)) : 0;
  for (const part of arms) {
    const arm = part + ':not(._)'.repeat(Math.max(0, heaviest - classWeight(part)));
    if (/[^\s>+~]$/.test(before) && TYPE.test(arm)) return null; // `.a:is(b)` would read `.ab`
    const rest = spellOut(before + arm + s.slice(end));
    if (!rest) return null;
    out.push(...rest);
  }
  return out;
}
// physical sides (the app is left-to-right only, so start = left and end = right): inset-inline-start is itself Chromium 87
const SIDES = { inline: ['left', 'right'], block: ['top', 'bottom'] };
const physical = (decl) => {
  const [box, axis, edge] = decl.prop.split('-');
  const name = (side) => (box === 'inset' ? side : `${box}-${side}`);
  const [a, z] = SIDES[axis];
  if (edge) decl.cloneBefore({ prop: name(edge === 'start' ? a : z) });
  else {
    const [start, end = start] = postcss.list.space(decl.value);
    decl.cloneBefore({ prop: name(a), value: start });
    decl.cloneBefore({ prop: name(z), value: end });
  }
  decl.remove();
};
const LOGICAL = Object.fromEntries(['margin', 'padding', 'inset'].flatMap((box) => ['inline', 'block'].flatMap((axis) => ['', '-start', '-end'].map((edge) => [`${box}-${axis}${edge}`, physical]))));
const FOCUSED = /\[data-focused|\.is-focused/;
const RINGED = Symbol('ringed');
const SPELLED = Symbol('spelled out');

export default function compat() {
  return {
    postcssPlugin: 'evsiu-compat',
    Rule(rule) {
      if (!rule.selectors) return;
      if (rule.selector.includes(':hover')) {
        const gated = rule.selectors.map(gateHover);
        if (gated.some((g, i) => g !== rule.selectors[i])) rule.selectors = gated;
      }
      if (!rule[SPELLED] && /:(is|where)\(|:not\(:focus-visible\)/.test(rule.selector) && (rule.parent?.type !== 'atrule' || /^(media|supports)$/.test(rule.parent.name))) {
        rule[SPELLED] = true;
        const plain = rule.selectors.filter((x) => /:(is|where)\(|:not\(:focus-visible\)/.test(x)).flatMap((x) => spellOut(x) ?? []).filter((x) => !NOT_ON_TV.test(x));
        if (plain.length) {
          const need = /:(is|where)\(/.test(rule.selector) ? ':is(a)' : ':focus-visible';
          const old = postcss.atRule({ name: 'supports', params: `not selector(${need})` });
          const copy = rule.clone({ selectors: [...new Set(plain)] });
          copy[SPELLED] = true;
          old.append(copy);
          rule.after(old);
        }
      }
      const ring = !rule[RINGED] && FOCUSED.test(rule.selector) && rule.nodes.find((d) => d.prop === 'outline' && /^\d/.test(d.value));
      if (ring) {
        rule[RINGED] = true;
        const [width, , ...colour] = postcss.list.space(ring.value);
        const inside = rule.nodes.some((d) => d.prop === 'outline-offset' && d.value.startsWith('-'));
        const own = rule.nodes.find((d) => d.prop === 'box-shadow' && d.value !== 'none');
        const old = postcss.atRule({ name: 'supports', params: 'not (accent-color: auto)' });
        const copy = postcss.rule({ selectors: rule.selectors });
        copy[RINGED] = true;
        copy.append({ prop: 'outline-color', value: 'transparent', important: true }, { prop: 'box-shadow', important: true, value: `${inside ? 'inset ' : ''}0 0 0 ${width} ${colour.join(' ')}${own ? `, ${own.value}` : ''}` });
        old.append(copy);
        rule.after(old);
      }
      const mixed = rule.nodes.filter((d) => d.type === 'decl' && d.value.includes('color-mix('));
      if (mixed.length && !/color-mix/.test(rule.parent?.params ?? '')) {
        const only = postcss.atRule({ name: 'supports', params: '(color: color-mix(in srgb, red, red))' });
        only.append(postcss.rule({ selectors: rule.selectors, nodes: mixed.map((d) => d.clone()) }));
        for (const d of mixed) d.remove();
        rule.after(only);
      }
      if (rule.selectors.length < 2) return;
      const modern = rule.selectors.filter((s) => MODERN_PSEUDO.test(s));
      if (!modern.length || modern.length === rule.selectors.length) return;
      const legacy = rule.selectors.filter((s) => !MODERN_PSEUDO.test(s));
      const clone = rule.clone({ selectors: modern });
      rule.selectors = legacy;
      rule.after(clone);
    },
    Declaration: {
      inset(decl) {
        // replace (not prepend): the minifier would otherwise drop the longhands as overridden by the shorthand
        const v = decl.value.split(/\s+/);
        const [t, r = t, b = t, l = r] = v;
        decl.cloneBefore({ prop: 'top', value: t });
        decl.cloneBefore({ prop: 'right', value: r });
        decl.cloneBefore({ prop: 'bottom', value: b });
        decl.cloneBefore({ prop: 'left', value: l });
        decl.remove();
      },
      ...LOGICAL,
    },
  };
}
compat.postcss = true;
