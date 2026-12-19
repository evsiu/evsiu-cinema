// The title colour rule, tested on the kinds of art that broke it (12 Dec 2026 audit of 3,542 real posters/backdrops + 1,951 logos from
// the live library: scripts/colour-audit). Edison asked: "do we have set rules that we have tested everywhere to make sure it works all
// the time". One rule (fx/loaderPalette analyseRgba) gives every title ONE hue, read from ONE picture (fx/titleHue titleColourArt), and
// every colour use (bubble loader, Preparing screen, glow, glass rim, progress, day-theme wash, Live tiles) takes it from there.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyseRgba, behindOf, contentPalette, contrast, hueFill, luminance, titleColourArt } from '../../web/src/fx/loaderPalette';


// ---- synthetic 24x24 art (the size the app samples) ----
type RGBA = [number, number, number, number];
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const art = (px: (i: number) => RGBA): number[] => Array.from({ length: 576 }, (_, i) => px(i)).flat();
const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const fromHsl = (h: number, s: number, l: number): [number, number, number] => {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0) * 255, f(8) * 255, f(4) * 255];
};
/** black and white film, with the faint colour noise a JPEG leaves */
const bw = () => art(() => { const v = rnd() * 255; return [clamp(v + (rnd() - 0.5) * 6), clamp(v + (rnd() - 0.5) * 6), clamp(v + (rnd() - 0.5) * 6), 255]; });
/** a muted colour grade (Heat's steel blue, Avatar's teal): low saturation everywhere, one hue */
const graded = (h: number) => art(() => { const [r, g, b] = fromHsl(h, 0.28, 0.15 + rnd() * 0.5); return [clamp(r), clamp(g), clamp(b), 255]; });
/** a small vivid accent on black and white (Alien's green egg): 4% of the picture */
const accent = (h: number) => art((i) => (i % 25 === 0 ? [...fromHsl(h, 0.9, 0.5).map(clamp), 255] as RGBA : (() => { const v = rnd() * 60; return [v, v, v, 255] as RGBA; })()));
const flat = (h: number, s = 0.8, l = 0.45) => art(() => { const [r, g, b] = fromHsl(h + (rnd() - 0.5) * 6, s, l + (rnd() - 0.5) * 0.2); return [clamp(r), clamp(g), clamp(b), 255]; });
const hueDist = (a: number, b: number) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

describe('one hue per picture', () => {
  it('black and white (with JPEG colour noise) has no hue', () => {
    for (let k = 0; k < 20; k++) expect(analyseRgba(bw()).gray).toBe(true);
  });
  it('white, black and see-through-only pictures have no hue', () => {
    expect(analyseRgba(art(() => [245, 245, 245, 255])).gray).toBe(true);
    expect(analyseRgba(art(() => [4, 4, 6, 255])).gray).toBe(true);
    expect(analyseRgba(art(() => [0, 0, 0, 0])).gray).toBe(true);
    // a white channel logo on transparency
    expect(analyseRgba(art((i) => (i % 3 ? [0, 0, 0, 0] : [250, 250, 250, 255]))).gray).toBe(true);
  });
  it('a muted colour grade keeps its hue (used to read as grey: 1 in 3 "grey" backdrops were really graded colour)', () => {
    for (const h of [200, 175, 30, 120, 280]) {
      const a = analyseRgba(graded(h));
      expect(a.gray, `hue ${h}`).toBe(false);
      expect(hueDist(a.hue, h), `hue ${h}`).toBeLessThan(12);
    }
  });
  it('a small vivid accent on black and white gives the accent colour', () => {
    const a = analyseRgba(accent(125));
    expect(a.gray).toBe(false);
    expect(hueDist(a.hue, 125)).toBeLessThan(8);
  });
  it('the hue is the picture\'s own, not rounded to a 30-degree step (pure red stays red, not orange-red)', () => {
    for (let h = 0; h < 360; h += 10) expect(hueDist(analyseRgba(flat(h)).hue, h), `hue ${h}`).toBeLessThan(5);
  });
  it('a little skin does not outvote the picture\'s colour', () => {
    const a = analyseRgba(art((i) => (i % 5 < 2 ? [217, 160, 122, 255] : [...fromHsl(215, 0.65, 0.45).map(clamp), 255] as RGBA)));
    expect(hueDist(a.hue, 215)).toBeLessThan(10);
  });
  it('a coloured logo on transparency takes the logo\'s colour', () => {
    const a = analyseRgba(art((i) => (i % 3 ? [0, 0, 0, 0] : [220, 30, 40, 255])));
    expect(a.gray).toBe(false);
    expect(hueDist(a.hue, 357)).toBeLessThan(6);
  });
});

describe('every colour made from a hue reads', () => {
  const hues = Array.from({ length: 72 }, (_, k) => k * 5);
  it('the bubble loader clears 3:1 on black and on a bright paused frame, for every hue', () => {
    const white = art(() => [240, 240, 240, 255]);
    for (const h of hues) {
      const a = { hue: h, gray: false, avgL: 0.1, avgHex: '#202020' };
      expect(contrast(contentPalette(a, null)[0]!, '#000000'), `hue ${h}`).toBeGreaterThanOrEqual(3);
      const behind = behindOf(white, 24, 24, 0.45);
      expect(contrast(contentPalette(a, behind)[0]!, behind.hi), `hue ${h} on a bright frame`).toBeGreaterThanOrEqual(3);
    }
  });
  it('a progress fill is never dimmer than the default one it replaces, and stays a colour', () => {
    const def = contrast('#64d2ff', '#000000');
    for (const h of hues) {
      const c = hueFill(h);
      expect(contrast(c, '#000000'), `hue ${h} ${c}`).toBeGreaterThanOrEqual(def - 1.25);
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), `hue ${h} ${c} is grey`).toBeGreaterThan(60);
    }
  });
  it('the fill brightness no longer swings 5x with the hue (a fixed 62% lightness made blue 3x darker than yellow)', () => {
    const l = hues.map((h) => luminance(hueFill(h)));
    expect(Math.max(...l) / Math.min(...l)).toBeLessThan(1.8);
  });
});

describe('one picture per title, one rule everywhere', () => {
  const p = { kind: 'url' as const, url: '/api/img?p' };
  const b = { kind: 'url' as const, url: '/api/img?b' };
  it('the colour picture is the backdrop, the poster only when there is none', () => {
    expect(titleColourArt({ poster: p, backdrop: b })).toBe(b);
    expect(titleColourArt({ poster: p, backdrop: undefined as never })).toBe(p);
    expect(titleColourArt(null)).toBeUndefined();
  });
  const src = (f: string) => readFileSync(join('web/src', f), 'utf8');
  it('every title colour use reads the title\'s one picture', () => {
    // useArtHue on a title, HuedProgress and the loader hook all go through titleColourArt (Live reads the channel's logo)
    const files = ['components/Hero.tsx', 'pages/Title.tsx', 'components/cards.tsx', 'fx/useTitleLoaderPalette.ts'];
    for (const f of files) expect(src(f), f).toMatch(/titleColourArt\(/);
    for (const f of files) expect(src(f), `${f} reads a title's poster/backdrop for colour directly`).not.toMatch(/useArtHue\(\w+\.(poster|backdrop)\)|HuedProgress image=\{\w+\.(poster|backdrop)\}/);
    expect(src('components/LivePreviewStrip.tsx')).toMatch(/useHueMap\(favs\.map\(\(c\) => \(\{ id: c\.id, image: c\.logo \}\)\)\)/);
  });
  it('no second colour picker: the day wash and the Preparing accent take the same hue as the rest', () => {
    expect(src('components/ArtWash.tsx')).not.toMatch(/paletteOf|getImageData/);
    expect(src('pages/Title.tsx')).toMatch(/<ArtWash hue=\{hue\} \/>/);
    expect(src('player/PrepareView.tsx')).toMatch(/const tint = loaderPal\[0\]/);
    expect(src('player/PrepareView.tsx')).not.toMatch(/paletteFor\(/);
  });
  it('pictures are only read back by the known samplers (anything new must join this rule or say why it is not a title colour)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : /\.(ts|tsx)$/.test(n) ? [f] : []; });
    const readers = walk('web/src').filter((f) => /getImageData\(/.test(readFileSync(f, 'utf8'))).map((f) => f.replace(/\\/g, '/').replace('web/src/', '')).sort();
    expect(readers).toEqual([
      'art/heroShade.ts', // brightness under the hero copy (shade strength), no colour
      'components/Brands.tsx', // is a brand logo white or coloured (legibility), no colour
      'components/ChannelLogo.tsx', // the ground a channel logo sits on (legibility)
      'components/PreviewPlayer.tsx', // letterbox bars in a trailer
      'components/ambient.ts', // the picture's own soft light, three regions (page backdrop glow, person page aura): not a title colour
      'components/seasonTone.ts', // scrim strength under tile labels
      'components/sportsArt.tsx', // is a league logo too dark for its dark tile (legibility), no colour
      'fx/artPalette.ts', // THE title colour
      'player/Player.tsx', // what is behind the loader (brightness for contrast)
      'player/adCover.ts', // ad window detection
    ]);
  });
});
