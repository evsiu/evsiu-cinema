// the weekly release's version pick (scripts/release-plan.mjs): newest v* release by version, not by name or date
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script
import { newestRelease, nextVersion } from '../../scripts/release-plan.mjs';

describe('weekly release: which version comes next', () => {
  it('takes the newest release by version and ignores other tags', () => {
    expect(newestRelease(['v0.18.3', 'v0.9.10', 'v0.18.10', 'tv-latest', 'android-latest', 'v0.18.2', 'v1.0.0-rc1'])).toBe('v0.18.10');
    expect(newestRelease([])).toBe('');
  });
  it('patch by default, minor when asked', () => {
    expect(nextVersion('v0.18.3', 'patch')).toBe('v0.18.4');
    expect(nextVersion('v0.18.3', 'minor')).toBe('v0.19.0');
    expect(nextVersion('', 'patch')).toBe('v0.0.1');
  });
});

// @ts-expect-error plain .mjs script
import { isApproved, pendingApproved } from '../../scripts/release-plan.mjs';

describe('weekly release: approved pull requests are never left out', () => {
  const rv = (login: string, state: string) => ({ user: { login }, state });
  it('approved = some reviewer approves last and nobody asks for changes', () => {
    expect(isApproved([rv('evsiu', 'APPROVED')])).toBe(true);
    expect(isApproved([rv('evsiu', 'COMMENTED')])).toBe(false);
    expect(isApproved([rv('evsiu', 'CHANGES_REQUESTED'), rv('evsiu', 'APPROVED')])).toBe(true);
    expect(isApproved([rv('evsiu', 'APPROVED'), rv('evsiu', 'DISMISSED')])).toBe(false);
    expect(isApproved([rv('evsiu', 'APPROVED'), rv('grey', 'CHANGES_REQUESTED')])).toBe(false);
    expect(isApproved([rv('evsiu', 'APPROVED'), rv('evsiu', 'COMMENTED')])).toBe(true);
    expect(isApproved([])).toBe(false);
  });
  it('holds approved PRs into integration, warns on approved PRs elsewhere, ignores drafts and unapproved', () => {
    const pr = (number: number, base: string, approved: boolean, draft = false) => ({ number, title: 't', author: 'a', base, approved, draft });
    const { held, elsewhere } = pendingApproved([
      pr(1, 'integration', true), pr(2, 'integration', false), pr(3, 'integration', true, true),
      pr(4, 'main', true), pr(5, 'feature/x', false),
    ]);
    expect(held.map((p: { number: number }) => p.number)).toEqual([1]);
    expect(elsewhere.map((p: { number: number }) => p.number)).toEqual([4]);
  });
});
