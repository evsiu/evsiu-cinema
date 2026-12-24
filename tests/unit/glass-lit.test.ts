// The highlight (the tab, sub-tab, filter or button you are on) is clear lit glass everywhere (Edison, 23 Dec 2026: "still matte"): styles/glass-lit.css.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f: string) => readFileSync(new URL(`../../web/src/${f}`, import.meta.url), 'utf8');
const css = read('styles/glass-lit.css').replace(/\/\*[\s\S]*?\*\//g, '');
const main = read('main.tsx');

describe('lit glass highlight', () => {
  it('is see-through: no layer of it is close to solid', () => {
    for (const name of ['--lit', '--lit-hi']) {
      const v = new RegExp(`${name}: (.*);`).exec(css)?.[1] ?? '';
      const alphas = [...v.matchAll(/rgba\([^)]*, ([\d.]+)\)/g)].map((m) => Number(m[1]));
      expect(alphas.length).toBeGreaterThan(3);
      expect(Math.max(...alphas)).toBeLessThanOrEqual(0.6);
      expect(Math.min(...alphas)).toBeLessThanOrEqual(0.2);
    }
  });
  it('covers every kind of tab and button, and costs a TV nothing per frame', () => {
    for (const c of ['.tab', '.seg', '.rail-chip', '.sg-day', '.chip', '.btn', '.icon-btn', '.set-nav-item']) expect(css).toContain(c);
    expect(css).not.toMatch(/backdrop-filter|[^-]filter:|animation|transition/);
  });
  it('loads after the older glass sheets, before the 4K box tuning', () => {
    expect(main.indexOf('glass-lit.css')).toBeGreaterThan(main.indexOf('zl-black-glass.css'));
    expect(main.indexOf('glass-lit.css')).toBeLessThan(main.indexOf('glass-baked.css'));
  });
  it('the underline stays white under the focus pill (Edison, 12 Dec 2026)', () => {
    expect(read('styles/zl-black-glass.css')).not.toMatch(/is-focused ~ \.tab-underline/);
  });
});
