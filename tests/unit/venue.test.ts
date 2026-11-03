import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GameDetail, ShotPoint } from '../../shared/sports';
import { EVENT_MS, MAX_AGE_MS, TRAIL, inBounds, newEventIds, overlayMode, venueGate, visibleEvents } from '../../shared/venue';
import { LiveVenue, VenueScene } from '../../web/src/components/VenueScene';
import { DEFAULT_SPORTS_VIEW } from '../../shared/types';

const NOW = 1_000_000;
const side = (short: string, score: string, color?: string) => ({ name: short, short, score, color });
const pt = (id: string, s: 'away' | 'home', over: Partial<ShotPoint> = {}): ShotPoint => ({ id, x: 25, y: 10, side: s, made: true, result: 'make', value: 2, text: '', ...over });

function detail(league: string, kind: 'hockey' | 'basketball' | 'baseball', points: ShotPoint[], score: [string, string], over: Partial<GameDetail['game']> = {}): GameDetail {
  return { league, game: { id: 'g1', name: 'x', start: '', state: 'in', detail: 'Q3', sides: [side('AWY', score[0], 'c8102e'), side('HOM', score[1], '1f5fbf')], ...over }, shots: { kind, points }, info: {} };
}
const base = { league: 'nba', gameId: 'g1', mode: 'pinned' as const, spoilerFree: false, now: NOW, fetchedAt: NOW - 1000 };
const nba = (pts: ShotPoint[], score: [string, string]) => detail('nba', 'basketball', pts, score);

describe('venueGate', () => {
  it('passes consistent live basketball data', () => {
    const v = venueGate({ ...base, detail: nba([pt('1', 'away'), pt('2', 'home', { value: 3 }), pt('3', 'away', { made: false, result: 'miss' })], ['4', '4']) });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.coverage).toBeCloseTo(5 / 8);
  });
  it('refuses when off, spoiler-free, missing or for another game', () => {
    const d = nba([pt('1', 'away')], ['2', '0']);
    expect(venueGate({ ...base, detail: d, mode: 'off' })).toEqual({ ok: false, reason: 'off' });
    expect(venueGate({ ...base, detail: d, spoilerFree: true })).toEqual({ ok: false, reason: 'spoiler-free' });
    expect(venueGate({ ...base, detail: undefined })).toEqual({ ok: false, reason: 'no-data' });
    expect(venueGate({ ...base, detail: d, gameId: 'other' })).toEqual({ ok: false, reason: 'wrong-game' });
    expect(venueGate({ ...base, detail: d, league: 'nhl' })).toEqual({ ok: false, reason: 'wrong-game' });
  });
  it('refuses pre/post games and stale or future-stamped feeds', () => {
    const pts = [pt('1', 'away')];
    expect(venueGate({ ...base, detail: detail('nba', 'basketball', pts, ['2', '0'], { state: 'post' }) })).toEqual({ ok: false, reason: 'not-live' });
    expect(venueGate({ ...base, detail: detail('nba', 'basketball', pts, ['2', '0'], { state: 'pre' }) })).toEqual({ ok: false, reason: 'not-live' });
    expect(venueGate({ ...base, detail: nba(pts, ['2', '0']), fetchedAt: NOW - MAX_AGE_MS - 1 })).toEqual({ ok: false, reason: 'stale' });
    expect(venueGate({ ...base, detail: nba(pts, ['2', '0']), fetchedAt: NOW + 60_000 })).toEqual({ ok: false, reason: 'stale' });
  });
  it('refuses sports with no surface and mismatched shot kinds', () => {
    expect(venueGate({ ...base, league: 'nfl', detail: detail('nfl', 'basketball', [pt('1', 'away')], ['2', '0']) })).toEqual({ ok: false, reason: 'no-sport-surface' });
    expect(venueGate({ ...base, league: 'nhl', detail: detail('nhl', 'basketball', [pt('1', 'away')], ['2', '0']) })).toEqual({ ok: false, reason: 'no-sport-surface' });
  });
  it('refuses when located events explain more than the scoreboard (wrong data)', () => {
    expect(venueGate({ ...base, detail: nba([pt('1', 'away'), pt('2', 'away', { value: 3 })], ['4', '0']) })).toEqual({ ok: false, reason: 'score-mismatch' });
    // side swapped: the home score cannot hold the away baskets
    expect(venueGate({ ...base, detail: nba([pt('1', 'away'), pt('2', 'away'), pt('3', 'away'), pt('4', 'away')], ['0', '8']) })).toEqual({ ok: false, reason: 'score-mismatch' });
  });
  it('refuses when events explain too little of a real score', () => {
    expect(venueGate({ ...base, detail: nba([pt('1', 'away')], ['30', '30']) })).toEqual({ ok: false, reason: 'low-coverage' });
  });
  it('refuses non-numeric scores and missing sides', () => {
    expect(venueGate({ ...base, detail: nba([pt('1', 'away')], ['–', '0']) })).toEqual({ ok: false, reason: 'no-score' });
    const d = nba([pt('1', 'away')], ['2', '0']);
    delete d.game.sides;
    expect(venueGate({ ...base, detail: d })).toEqual({ ok: false, reason: 'no-sides' });
  });
  it('distrusts a feed with many events off the surface and drops the few that are', () => {
    const bad = Array.from({ length: 6 }, (_, i) => pt(`b${i}`, 'away', { made: false, result: 'miss', x: 500 }));
    expect(venueGate({ ...base, detail: nba([pt('1', 'away'), ...bad], ['2', '0']) })).toEqual({ ok: false, reason: 'out-of-bounds' });
    const few = [...Array.from({ length: 9 }, (_, i) => pt(`m${i}`, 'away', { made: false, result: 'miss' })), pt('x', 'away', { made: false, result: 'miss', x: 500 })];
    const v = venueGate({ ...base, detail: nba([pt('1', 'away'), ...few], ['2', '0']) });
    expect(v.ok && v.points.some((p) => p.id === 'x')).toBe(false);
    expect(v.ok && v.points.length).toBe(10);
  });
  it('hockey: goals cannot exceed the score; baseball: home runs cannot exceed runs', () => {
    const g = (id: string, s: 'away' | 'home') => pt(id, s, { x: -50, y: 5, result: 'goal', value: undefined });
    expect(venueGate({ ...base, league: 'nhl', detail: detail('nhl', 'hockey', [g('1', 'away'), g('2', 'away')], ['1', '0']) })).toEqual({ ok: false, reason: 'score-mismatch' });
    expect(venueGate({ ...base, league: 'nhl', detail: detail('nhl', 'hockey', [g('1', 'away'), g('2', 'home')], ['1', '1']) }).ok).toBe(true);
    const hr = (id: string) => pt(id, 'home', { x: 125, y: 60, result: 'hr', value: undefined });
    expect(venueGate({ ...base, league: 'mlb', detail: detail('mlb', 'baseball', [hr('1'), hr('2')], ['0', '1']) })).toEqual({ ok: false, reason: 'score-mismatch' });
    expect(venueGate({ ...base, league: 'mlb', detail: detail('mlb', 'baseball', [hr('1'), hr('2')], ['0', '3']) }).ok).toBe(true);
  });
});

describe('bounds, mode, events', () => {
  it('inBounds per sport', () => {
    expect(inBounds('hockey', { x: -100, y: 42 })).toBe(true);
    expect(inBounds('hockey', { x: 120, y: 0 })).toBe(false);
    expect(inBounds('basketball', { x: 25, y: 0 })).toBe(true);
    expect(inBounds('basketball', { x: 25, y: 80 })).toBe(false);
    expect(inBounds('baseball', { x: 125, y: 203 })).toBe(true);
    expect(inBounds('baseball', { x: NaN, y: 1 })).toBe(false);
  });
  it('per-sport override beats the profile default', () => {
    expect(overlayMode({ liveOverlay: 'events', perSport: { nba: 'off' } }, 'nba')).toBe('off');
    expect(overlayMode({ liveOverlay: 'events', perSport: { nba: 'off' } }, 'nhl')).toBe('events');
  });
  it('the first look flashes nothing; later arrivals are new', () => {
    const pts = [pt('1', 'away'), pt('2', 'home')];
    expect(newEventIds(undefined, pts)).toEqual([]);
    expect(newEventIds(new Set(['1']), pts)).toEqual(['2']);
  });
  it('visibleEvents: events mode shows only fresh ones, pinned keeps a trail, off nothing', () => {
    const pts = Array.from({ length: TRAIL + 5 }, (_, i) => pt(`p${i}`, 'away'));
    const at = new Map([['p3', NOW - 1000], ['p4', NOW - EVENT_MS - 1]]);
    expect(visibleEvents('events', pts, at, NOW).map((p) => p.id)).toEqual(['p3']);
    expect(visibleEvents('pinned', pts, at, NOW)).toHaveLength(TRAIL);
    expect(visibleEvents('off', pts, at, NOW)).toEqual([]);
  });
});

describe('rendering', () => {
  const away = side('AWY', '4', 'c8102e');
  const home = side('HOM', '4', '1f5fbf');
  it('VenueScene draws the surface and one dot per event, pinging the fresh ones', () => {
    const html = renderToStaticMarkup(createElement(VenueScene, { kind: 'basketball', events: [pt('1', 'away'), pt('2', 'home', { made: false, result: 'miss' })], fresh: ['2'], away, home }));
    expect(html.match(/data-testid="venue-dot"/g)).toHaveLength(2);
    expect(html.match(/vn-ping/g)).toHaveLength(1);
    expect(html).toContain('#c8102e');
  });
  const props = { league: 'nba', gameId: 'g1', fetchedAt: NOW - 500, spoilerFree: false, prefs: { ...DEFAULT_SPORTS_VIEW, liveOverlay: 'pinned' as const }, now: NOW };
  it('LiveVenue renders for good data in the corner class, and nothing when the gate fails', () => {
    const good = nba([pt('1', 'away'), pt('2', 'home')], ['2', '2']);
    const on = renderToStaticMarkup(createElement(LiveVenue, { ...props, detail: good, variant: 'overlay' }));
    expect(on).toContain('data-testid="live-venue"');
    expect(on).toContain('vn-overlay vn-tr vn-m');
    const wrong = nba([pt('1', 'away'), pt('2', 'away')], ['0', '4']);
    expect(renderToStaticMarkup(createElement(LiveVenue, { ...props, detail: wrong }))).toBe('');
    expect(renderToStaticMarkup(createElement(LiveVenue, { ...props, detail: good, spoilerFree: true }))).toBe('');
    expect(renderToStaticMarkup(createElement(LiveVenue, { ...props, detail: good, fetchedAt: NOW - 120_000 }))).toBe('');
  });
  it('events mode: the overlay is empty until something happens, the inline panel keeps its trail', () => {
    const good = nba([pt('1', 'away'), pt('2', 'home')], ['2', '2']);
    const ev = { ...props, prefs: { ...DEFAULT_SPORTS_VIEW, liveOverlay: 'events' as const }, detail: good };
    expect(renderToStaticMarkup(createElement(LiveVenue, { ...ev, variant: 'overlay' }))).toBe('');
    expect(renderToStaticMarkup(createElement(LiveVenue, { ...ev, variant: 'panel' }))).toContain('vn-panel');
  });
});
