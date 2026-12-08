// PostCSS pass that keeps the stylesheet working on the oldest engine we ship to: Samsung Tizen 6.5 (Chromium 85).
// - selector lists that mix :focus-visible (Chromium 86) with other selectors are split, because one unknown
//   pseudo-class drops the whole rule (and with it the D-pad focus styles)
// - `inset` (Chromium 87) is rewritten to top/right/bottom/left
// - `aspect-ratio` (Chromium 88): explicit heights in an @supports-not block in app.css (checked by the audit test)
// - `color-mix()` (Chromium 111) needs a plain colour declared before it (checked by the CSS audit test)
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
    },
  };
}
compat.postcss = true;
