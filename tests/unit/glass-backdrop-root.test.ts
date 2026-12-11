import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// 11 Dec: the + (My List), Play and chip buttons rendered as solid black discs while a page faded in, on every hero change and always in the masked
// Browse genre lane. A lens (url() backdrop filter) under an ancestor with opacity < 1 / filter / mask / clip-path / blend only sees that ancestor's empty
// layer, and the filter's alpha-to-1 step paints it black. The manager must keep such elements on the clear material and react to fades as they start.
const src = readFileSync(new URL('../../web/src/glass/manager.ts', import.meta.url), 'utf8');

describe('glass lens never sits under a backdrop root', () => {
  it('allocation skips elements under opacity / filter / mask / clip-path / blend ancestors', () => {
    const fn = src.slice(src.indexOf('function underBackdropRoot'), src.indexOf('function inVideo'));
    for (const k of ['opacity', 'filter', 'mask', 'clipPath', 'mixBlendMode']) expect(fn).toContain(k);
    expect(src).toMatch(/cand\.push|!underBackdropRoot\(r\.el, roots\)/);
    expect(src.slice(src.indexOf('function allocate'))).toContain('!underBackdropRoot(r.el, roots)');
  });
  it('drops the lens when a fade starts and gives it back when it ends', () => {
    for (const ev of ['transitionrun', 'animationstart', 'transitionend', 'animationend', 'animationcancel', 'transitioncancel']) expect(src).toContain(`'${ev}'`);
  });
});
