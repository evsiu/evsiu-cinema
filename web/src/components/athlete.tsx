// Shared pieces of the player and team pages (sports redesign): team-colour helpers, the count-up number, the pop-out cutout,
// (the count-up number, radar chart, mirrored bars and split averages are in athleteCharts.tsx: only the player and team pages load them). Everything is plain SVG / CSS (transform + opacity animations only, so it
// stays cheap on the Fire TV WebView) and every animation is switched off for prefers-reduced-motion in athlete.css.
import '../styles/sports-people.css';
import { usePortrait } from './portrait';
import { useState } from 'react';
import { initialsOf } from '../../../shared/sports-ui';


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
/** a style object that sets the hero colour variables */
export const heroVars = (color?: string, alt?: string): React.CSSProperties => {
  const c = heroColors(color, alt);
  return { ['--a' as string]: c.a, ['--h' as string]: c.h, ['--ar' as string]: c.ar, ['--hr' as string]: c.hr };
};

/** ESPN's "full" headshots are transparent PNGs of the player alone: those stand up out of the card instead of sitting in a circle */
export const isCutout = (src?: string): boolean => !!src && (/espncdn\.com\/.*\/players\/full\//.test(src) || /\/silhouette\.png$/.test(src) || /^data:image\/svg\+xml.*viewBox%3D%220%200%20300%20400%22/.test(src) || /\/api\/img\/portrait\/[^?]+\?[^#]*kind=cutout/.test(src));
export const initials = initialsOf;

/** the player's picture: a pop-out cutout (transparent PNG), else a headshot in a circle, else initials */
export function Face({ src: raw, name, height, className = '' }: { src?: string; name: string; height: number; className?: string }) {
  const [bad, setBad] = useState(false);
  const src = usePortrait(raw, height * 0.8);
  if (src && !bad && isCutout(src)) return <img className={`ap-cutout ${className}`} src={src} width={Math.round(height * 0.8)} height={height} alt={name} loading="lazy" decoding="async" onError={() => setBad(true)} />;
  if (src && !bad) return <img className={`ap-circle ${className}`} src={src} width={height * 0.62} height={height * 0.62} alt={name} loading="lazy" decoding="async" onError={() => setBad(true)} />;
  // no picture (or a miss, or a kids profile): initials in the team colour, same size as a photo so nothing shifts
  // no photo is a neutral badge in the team colour with the initials: never a body figure (sports-people.css)
  if (height >= 200) return <span className={`pe-ini face ${className}`} role="img" aria-label={name} style={{ width: Math.round(height * 0.56), height: Math.round(height * 0.56), fontSize: height * 0.2 }}><b>{initials(name)}</b></span>;
  return <span className={`ap-circle ph ap-silh ${className}`} role="img" aria-label={name} style={{ width: height * 0.62, height: height * 0.62, fontSize: height * 0.2 }}><b>{initials(name)}</b></span>;
}

export const num = (v?: string | number) => Number.parseFloat(String(v ?? '').replace(/,/g, ''));
export const isNum = (v: string) => /^-?\d+(\.\d+)?$/.test(v.trim());
