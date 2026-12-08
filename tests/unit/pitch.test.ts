import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GameDetail, PitchMapData, PitchPoint } from '../../shared/sports';
import { countConsistent, countLine, pitchGate, pitchLine, visiblePitches } from '../../shared/pitch';
import { MAX_AGE_MS, EVENT_MS } from '../../shared/venue';
import { pitchMap } from '../../server/src/sports/espn';
import { LivePitches, PitchScene } from '../../web/src/components/PitchZone';
import { DEFAULT_SPORTS_VIEW } from '../../shared/types';

const NOW = 1_000_000;
let id = 0;
const pp = (n: number, result: PitchPoint['result'], balls: number, strikes: number, over: Partial<PitchPoint> = {}): PitchPoint => ({ id: `p${id++}`, n, x: 115, y: 175, result, balls, strikes, abbr: 'FF', type: 'Four-seam FB', mph: 97, text: '', ...over });
// ball, called strike, foul, foul (2 strikes: no change), ball -> 2-2
const ab = (): PitchPoint[] => [pp(1, 'ball', 1, 0), pp(2, 'strike', 1, 1), pp(3, 'foul', 1, 2), pp(4, 'foul', 1, 2), pp(5, 'ball', 2, 2)];
const detail = (pm: PitchMapData | undefined, over: Partial<GameDetail['game']> = {}): GameDetail => ({ league: 'mlb', game: { id: 'g1', name: '', start: '', state: 'in', detail: 'Top 3rd', sides: [{ name: 'A', short: 'A', score: '1' }, { name: 'H', short: 'H', score: '0' }], ...over }, pitches: pm, info: {} });
const pm = (points = ab(), over: Partial<PitchMapData> = {}): PitchMapData => ({ atBatId: 'ab1', ended: false, points, count: { balls: 2, strikes: 2 }, ...over });
const base = { league: 'mlb', gameId: 'g1', mode: 'pinned' as const, spoilerFree: false, now: NOW, fetchedAt: NOW - 1000 };

describe('pitchGate', () => {
  it('passes a consistent at-bat in progress', () => {
    const v = pitchGate({ ...base, detail: detail(pm()) });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.points).toHaveLength(5);
  });
  it('refuses when off, spoiler-free, no data, another game, not live, stale, not baseball', () => {
    const d = detail(pm());
    expect(pitchGate({ ...base, detail: d, mode: 'off' })).toEqual({ ok: false, reason: 'off' });
    expect(pitchGate({ ...base, detail: d, spoilerFree: true })).toEqual({ ok: false, reason: 'spoiler-free' });
    expect(pitchGate({ ...base, detail: undefined })).toEqual({ ok: false, reason: 'no-data' });
    expect(pitchGate({ ...base, detail: d, gameId: 'x' })).toEqual({ ok: false, reason: 'wrong-game' });
    expect(pitchGate({ ...base, detail: detail(pm(), { state: 'post' }) })).toEqual({ ok: false, reason: 'not-live' });
    expect(pitchGate({ ...base, detail: d, fetchedAt: NOW - MAX_AGE_MS - 1 })).toEqual({ ok: false, reason: 'stale' });
    expect(pitchGate({ ...base, detail: { ...d, league: 'nhl' }, league: 'nhl' })).toEqual({ ok: false, reason: 'no-sport-surface' });
  });
  it('refuses missing pitches, an ended at-bat, out-of-frame pitches, gaps and count mismatches', () => {
    expect(pitchGate({ ...base, detail: detail(undefined) })).toEqual({ ok: false, reason: 'no-pitches' });
    expect(pitchGate({ ...base, detail: detail(pm(ab(), { ended: true })) })).toEqual({ ok: false, reason: 'ended' });
    expect(pitchGate({ ...base, detail: detail(pm([...ab().slice(0, 4), pp(5, 'ball', 2, 2, { x: 999 })])) })).toEqual({ ok: false, reason: 'out-of-bounds' });
    expect(pitchGate({ ...base, detail: detail(pm(ab().filter((p) => p.n !== 3))) })).toEqual({ ok: false, reason: 'sequence' });
    // the pitches replay to 2-2 but the feed's live count says 1-2
    expect(pitchGate({ ...base, detail: detail(pm(ab(), { count: { balls: 1, strikes: 2 } })) })).toEqual({ ok: false, reason: 'count-mismatch' });
    // no live count to compare with
    expect(pitchGate({ ...base, detail: detail(pm(ab(), { count: undefined })) })).toEqual({ ok: false, reason: 'count-mismatch' });
    // a pitch whose own count disagrees with the replay
    const bad = ab();
    bad[1] = { ...bad[1], strikes: 0 };
    expect(pitchGate({ ...base, detail: detail(pm(bad)) })).toEqual({ ok: false, reason: 'count-mismatch' });
    // a ball in play inside the "current" at-bat
    expect(countConsistent([pp(1, 'inplay', 0, 0)])).toBe(false);
  });
});

describe('pitch helpers', () => {
  it('formats the count and last pitch', () => {
    expect(countLine(ab())).toBe('2-2 · 5 pitches');
    expect(countLine([pp(1, 'ball', 1, 0)])).toBe('1-0 · 1 pitch');
    expect(pitchLine(pp(1, 'ball', 1, 0, { mph: 96.6 }))).toBe('FF 97 mph');
    expect(pitchLine(pp(1, 'ball', 1, 0, { abbr: undefined, type: 'Slider', mph: undefined }))).toBe('Slider');
  });
  it('events mode shows only while the latest pitch is fresh', () => {
    const pts = ab();
    const at = new Map([[pts[4].id, NOW]]);
    expect(visiblePitches('events', pts, at, NOW + 1000)).toHaveLength(5);
    expect(visiblePitches('events', pts, at, NOW + EVENT_MS + 1)).toEqual([]);
    expect(visiblePitches('events', pts, new Map(), NOW)).toEqual([]);
    expect(visiblePitches('pinned', pts, new Map(), NOW)).toHaveLength(5);
    expect(visiblePitches('off', pts, at, NOW)).toEqual([]);
  });
});

describe('pitchMap (ESPN plays)', () => {
  const sides = new Map<string, 'away' | 'home'>([['19', 'away']]);
  const pitch = (n: number, t: string, rc: [number, number], extra: object = {}) => ({ id: `x${n}`, atBatId: '77', atBatPitchNumber: n, type: { text: t }, text: `Pitch ${n}`, team: { id: '19' }, bats: { abbreviation: 'L' }, pitchCoordinate: { x: 100 + n, y: 170 }, pitchType: { text: 'Slider', abbreviation: 'SL' }, pitchVelocity: 85, resultCount: { balls: rc[0], strikes: rc[1] }, ...extra });
  const plays = [{ atBatId: '76', type: { text: 'End Batter/Pitcher' } }, { atBatId: '77', type: { text: 'Start Batter/Pitcher' } }, pitch(1, 'Ball', [1, 0]), pitch(2, 'Strike Swinging', [1, 1])];
  it('collects the current at-bat only, typed and located pitches only', () => {
    const r = pitchMap(plays, sides, { balls: 1, strikes: 1, outs: 1 });
    expect(r).toMatchObject({ atBatId: '77', ended: false, side: 'away', bats: 'L', count: { balls: 1, strikes: 1 } });
    expect(r!.points.map((p) => [p.n, p.result, p.abbr, p.mph])).toEqual([[1, 'ball', 'SL', 85], [2, 'strike', 'SL', 85]]);
  });
  it('is ended after the result, absent when the next batter has no pitch yet, and has no count without a situation', () => {
    expect(pitchMap([...plays, { atBatId: '77', type: { text: 'Play Result' } }], sides)?.ended).toBe(true);
    expect(pitchMap([...plays, { atBatId: '78', type: { text: 'Start Batter/Pitcher' } }], sides)).toBeUndefined();
    expect(pitchMap(plays, sides)?.count).toBeUndefined();
    expect(pitchMap([pitch(1, 'Ball', [1, 0], { pitchCoordinate: undefined })], sides)).toBeUndefined();
  });
  it('an in-play pitch is typed "inplay"', () => {
    expect(pitchMap([...plays, pitch(3, 'Single', [1, 1])], sides)!.points[2].result).toBe('inplay');
  });
});

describe('PitchScene / LivePitches', () => {
  it('draws one numbered dot per pitch', () => {
    const html = renderToStaticMarkup(createElement(PitchScene, { points: ab() }));
    expect(html.match(/data-testid="pitch-dot"/g)).toHaveLength(5);
  });
  it('renders nothing when the gate fails and the card when it passes', () => {
    const props = { league: 'mlb', gameId: 'g1', fetchedAt: NOW - 1000, spoilerFree: false, prefs: { ...DEFAULT_SPORTS_VIEW, liveOverlay: 'pinned' as const }, now: NOW };
    expect(renderToStaticMarkup(createElement(LivePitches, { ...props, detail: detail(pm(ab(), { count: { balls: 0, strikes: 0 } })), variant: 'overlay' }))).toBe('');
    expect(renderToStaticMarkup(createElement(LivePitches, { ...props, spoilerFree: true, detail: detail(pm()) }))).toBe('');
    // the effect-driven first-seen map is empty in a static render, so pinned shows the whole at-bat
    const html = renderToStaticMarkup(createElement(LivePitches, { ...props, detail: detail(pm()), variant: 'overlay' }));
    expect(html).toContain('data-testid="live-pitches"');
    expect(html).toContain('vn-overlay');
    expect(html).toContain('vn-br');   // default corner tr -> the card takes the other vertical corner
    expect(html).toContain('2-2 · 5 pitches');
  });
});
