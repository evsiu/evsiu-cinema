// Synthetic art for the demo data and the tests (nothing is fetched): a league / team mark and a portrait cutout, as inline SVG.
// The portrait is a flat, clearly-drawn stand-in for a photo (face, hair, shirt in the team colour). Live data never uses it: a missing real photo draws
// the initials badge instead (components/sportsArt.tsx), never a body figure.
const hash = (s: string): number => { let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
const uri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;
const hex = (c?: string) => (c && /^[0-9a-f]{6}$/i.test(c) ? c : '4a5568');
const SKIN = ['f1c9a5', 'e0ac80', 'c68642', '8d5524', '6b4226'];
const HAIR = ['1b1b1b', '3a2a1a', '6b4a2b', 'b08a4a', '2a2a2e'];

/** a league / team mark: a ring and the letters, in a colour taken from the name when none is given */
export function mockLogo(label: string, color?: string): string {
  const c = color ? hex(color) : ['c8102e', '1d4ed8', '0f766e', '7c3aed', 'b45309', '0e7490'][hash(label) % 6]!;
  const t = label.slice(0, 3).toUpperCase();
  return uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><circle cx="60" cy="60" r="54" fill="#${c}"/><circle cx="60" cy="60" r="46" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="5"/><text x="60" y="72" text-anchor="middle" font-family="system-ui,sans-serif" font-size="${t.length > 2 ? 34 : 42}" font-weight="500" fill="#fff">${t}</text></svg>`);
}

/** a synthetic athlete cutout (transparent PNG-like, 3:4) in the team colour */
export function mockCutout(name: string, color?: string): string {
  const h = hash(name), c = hex(color ?? ['c8102e', '1d4ed8', '0f766e', '7c3aed', 'b45309', '0e7490'][h % 6]);
  const skin = SKIN[h % SKIN.length]!, hair = HAIR[(h >> 3) % HAIR.length]!;
  return uri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><path d="M20 400c0-86 46-122 100-132h60c54 10 100 46 100 132z" fill="#${c}"/><path d="M118 268h64l-32 44z" fill="#fff" fill-opacity=".9"/><rect x="128" y="214" width="44" height="60" rx="14" fill="#${skin}"/><ellipse cx="150" cy="156" rx="58" ry="70" fill="#${skin}"/><path d="M92 150c-6-62 34-86 66-84 36 2 56 30 50 84-12-30-30-44-58-44s-46 14-58 44z" fill="#${hair}"/><circle cx="128" cy="164" r="6" fill="#222"/><circle cx="172" cy="164" r="6" fill="#222"/><path d="M130 198q20 14 40 0" stroke="#7a3b2e" stroke-width="5" fill="none" stroke-linecap="round"/></svg>`);
}
