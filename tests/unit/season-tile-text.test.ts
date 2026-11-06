// The season / holiday tile sets its label straight on the art (no plate): the scrim under it is solved per picture. This pins the maths for every
// scene in the app (rasterised for real) and for the worst cases, so a new scene that is too bright cannot ship with an unreadable label.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { SeasonScene } from '../../web/src/components/SeasonScene';
import { MAX_ALPHA, MIN_ALPHA, PROBE, SAFE_ALPHA, TARGET, contrast, luminance, solveAlpha, toneFromPixels, type RGB } from '../../web/src/components/seasonTone';
import { THEME_LABEL } from '../../shared/catalog/brands';
import type { SeasonTheme } from '../../shared/catalog/collections';

const raster = async (svg: string) => {
  const { data, info } = await sharp(Buffer.from(svg)).resize(PROBE.w, PROBE.h, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return toneFromPixels(data, info.width, info.height);
};
const flat = (c: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><rect width="320" height="180" fill="${c}"/></svg>`;
const under = (px: RGB, a: number): number => {
  const m = px.map((v) => v * (1 - a)) as RGB;
  return contrast(1, luminance(m[0], m[1], m[2]));
};

describe('season tile label: scrim solved per art', () => {
  const themes = Object.keys(THEME_LABEL) as SeasonTheme[];
  it.each(themes)('%s: the label beats the target on its brightest pixels', async (t) => {
    const svg = renderToStaticMarkup(createElement(SeasonScene, { theme: t })).replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ');
    const tone = await raster(svg);
    expect(tone.alpha).toBeGreaterThanOrEqual(MIN_ALPHA);
    expect(tone.alpha).toBeLessThanOrEqual(MAX_ALPHA);
    expect(under(tone.hi, tone.alpha)).toBeGreaterThanOrEqual(TARGET - 0.02);
  });
  it('pure white, bright snow and bright yellow are solved without hitting the ceiling', async () => {
    for (const c of ['#ffffff', '#e8f4ff', '#ffe14a']) {
      const t = await raster(flat(c));
      expect(t.alpha).toBeLessThan(MAX_ALPHA);
      expect(under(t.hi, t.alpha)).toBeGreaterThanOrEqual(TARGET - 0.02);
    }
  });
  it('a dark picture keeps the lightest scrim, a white one needs more', async () => {
    expect((await raster(flat('#0b0d12'))).alpha).toBe(MIN_ALPHA);
    expect((await raster(flat('#ffffff'))).alpha).toBeGreaterThan(0.4);
  });
  it('the scrim used before the picture is read is safe on pure white', () => {
    expect(under([255, 255, 255], SAFE_ALPHA)).toBeGreaterThanOrEqual(TARGET);
  });
  it('solveAlpha is monotonic: brighter art never gets a lighter scrim', () => {
    let prev = 0;
    for (let v = 0; v <= 255; v += 15) {
      const a = solveAlpha([v, v, v]).alpha;
      expect(a).toBeGreaterThanOrEqual(prev);
      prev = a;
    }
  });
});
