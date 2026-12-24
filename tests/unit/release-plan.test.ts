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

// @ts-expect-error plain .mjs script
import { MAX_CI_TRIES, ranOutOfTime } from '../../scripts/release-plan.mjs';

describe('weekly release: CI that ran out of time is started again, a real failure is not', () => {
  const run = (over = {}) => ({ status: 'completed', conclusion: 'cancelled', run_attempt: 1, ...over });
  const ok = { conclusion: 'success', notes: [] };
  // the two annotations GitHub left on integration's shard 5/8 on 23 Dec 2026
  const late = { conclusion: 'cancelled', notes: ['The job has exceeded the maximum execution time of 1h0m0s', 'The operation was canceled.'] };
  it('starts it again when every unfinished job hit its time limit', () => {
    expect(ranOutOfTime(run(), [ok, late])).toBe(true);
  });
  it('leaves failed tests, runs stopped by hand, running and passed runs alone', () => {
    expect(ranOutOfTime(run(), [ok, late, { conclusion: 'failure', notes: ['Process completed with exit code 1.'] }])).toBe(false);
    expect(ranOutOfTime(run(), [ok, { conclusion: 'cancelled', notes: ['The operation was canceled.'] }])).toBe(false);
    expect(ranOutOfTime(run({ conclusion: 'failure' }), [late])).toBe(false);
    expect(ranOutOfTime(run({ status: 'in_progress', conclusion: null }), [late])).toBe(false);
    expect(ranOutOfTime(run({ conclusion: 'success' }), [ok])).toBe(false);
  });
  it('gives up after three tries', () => {
    expect(ranOutOfTime(run({ run_attempt: MAX_CI_TRIES }), [late])).toBe(false);
  });
});
