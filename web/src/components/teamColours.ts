// Team-colour maths for the sports pages, kept free of React and the DOM so unit tests can pin it.

const rgb = (hex: string): [number, number, number] => [0, 2, 4].map((i) => parseInt(hex.slice(i + 1, i + 3), 16)) as [number, number, number];
const lum = (hex: string) => { const [r, g, b] = rgb(hex); return (r * 299 + g * 587 + b * 114) / 1000; };
const hexOk = (x?: string) => (x && /^[0-9a-f]{6}$/i.test(x) ? `#${x.toLowerCase()}` : undefined);

/** the two colours a hero is washed with: a team colour that is neither near-black nor near-white leads; the other fills in.
 *  Returns hex plus "r,g,b" triplets so CSS can do rgba(var(--ar), .3) without colour-mix (not in Chromium 85) */
export function heroColors(color?: string, alt?: string): { a: string; h: string; ar: string; hr: string } {
  const c = hexOk(color), k = hexOk(alt);
  const good = (x?: string) => !!x && lum(x) > 28 && lum(x) < 215;
  const a = good(c) ? c! : good(k) ? k! : c && lum(c) >= 215 ? '#6b7385' : c ?? k ?? '#3a4a6b';
  const h = k && k !== a && (good(k) || !good(c)) ? k : c && c !== a ? c : '#1d2433';
  return { a, h, ar: rgb(a).join(','), hr: rgb(h).join(',') };
}

/**
 * the badge fill: the team colour, unless it is too dark to read as a disc on the dark page (Venezia's ESPN colour is #000000: the badge vanished and
 * only the letters showed, sports audit Dec 2026), then the neutral slate the page uses for a team without a colour
 */
export function badgeRgb(color?: string): string {
  const ar = heroColors(color).ar;
  const [r, g, b] = ar.split(',').map(Number) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 40 ? '58,74,107' : ar;
}

