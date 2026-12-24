import { describe, expect, it } from 'vitest';
import { bufferedTo, Sitting, SkipJoiner, StepLander } from '../../web/src/player/sitting';

const ep = (n: number, titleId = 'show-1') => ({ titleId, itemId: `ep-${n}` });

describe('what a person set in the player outlives one session', () => {
  it('speed: every episode of the show, not another title, never Live TV', () => {
    const s = new Sitting();
    s.setRate(ep(1), 1.5);
    expect(s.rateFor(ep(2))).toBe(1.5);
    expect(s.rateFor({ titleId: 'film-9', itemId: 'film-9' })).toBe(1);
    expect(s.rateFor({ ...ep(1), live: {} })).toBe(1);
  });
  it('a sleep timer runs on into the next episode and is gone once it has ended', () => {
    const s = new Sitting();
    s.setSleep({ kind: 'timer', minutes: 30, endsAt: 1000 });
    expect(s.sleepFor(ep(2), 999)).toMatchObject({ kind: 'timer', minutes: 30 });
    expect(s.sleepFor(ep(2), 1000)).toBeNull();
    expect(s.sleepFor(ep(2), 0)).toBeNull();
  });
  it('"end of episode" is about the episode it was set on', () => {
    const s = new Sitting();
    s.setSleep({ kind: 'episode', itemId: 'ep-1' });
    expect(s.sleepFor(ep(1))).toMatchObject({ kind: 'episode' });
    expect(s.sleepFor(ep(2))).toBeNull();
  });
  it('burned-in subtitles belong to one item and can be turned off', () => {
    const s = new Sitting();
    s.setBurn('ep-1', 4);
    expect(s.burnFor('ep-1')).toBe(4);
    expect(s.burnFor('ep-2')).toBeNull();
    s.setBurn('ep-1', null);
    expect(s.burnFor('ep-1')).toBeNull();
  });
});

describe('quick skips join into one jump', () => {
  it('the first press lands at once, presses right after it join, a later one lands at once again', () => {
    const j = new SkipJoiner();
    expect([j.press(1000, false), j.press(1200, false), j.press(1500, false), j.press(2000, false)]).toEqual(['now', 'join', 'join', 'now']);
  });
  it('a held key counts eight times a second, not thirty', () => {
    const j = new SkipJoiner();
    const out = Array.from({ length: 31 }, (_, i) => j.press(i * 33, i > 0));
    expect(out.filter((x) => x !== 'drop').length).toBeLessThanOrEqual(9);
  });
});

describe('steps on the play bar', () => {
  it('one press into a part the player holds lands at once, and only once', () => {
    const s = new StepLander();
    expect(s.press(600, 610, 640)).toBe(true);
    expect(s.rest(610)).toBe(false);
  });
  it('more presses add up: the first lands at once, the sum when they stop', () => {
    const s = new StepLander();
    expect([s.press(600, 610, 640), s.press(610, 620, 640), s.press(610, 640, 640)]).toEqual([true, false, false]);
    expect(s.rest(640)).toBe(true);
    expect(s.press(640, 650, 670)).toBe(true); // a new row
  });
  it('a part not loaded waits for the last press: one question to the server, not five', () => {
    const s = new StepLander();
    expect([s.press(600, 610, 605), s.press(600, 620, 605)]).toEqual([false, false]);
    expect(s.rest(620)).toBe(true);
  });
  it('a short step back lands at once, a long one waits', () => {
    expect(new StepLander().press(600, 590, 600)).toBe(true);
    expect(new StepLander().press(600, 540, 600)).toBe(false);
  });
  it('there and back again in one row ends where it says', () => {
    const s = new StepLander();
    s.press(600, 610, 640);
    s.press(610, 600, 640);
    expect(s.rest(600)).toBe(true);
  });
  it('bufferedTo: to the end of the piece the clock is in, a gap ends it', () => {
    const buffered = { length: 2, start: (i: number) => [0, 50][i]!, end: (i: number) => [30, 90][i]! } as TimeRanges;
    expect([10, 40, 60].map((currentTime) => bufferedTo({ currentTime, buffered }))).toEqual([29.5, 40, 89.5]);
  });
});
