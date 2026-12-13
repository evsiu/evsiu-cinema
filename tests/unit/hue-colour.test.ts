// Hints of colour (Edison, 11 Dec 2026: "do all that's recommended, but ... we really want liquid glass"). Pinned here:
//   - hue.css only adds LIGHT: it never changes the Liquid Glass material (tint, alpha, blur, filter, flat fill) and never animates,
//     so the glass stays clear and Fire TV pays nothing per frame
//   - colour comes from content only: every colour in hue.css is built from --th / --page-th (the title or channel hue) or plain white/black
//   - the progress bar takes the hue only when one is known (grey art keeps today's fill)
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const css = postcss.parse(readFileSync('web/src/styles/hue.css', 'utf8'));
const decls: postcss.Declaration[] = [];
css.walkDecls((d) => void decls.push(d));

describe('hints of colour keep the Liquid Glass material', () => {
  it('never touches the glass tint, alpha, blur or flat fill', () => {
    const material = /^(--lg-rgb|--lg-a|--lg-a-bar|--lg-a-read|--lg-flat-fill|--lg-sheen|--lg-bri|--lg-sat|--gl-blur|--gl-def|backdrop-filter|-webkit-backdrop-filter|filter)$/;
    expect(decls.filter((d) => material.test(d.prop)).map((d) => `${(d.parent as postcss.Rule).selector} { ${d.prop} }`)).toEqual([]);
  });
  it('paints once: no animation, no transition', () => {
    expect(decls.filter((d) => /^animation/.test(d.prop))).toEqual([]);
    expect(decls.filter((d) => d.prop === 'transition' && d.value !== 'none').map((d) => (d.parent as postcss.Rule).selector)).toEqual([]);
  });
  it('no coloured wash over the banner / title page art: the hue is on the glass only (Edison, 12 Dec 2026: "we dont want the entire corner to glow")', () => {
    expect(decls.filter((d) => /hero|title-backdrop|hue-glow/.test((d.parent as postcss.Rule).selector ?? '') && /background/.test(d.prop))).toEqual([]);
    for (const f of ['web/src/components/Hero.tsx', 'web/src/pages/Title.tsx']) expect(readFileSync(f, 'utf8')).not.toMatch(/hue-glow/);
  });
  it('every colour comes from the content hue (or plain white / black)', () => {
    const bad: string[] = [];
    for (const d of decls) {
      for (const c of d.value.match(/hsla?\([^)]*\)|#[0-9a-f]{3,8}\b|rgba?\([^)]*\)/gi) ?? []) {
        const ok = /^hsl\(var\(--th\b/.test(c) || /^rgba?\(255, ?255, ?255/.test(c) || /^#0b0d12$/i.test(c);
        if (!ok) bad.push(`${(d.parent as postcss.Rule).selector}: ${c}`);
      }
    }
    expect(bad).toEqual([]);
  });
  it('the top bar underline is never coloured: it stays white on every page (Edison, 12 Dec 2026)', () => {
    expect(decls.filter((d) => /tab-underline|tabbar/.test((d.parent as postcss.Rule).selector ?? ''))).toEqual([]);
    expect(readFileSync('web/src/fx/titleHue.ts', 'utf8')).not.toMatch(/--page-th|page-hue/);
  });
});

describe('progress in the title hue', () => {
  it('takes the hue only when one is known (grey art keeps today\'s fill)', () => {
    const ui = readFileSync('web/src/components/ui.tsx', 'utf8');
    expect(ui).toMatch(/hue != null \? ' hued' : ''/);
    expect(ui).toMatch(/hue != null \? \(\{ \['--th' as string\]: String\(hue\), \['--thc' as string\]: hueFill\(hue\) \}/);
  });
});
