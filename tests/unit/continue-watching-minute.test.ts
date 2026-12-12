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

// 12 Dec 2026 live: The Simpsons sat in Continue Watching as "Next · S1 · E1" after a 5 s look, and Avatar: Seven Havens offered
// "Next · S1 · E9" for the E9 watched to the end 25 minutes before it was opened again for 26 s
describe('Continue Watching: a few seconds of an episode', () => {
  const ep = (season: number, episode: number, o: Partial<LedgerRow>) => row({ key: `ep:tmdb:2:s${season}e${episode}`, kind: 'episode', tmdb: 2, season, episode, durationSec: 1400, ...o });
  it('a few seconds of a show nothing else of was watched is nothing, like a film', () => {
    expect(showPlace([ep(1, 1, { positionSec: 5, updatedAt: 10 })])).toBeNull();
  });
  it('a few seconds into the next episode of a show being watched: that episode, from the start', () => {
    const p = showPlace([ep(1, 4, { played: true, playedAt: 5, updatedAt: 5 }), ep(1, 5, { positionSec: 8, updatedAt: 10 })]);
    expect(p?.kind).toBe('again');
    expect(p?.row.episode).toBe(5);
  });
  it('a finished episode opened again for a moment is still finished: the one after it is next', () => {
    const p = showPlace([ep(1, 8, { played: true, playedAt: 1, updatedAt: 1 }), ep(1, 9, { played: true, playedAt: 100, positionSec: 26, updatedAt: 200 })]);
    expect(p).toMatchObject({ kind: 'next', season: 1, episode: 10 });
  });
  it('a rewatch past a minute is resumed as before', () => {
    expect(showPlace([ep(1, 9, { played: true, playedAt: 100, positionSec: 300, updatedAt: 200 })])?.kind).toBe('resume');
  });
});
