// PostCSS pass that keeps the stylesheet working on the oldest engine we ship to: Samsung Tizen 6.5 (Chromium 85).
// - selector lists that mix :focus-visible (Chromium 86) with other selectors are split, because one unknown
//   pseudo-class drops the whole rule (and with it the D-pad focus styles)
// - `inset` (Chromium 87) is rewritten to top/right/bottom/left
// - `aspect-ratio` (Chromium 88): explicit heights in an @supports-not block in app.css (checked by the audit test)
// - `color-mix()` (Chromium 111) needs a plain colour declared before it (checked by the CSS audit test)
const MODERN_PSEUDO = /:(focus-visible|has|is|where)\(|:focus-visible/;

export default function compat() {
  return {
    postcssPlugin: 'evsiu-compat',
    Rule(rule) {
      if (!rule.selectors || rule.selectors.length < 2) return;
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
