// The custom properties our CSS animates need a declared type. They are declared here and not with `@property` in a
// stylesheet: Chromium 85 (Samsung TVs from 2022, Tizen 6.5) reads that rule and its page process crashes on it
// (blink::PropertyRegistry::DeclareProperty) on many page loads. Same result everywhere else.
export const CSS_PROPS = [
  { name: '--amb1', syntax: '<color>', inherits: true, initialValue: '#5a1a14' },
  { name: '--amb2', syntax: '<color>', inherits: true, initialValue: '#16204a' },
  { name: '--amb3', syntax: '<color>', inherits: true, initialValue: '#0f4a50' },
  { name: '--mp-a', syntax: '<angle>', inherits: false, initialValue: '0deg' },
];

export function registerCssProps(css: { registerProperty?: (d: (typeof CSS_PROPS)[number]) => void } | undefined = globalThis.CSS): void {
  for (const p of CSS_PROPS) {
    try {
      css?.registerProperty?.(p);
    } catch {
      /* already declared (hot reload), or not known here: the colour changes at once instead of fading */
    }
  }
}
