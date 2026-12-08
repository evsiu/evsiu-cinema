import { describe, expect, it } from 'vitest';
import { resumable, showPlace, type LedgerRow } from '../../shared/ledger';

// 8 Dec 2026: a 2h54m film stopped at 1:18 never reached Continue Watching (Jellyfin's 5 % = 9 minutes of a film that long)
const row = (o: Partial<LedgerRow>): LedgerRow => ({ profile: 'p', key: 'movie:tmdb:1', kind: 'movie', tmdb: 1, positionSec: 0, durationSec: 10462, played: false, updatedAt: 1, source: 'report', hidden: false, ...o }) as LedgerRow;

describe('Continue Watching: a minute in counts as started', () => {
  it('a long film a minute in is resumable, a few seconds in is not', () => {
    expect(resumable(row({ positionSec: 78 }))).toBe(true);
    expect(resumable(row({ positionSec: 20 }))).toBe(false);
  });
  it('the 5 % and 90 % marks are unchanged', () => {
    expect(resumable(row({ positionSec: 600, durationSec: 6000 }))).toBe(true);
    expect(resumable(row({ positionSec: 9500 }))).toBe(false);
  });
  it('an episode a minute in is resumed, not restarted', () => {
    const ep = row({ key: 'ep:tmdb:2:s1e3', kind: 'episode', tmdb: 2, season: 1, episode: 3, positionSec: 70, durationSec: 2700 });
    expect(showPlace([ep])?.kind).toBe('resume');
  });
});
