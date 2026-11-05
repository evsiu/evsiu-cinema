import { describe, expect, it } from 'vitest';
import { recentRow } from '../../shared/rows';
import type { Episode, TitleSummary } from '../../shared/types';

const t = (id: string, title: string, tmdbId?: number): TitleSummary => ({ id, title, kind: 'show', tmdbId, availability: { state: 'ready' } }) as unknown as TitleSummary;
const NOW = Date.parse('2026-11-05T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
void (null as unknown as Episode);

describe('Recently played is a view of play history: it expires, and Up Next does not feed it', () => {
  it('only dated plays are listed (a show that is merely in Up Next has no play here)', () => {
    const aang = t('tmdb-tv-1', 'Avatar Aang', 1);
    const r = recentRow([{ title: aang, progress: 1, lastPlayed: daysAgo(1) }], { now: NOW })!;
    expect(r.items.map((i) => i.title.title)).toEqual(['Avatar Aang']);
  });
  it('does not duplicate a show the ledger already has under another id', () => {
    const a = t('jf-1', 'Avatar: Aang', 7);
    const b = t('tmdb-tv-7', 'Avatar: Aang', 7);
    const r = recentRow([{ title: a, progress: 0.4, lastPlayed: daysAgo(2) }, { title: b, progress: 1, lastPlayed: daysAgo(1) }], { now: NOW })!;
    expect(r.items).toHaveLength(1);
    expect(r.items[0]!.title.id).toBe('tmdb-tv-7'); // the latest play of it
  });
  it('an entry not played for 30 days drops out (a day inside the window stays); the window is configurable', () => {
    const old = t('a', 'Old'), edge = t('b', 'Edge'), fresh = t('c', 'Fresh');
    const rows = [{ title: old, progress: 1, lastPlayed: daysAgo(31) }, { title: edge, progress: 1, lastPlayed: daysAgo(29) }, { title: fresh, progress: 0.3, lastPlayed: daysAgo(0.1) }];
    expect(recentRow(rows, { now: NOW })!.items.map((i) => i.title.id)).toEqual(['c', 'b']);
    expect(recentRow(rows, { now: NOW, maxAgeDays: 7 })!.items.map((i) => i.title.id)).toEqual(['c']);
    expect(recentRow(rows, { now: NOW, maxAgeDays: 60 })!.items.map((i) => i.title.id)).toEqual(['c', 'b', 'a']);
    expect(recentRow([{ title: old, progress: 1, lastPlayed: daysAgo(40) }], { now: NOW })).toBeNull();
  });
  it('an entry with no known date cannot expire, so it is not listed', () => {
    expect(recentRow([{ title: t('a', 'Nodate'), progress: 1, lastPlayed: '' }], { now: NOW })).toBeNull();
  });
  it('"Clear Recently played" hides plays up to the clear time; a later play brings the show back', () => {
    const a = t('a', 'A'), b = t('b', 'B');
    const clearedAt = NOW - 2 * 86_400_000;
    const r = recentRow([{ title: a, progress: 1, lastPlayed: daysAgo(3) }, { title: b, progress: 0.2, lastPlayed: daysAgo(1) }], { now: NOW, clearedAt })!;
    expect(r.items.map((i) => i.title.id)).toEqual(['b']);
  });
  it('finished shows carry the played mark, part-way ones their progress, newest play first', () => {
    const a = t('a', 'A'), b = t('b', 'B');
    const r = recentRow([{ title: a, progress: 1, lastPlayed: daysAgo(2) }, { title: b, progress: 0.4, lastPlayed: daysAgo(1) }], { now: NOW })!;
    expect(r.items.map((i) => i.title.id)).toEqual(['b', 'a']);
    expect(r.items[0]!.title.user?.progress).toBe(0.4);
    expect(r.items[1]!.title.user?.played).toBe(true);
  });
});
