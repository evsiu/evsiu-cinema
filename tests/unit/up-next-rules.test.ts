import { describe, expect, it } from 'vitest';
import { creditsStart, decideNext, endOfPlay, epRef, inCredits, isAfter } from '../../shared/up-next-rules';
import { resolveNext } from '../../shared/next-episode';

const NOW = Date.parse('2026-11-01T12:00:00Z');
const E = (season: number, episode: number) => ({ season, episode });

describe('epRef: missing season / episode numbers', () => {
  it('a missing season or episode number is unknown, never "season 1, episode 0"', () => {
    expect(epRef(undefined, 3)).toBeNull();
    expect(epRef(2, null)).toBeNull();
    expect(epRef(2, 0)).toBeNull();
    expect(epRef(0, 1)).toEqual({ season: 0, episode: 1 });
    expect(epRef(2, 5)).toEqual({ season: 2, episode: 5 });
  });
});

describe('decideNext: which episode plays after this one', () => {
  const ep = (season: number, episode: number) => ({ kind: 'episode' as const, season, episode, name: 'x', airDate: '2026-01-01' });
  it('TMDB names an aired episode: use TMDB (season rollover included)', () => {
    expect(decideNext(E(1, 8), undefined, ep(2, 1))).toEqual({ use: 'tmdb' });
    expect(decideNext(E(1, 2), E(1, 4), ep(1, 3))).toEqual({ use: 'tmdb' }); // the library skips E3, TMDB does not
  });
  it('the library agreeing with TMDB keeps the library episode (it is on the NAS)', () => {
    expect(decideNext(E(1, 2), E(1, 3), ep(1, 3))).toEqual({ use: 'library' });
  });
  it('the last episode of the last season is a finale: no next, even when the library lists a special after it', () => {
    expect(decideNext(E(3, 10), undefined, { kind: 'finale' })).toEqual({ use: 'none', why: 'finale' });
    expect(decideNext(E(3, 10), E(0, 1), { kind: 'finale' })).toEqual({ use: 'none', why: 'finale' });
  });
  it('a finale still honours a real later file in the library (an extra TMDB does not list)', () => {
    expect(decideNext(E(1, 8), E(1, 9), { kind: 'finale' })).toEqual({ use: 'library' });
  });
  it('an episode that has not aired is not played, whatever the library says about an EARLIER or special episode', () => {
    expect(decideNext(E(2, 3), undefined, { kind: 'unaired', season: 2, episode: 4 })).toEqual({ use: 'none', why: 'unaired' });
    expect(decideNext(E(2, 3), E(1, 1), { kind: 'unaired', season: 2, episode: 4 })).toEqual({ use: 'none', why: 'unaired' });
    expect(decideNext(E(2, 3), E(0, 1), { kind: 'unaired', season: 2, episode: 4 })).toEqual({ use: 'none', why: 'unaired' });
  });
  it('after a special only another special follows: never season 1 episode 1', () => {
    expect(decideNext(E(0, 1), E(1, 1), { kind: 'special' })).toEqual({ use: 'none', why: 'special' });
    expect(decideNext(E(0, 1), E(0, 2), { kind: 'special' })).toEqual({ use: 'library' });
    expect(decideNext(E(0, 2), undefined, { kind: 'special' })).toEqual({ use: 'none', why: 'special' });
  });
  it('TMDB unreachable: the library pick if it comes after this episode, otherwise nothing (no loop on a mis-numbered file)', () => {
    expect(decideNext(E(1, 2), E(1, 3), null)).toEqual({ use: 'library' });
    expect(decideNext(E(1, 2), E(1, 1), null)).toEqual({ use: 'none', why: 'unknown' });
    expect(decideNext(E(1, 2), E(1, 2), null)).toEqual({ use: 'none', why: 'unknown' });
    expect(decideNext(E(1, 2), E(0, 1), null)).toEqual({ use: 'none', why: 'unknown' });
  });
  it('the playing episode has no season / episode numbers: the library order is all there is', () => {
    expect(decideNext(null, E(1, 4), ep(1, 1))).toEqual({ use: 'library' });
    expect(decideNext(null, undefined, null)).toEqual({ use: 'none', why: 'unknown' });
  });
  it('isAfter orders by season then episode', () => {
    expect(isAfter(E(2, 1), E(1, 99))).toBe(true);
    expect(isAfter(E(1, 3), E(1, 3))).toBe(false);
  });
  it('end to end with resolveNext: S1 finale rolls into S2, S2 finale is a finale', async () => {
    const data: Record<number, { episodeNumber: number; airDate: string }[]> = { 1: [{ episodeNumber: 1, airDate: '2026-01-01' }, { episodeNumber: 2, airDate: '2026-01-02' }], 2: [{ episodeNumber: 1, airDate: '2026-02-01' }] };
    const seasons = [{ seasonNumber: 0 }, { seasonNumber: 1, episodeCount: 2 }, { seasonNumber: 2, episodeCount: 1 }];
    const load = async (n: number) => data[n] ?? null;
    const a = await resolveNext(E(1, 2), seasons, load, NOW);
    expect(decideNext(E(1, 2), undefined, a)).toEqual({ use: 'tmdb' });
    expect(a).toMatchObject({ season: 2, episode: 1 });
    const b = await resolveNext(E(2, 1), seasons, load, NOW);
    expect(decideNext(E(2, 1), E(0, 1), b)).toEqual({ use: 'none', why: 'finale' });
  });
});

describe('creditsStart / inCredits: when the Up Next card opens', () => {
  it('a trustworthy Outro marker (in the last 40 %) opens the card at the marker', () => {
    expect(creditsStart({ dur: 2700, outroStartSec: 2500, chapters: [] })).toBe(2500);
  });
  it('an Outro marker early in the episode is not trusted: it would cut the episode short', () => {
    expect(creditsStart({ dur: 2700, outroStartSec: 300, chapters: [] })).toBeUndefined();
    expect(creditsStart({ dur: 2700, outroStartSec: 2699, chapters: [] })).toBeUndefined();
  });
  it('else a credits chapter in the last fifth', () => {
    expect(creditsStart({ dur: 100, chapters: [{ name: 'Act one', startSec: 10 }, { name: 'End Credits', startSec: 90 }] })).toBe(90);
    expect(creditsStart({ dur: 100, chapters: [{ name: 'End Credits', startSec: 40 }] })).toBeUndefined();
    // 'end' only as a whole word: a scene chapter called "The Weekend" or "Legend" late in a film is not the credits
    expect(creditsStart({ dur: 100, chapters: [{ name: 'The Weekend', startSec: 85 }, { name: 'Legend', startSec: 88 }] })).toBeUndefined();
    expect(creditsStart({ dur: 100, chapters: [{ name: 'The End', startSec: 95 }] })).toBe(95);
  });
  it('no marker: the last 20 s, or the last tenth of a short episode', () => {
    expect(inCredits(2681, 2700, undefined)).toBe(true);
    expect(inCredits(2670, 2700, undefined)).toBe(false);
    expect(inCredits(55, 60, undefined)).toBe(true);
    expect(inCredits(50, 60, undefined)).toBe(false);
    expect(inCredits(10, 0, undefined)).toBe(false);
  });
  it('with a marker, from the marker on', () => {
    expect(inCredits(2499, 2700, 2500)).toBe(false);
    expect(inCredits(2500, 2700, 2500)).toBe(true);
  });
});

describe('endOfPlay: what happens when an episode ends or the countdown hits zero', () => {
  const base = { hasNext: true, nextBlocked: false, auto: true, autoplayNext: true, streak: 0, stillAfter: 3, episodic: true, sleepEpisode: false };
  it('autoplay on: plays the next one', () => expect(endOfPlay(base)).toBe('next'));
  it('a press (not auto) always plays next, even with autoplay off and past the streak', () => {
    expect(endOfPlay({ ...base, auto: false, autoplayNext: false, streak: 9 })).toBe('next');
  });
  it('autoplay off and the episode ends: leave (the card offered Play now)', () => expect(endOfPlay({ ...base, autoplayNext: false })).toBe('leave'));
  it('Still watching? comes when the streak reaches the setting; 99 is never', () => {
    expect(endOfPlay({ ...base, streak: 1 })).toBe('next');
    expect(endOfPlay({ ...base, streak: 2 })).toBe('still-watching');
    expect(endOfPlay({ ...base, streak: 50, stillAfter: 99 })).toBe('next');
  });
  it('the next episode is not out: the player leaves instead of sitting on the last frame', () => {
    expect(endOfPlay({ ...base, nextBlocked: true })).toBe('leave');
  });
  it('no next: an episode ends with the finale card, a film just leaves', () => {
    expect(endOfPlay({ ...base, hasNext: false })).toBe('finale');
    expect(endOfPlay({ ...base, hasNext: false, episodic: false })).toBe('leave');
  });
  it('the "stop after this episode" sleep timer wins over everything', () => {
    expect(endOfPlay({ ...base, sleepEpisode: true })).toBe('leave');
  });
});
