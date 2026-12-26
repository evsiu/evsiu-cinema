// Unreleased titles on every surface: the BFF field (map.ts / arrtruth.ts), the shared helpers, and the web controls
// (greyed + aria-disabled + still focusable + never plays; no DOM here, so the markup is rendered to a string).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ReleaseBook } from '../../server/src/arr/release-book';
import { ArrTruth } from '../../server/src/arr/arrtruth';
import { fromSeerr } from '../../server/src/catalog/map';
import type { SeerrMovieResult, SeerrTvResult } from '../../server/src/upstream/seerr';
import { comingBadge, isUnreleased, tmdbUnreleased, unreleasedFrom, unreleasedLabel } from '../../shared/release-gate';

// the web modules read `window` / `document` at import; this node environment has no DOM, so a bare stub is enough for rendering to a string
vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  const store = new Map<string, string>();
  g.window = g;
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.document = { documentElement: { classList: { contains: () => false, add: () => undefined, remove: () => undefined }, dataset: {}, style: {} }, addEventListener: () => undefined, createElement: () => ({ style: {}, setAttribute: () => undefined, getContext: () => null }), querySelector: () => null, body: {} };
  g.matchMedia = () => ({ matches: false, addEventListener: () => undefined, addListener: () => undefined });
  g.addEventListener = () => undefined;
  g.location = { href: 'http://localhost/', search: '', hash: '', pathname: '/' };
});
const { AvailabilityMark } = await import('../../web/src/components/ui');
const { ComingBadge, gateProps, UnreleasedNote } = await import('../../web/src/components/UnreleasedNote');
const { activation, Focusable } = await import('../../web/src/nav/spatial');

const NOW = Date.parse('2026-11-02T12:00:00Z');
const dayStr = (n: number) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10);

describe('shared helpers', () => {
  it('unreleasedFrom carries the date and the message', () => {
    expect(unreleasedFrom({ unreleased: true, date: '2026-12-25' })).toEqual({ until: '2026-12-25', label: 'Not released yet — Dec 25, 2026' });
    expect(unreleasedFrom({ unreleased: true })).toEqual({ label: 'Not released yet' });
    expect(unreleasedFrom({ unreleased: false })).toBeUndefined();
  });
  it('isUnreleased stops once the day has come (a stale cached page), keeps dateless ones', () => {
    const u = { until: '2026-12-25', label: 'x' };
    expect(isUnreleased({ unreleased: u }, NOW)).toBe(true);
    expect(isUnreleased({ unreleased: u }, Date.parse('2026-12-25T00:00:00Z'))).toBe(false);
    expect(isUnreleased({ unreleased: { label: 'x' } }, NOW)).toBe(true);
    expect(isUnreleased({}, NOW)).toBe(false);
    expect(isUnreleased(undefined, NOW)).toBe(false);
    expect(unreleasedLabel({ unreleased: u }, NOW)).toBe('x');
    expect(unreleasedLabel({ unreleased: u }, Date.parse('2027-01-01T00:00:00Z'))).toBe('');
  });
  it('still only in cinemas is said plainly, and a guessed date is never shown', () => {
    expect(unreleasedFrom({ unreleased: true, date: '2026-12-25', rule: 'only-in-cinemas' })).toEqual({ until: '2026-12-25', label: 'Still only in cinemas. Home release Dec 25, 2026', cinemas: true });
    const guess = unreleasedFrom({ unreleased: true, date: '2026-12-25', guess: true, rule: 'only-in-cinemas' })!;
    expect(guess).toEqual({ label: 'Still only in cinemas', cinemas: true });
    expect(comingBadge({ unreleased: guess }, NOW)).toBe('In cinemas');
  });
  it('comingBadge / tmdbUnreleased', () => {
    expect(comingBadge({ unreleased: { label: 'x' } }, NOW)).toBe('Coming soon');
    expect(comingBadge({}, NOW)).toBe('');
    expect(tmdbUnreleased(dayStr(10), false, NOW)).toMatchObject({ until: dayStr(10) });
    expect(tmdbUnreleased(dayStr(10), true, NOW)).toBeUndefined(); // on the NAS: never gated
    expect(tmdbUnreleased(dayStr(-10), false, NOW)).toBeUndefined();
    expect(tmdbUnreleased(undefined, false, NOW)).toBeUndefined();
  });
});

describe('BFF mapping', () => {
  const movie = (releaseDate: string, extra: Partial<SeerrMovieResult> = {}): SeerrMovieResult => ({ id: 7, mediaType: 'movie', title: 'T', releaseDate, ...extra }) as SeerrMovieResult;
  it('a future movie that is not on the NAS carries unreleased; releasedate unchanged', () => {
    const future = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const t = fromSeerr(movie(future), undefined);
    expect(t.unreleased).toMatchObject({ until: future });
    expect(t.unreleased!.label).toMatch(/^Not released yet — /);
    expect(t.releaseDate).toBe(future);
  });
  it('already out, or on the NAS, is not gated', () => {
    const future = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    expect(fromSeerr(movie('2020-01-01'), undefined).unreleased).toBeUndefined();
    expect(fromSeerr(movie(future), 'jf-item').unreleased).toBeUndefined();
  });
  it('a show with a future first air date', () => {
    const future = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const t = fromSeerr({ id: 9, mediaType: 'tv', name: 'S', firstAirDate: future } as SeerrTvResult, undefined);
    expect(t.unreleased?.until).toBe(future);
  });
  it('ArrTruth keeps Radarr’s own verdict from the /movie list it already reads (no extra call)', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(String(url));
      const body = String(url).includes('/api/v3/movie')
        ? [
            { id: 1, tmdbId: 100, monitored: true, hasFile: false, isAvailable: false, minimumAvailability: 'released', digitalRelease: new Date(NOW + 20 * 86_400_000).toISOString() },
            { id: 2, tmdbId: 101, monitored: true, hasFile: false, isAvailable: true },
          ]
        : { records: [] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const truth = new ArrTruth({ radarr: { url: 'http://r', apiKey: 'k' } }, fetchImpl, 30_000, () => NOW);
    const idx = await truth.index();
    const book = new ReleaseBook(() => NOW);
    expect(book.film(100, truth.releaseDates(idx, 100))).toMatchObject({ unreleased: true, date: dayStr(20) });
    expect(book.film(101, truth.releaseDates(idx, 101)).unreleased).toBe(false);
    expect(truth.releaseDates(idx, 999)).toBeUndefined();
    expect(calls.filter((c) => c.includes('/api/v3/movie')).length).toBe(1);
  });
});

describe('web controls', () => {
  const u = { until: '2099-01-01', label: 'Not released yet — Jan 1, 2099' };
  it('the availability mark says when it comes, not "Get"', () => {
    const on = renderToStaticMarkup(createElement(AvailabilityMark, { a: { state: 'ondemand' }, long: true, unreleased: u }));
    expect(on).toContain('Not released yet — Jan 1, 2099');
    expect(on).not.toContain('On demand');
    expect(on).toContain('data-unreleased="true"');
    const out = renderToStaticMarkup(createElement(AvailabilityMark, { a: { state: 'ondemand' }, long: true }));
    expect(out).toContain('On demand');
    expect(out).not.toContain('data-unreleased');
    // on the NAS wins over a stale field
    expect(renderToStaticMarkup(createElement(AvailabilityMark, { a: { state: 'ready' }, long: true, unreleased: u }))).toContain('Ready');
  });
  it('note and badge render only while unreleased', () => {
    expect(renderToStaticMarkup(createElement(UnreleasedNote, { label: u.label }))).toContain('data-testid="unreleased-note"');
    expect(renderToStaticMarkup(createElement(UnreleasedNote, { label: '' }))).toBe('');
    expect(renderToStaticMarkup(createElement(ComingBadge, { x: { unreleased: u } }))).toContain('Coming');
    expect(renderToStaticMarkup(createElement(ComingBadge, { x: {} }))).toBe('');
  });
  it('an unavailable control never runs its action on Enter or click: it explains instead', () => {
    const calls: string[] = [];
    const toasts: string[] = [];
    const g = gateProps(u.label, (t: string) => toasts.push(t));
    expect(g.unavailable).toBe(u.label);
    const run = activation(g.unavailable, () => calls.push('play'), g.onBlocked);
    run?.();
    expect(calls).toEqual([]);
    expect(toasts).toEqual([u.label]);
    // an available control runs its action
    activation(undefined, () => calls.push('play'), undefined)?.();
    expect(calls).toEqual(['play']);
    expect(gateProps('', () => undefined)).toEqual({});
  });
  it('renders greyed + aria-disabled, and not natively disabled (so a TV can still focus and read it)', () => {
    const html = renderToStaticMarkup(createElement(Focusable, { className: 'btn btn-capsule', unavailable: u.label, onBlocked: () => undefined, label: 'Play', testId: 'title-play' }, 'Play'));
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('is-unavailable');
    expect(html).not.toMatch(/\sdisabled(=|\s|>)/);
    expect(html).toContain(`aria-label="Play, ${u.label}"`);
    const ok = renderToStaticMarkup(createElement(Focusable, { className: 'btn', label: 'Play' }, 'Play'));
    expect(ok).not.toContain('aria-disabled');
    expect(ok).not.toContain('is-unavailable');
  });
});
