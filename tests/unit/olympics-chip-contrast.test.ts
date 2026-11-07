import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('Olympics selected chip', () => {
  it('has one explicit light background with dark text (it was dark on dark)', () => {
    const css = readFileSync('web/src/styles/olympics.css', 'utf8');
    const m = css.match(/\[data-testid\^="oly-medals-"\][^{]*\{([^}]*)\}/);
    expect(m, 'rule for the medal chips').toBeTruthy();
    expect(m![1]).toMatch(/background:\s*linear-gradient\(180deg,\s*#fff/);
    expect(m![1]).toMatch(/color:\s*#0b1017/);
  });
});
