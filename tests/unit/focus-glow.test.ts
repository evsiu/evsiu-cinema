import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The 4K TV boxes draw the focused tile's glow from a picture (styles/focus-glow.webp). It was drawn from these values: when one of them
// changes, the picture has to be drawn again (how: the comment in glass-baked.css), or those boxes keep the old glow.
describe('the pre-drawn focus glow', () => {
  const css = readFileSync('web/src/styles/appletv.css', 'utf8');
  const token = (name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();

  it('matches the live glow the other devices draw', () => {
    expect(token('--atv-tint')).toBe('160, 182, 224');
    expect(token('--atv-r-card')).toBe('22px');
    expect(token('--atv-glow')).toBe('0 0 0 0 transparent, 0 22px 44px -12px rgba(var(--atv-tint), 0.5), 0 0 34px -6px rgba(var(--atv-tint), 0.32)');
  });

  it('is there with the first focus: inside the stylesheet, not a second request', () => {
    expect(readFileSync('web/src/styles/glass-baked.css', 'utf8')).toContain("url('./focus-glow.webp?inline')");
    expect(readFileSync('web/src/styles/focus-glow.webp').length).toBeLessThan(4096);
  });
});
