import { describe, expect, it } from 'vitest';
import { Sitting, SkipJoiner } from '../../web/src/player/sitting';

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
