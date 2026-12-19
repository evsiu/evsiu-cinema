// Batch 2 motion kit: the Effects resolver, the digit-roll diff, and a scan of every stylesheet for repainting keyframes.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFx, isFxPref, FX_PREFS } from '../../web/src/app/fx';
import { changedFromRight } from '../../web/src/components/Roll';

const env = (o: Partial<{ reducedMotion: boolean; tv: boolean; lowEnd: boolean }> = {}) => ({ reducedMotion: false, tv: false, lowEnd: false, ...o });

describe('Effects resolver', () => {
  it('Auto: Full on a fast desktop/phone', () => expect(resolveFx('auto', env())).toBe('full'));
  it('Auto: Lite on a TV layout', () => expect(resolveFx('auto', env({ tv: true }))).toBe('lite'));
  it('Auto: Lite on a low-end device (few cores / slow frames)', () => expect(resolveFx('auto', env({ lowEnd: true }))).toBe('lite'));
  it('Auto: Off when the system asks for reduced motion (even on a TV)', () => {
    expect(resolveFx('auto', env({ reducedMotion: true }))).toBe('off');
    expect(resolveFx('auto', env({ reducedMotion: true, tv: true }))).toBe('off');
  });
  it('an explicit choice always wins, reduced motion or not', () => {
    for (const p of ['full', 'lite', 'off'] as const) {
      expect(resolveFx(p, env({ reducedMotion: true, tv: true }))).toBe(p);
      expect(resolveFx(p, env())).toBe(p);
    }
  });
  it('knows the four stored values and rejects others', () => {
    for (const p of FX_PREFS) expect(isFxPref(p)).toBe(true);
    for (const v of ['', 'high', null, undefined, 1, true]) expect(isFxPref(v)).toBe(false);
  });
});

describe('digit roll diff', () => {
  it('marks only the digits that changed', () => {
    expect(changedFromRight('12', '13')).toEqual([false, true]);
    expect(changedFromRight('7', '7')).toEqual([false]);
  });
  it('9 -> 10 rolls both digits (counted from the right)', () => expect(changedFromRight('9', '10')).toEqual([true, true]));
  it('10 -> 9 rolls the one digit left', () => expect(changedFromRight('10', '9')).toEqual([true]));
  it('empty to a value rolls everything', () => expect(changedFromRight('', '21')).toEqual([true, true]));
});

describe('keyframes animate only the compositor properties', () => {
  const dir = join(__dirname, '../../web/src/styles');
  const bad = /(box-shadow|background-position|background|filter|width|height|top|left|right|bottom|margin|padding|border|outline|color|font-size|letter-spacing|clip-path|inset)\s*:/;
  // one-shot SVG draw-ins (stroke-dashoffset) are the only exception: tiny, run once, never loop
  const DRAW = new Set(['fx-draw-in', 'sp-ring', 'f1-draw']);
  const found: { file: string; name: string; prop: string }[] = [];
  const names: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
    const css = readFileSync(join(dir, file), 'utf8');
    for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      let i = m.index! + m[0].length;
      let d = 1;
      while (d && i < css.length) d += (css[i] === '{' ? 1 : 0) - (css[i] === '}' ? 1 : 0), i++;
      const body = css.slice(m.index! + m[0].length, i);
      names.push(m[1]!);
      const p = bad.exec(body)?.[1] ?? (/stroke-dash/.test(body) && !DRAW.has(m[1]!) ? 'stroke-dash' : '');
      if (p) found.push({ file, name: m[1]!, prop: p });
    }
  }
  it('the seven repainting keyframes of the audit are gone', () => {
    for (const n of ['sx-shimmer', 'lg-sheen', 'tl-pulse', 'sg-flash', 'prep-node']) expect(names).not.toContain(n);
  });
  it('no keyframe animates box-shadow, background-position, filter, outline, size or position', () => expect(found).toEqual([]));
  it('the kit defines its shimmer, ping and rise', () => {
    for (const n of ['fx-sk', 'fx-ping', 'fx-rs', 'fx-d-in']) expect(names).toContain(n);
  });
});

describe('fx.css is Chromium 85 safe', () => {
  const css = readFileSync(join(__dirname, '../../web/src/styles/fx.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  it('uses none of aspect-ratio, inset, :is(), :has(), container queries, backdrop-filter', () => {
    expect(css).not.toMatch(/aspect-ratio|\binset\s*:|:is\(|:has\(|@container|backdrop-filter/);
  });
});
