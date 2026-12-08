import { describe, expect, it } from 'vitest';
import { PROVISIONAL_PRIOR_SHARE, provisionalPlay } from '../../server/src/playback/warm';
import { planStart, type PlanInput } from '../../shared/quality/smartstart';

const base = (avgMbps: number): PlanInput => ({ rIngest: undefined, rClient: 300, bins: [], binSec: 2, avgMbps, durationSec: 6000, startSec: 0, serverCacheBytes: 100e9 });
const planFor = (avg: number) => (r: number | undefined) => planStart({ ...base(avg), rIngest: r });

describe('plan from the prior before the first measurement', () => {
  it('plays a normal 1080p file at once (no "Checking…" wait)', () => {
    const p = provisionalPlay(60, planFor(8));
    expect(p?.mode).toBe('now');
  });
  it('a heavy remux keeps waiting for the real measurement', () => {
    expect(provisionalPlay(60, planFor(45))).toBeNull();
  });
  it('without a prior it never guesses', () => {
    expect(provisionalPlay(undefined, planFor(5))).toBeNull();
    expect(provisionalPlay(0, planFor(5))).toBeNull();
  });
  it('relies on only half the prior', () => {
    let used = 0;
    provisionalPlay(60, (r) => ((used = r ?? 0), planStart({ ...base(5), rIngest: r })));
    expect(used).toBe(60 * PROVISIONAL_PRIOR_SHARE);
  });
});
