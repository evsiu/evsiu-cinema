import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
describe('score flash wiring', () => {
  it('GameCard flashes on a live score change and the style exists', () => {
    const src = readFileSync('web/src/pages/sportsHub.tsx', 'utf8');
    expect(src).toMatch(/flash \? ' flash'/);
    expect(src).toMatch(/g\.state === 'in' && g\.sides/);
    expect(readFileSync('web/src/styles/sports3.css', 'utf8')).toMatch(/\.sg-card\.flash/);
  });
});
