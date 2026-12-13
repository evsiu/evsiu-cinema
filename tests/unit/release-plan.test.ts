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
