import { describe, expect, it } from 'vitest';
import { brotliCompressSync, constants } from 'node:zlib';
import type { LiveChannel, LiveProgram } from '../../shared/types';
import { isPackedGuide, packGuide, unpackGuide } from '../../shared/live/wire';

const json = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const roundTrip = (g: LiveChannel[]) => unpackGuide(json(packGuide(g)));

function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** a guide shaped like the live one: many channels, half of them without programmes, repeated titles, whole-minute times */
function fakeGuide(nCh: number, seed = 1): LiveChannel[] {
  const r = rng(seed);
  const titles = ['News at Noon', 'Law & Order', 'Paid Programming', 'NFL Live', 'Bluey', 'Movie: Heat', 'Antiques Roadshow', 'Ελληνικά ✓'];
  const genres = ['News', 'Drama', 'Sports', 'Kids', undefined];
  const t0 = Date.parse('2026-12-13T00:00:00Z');
  return Array.from({ length: nCh }, (_, i): LiveChannel => {
    const hex = Array.from({ length: 32 }, () => Math.floor(r() * 16).toString(16)).join('');
    let t = t0 + Math.floor(r() * 4) * 15 * 60_000;
    const n = r() < 0.5 ? 0 : Math.floor(r() * 40);
    const programs = Array.from({ length: n }, (): LiveProgram => {
      const len = (1 + Math.floor(r() * 8)) * 15 * 60_000;
      const gap = r() < 0.1 ? 5 * 60_000 : 0;
      const start = new Date(t + gap).toISOString().replace('.000Z', 'Z');
      t += gap + len;
      const p: LiveProgram = { id: Array.from({ length: 32 }, () => Math.floor(r() * 16).toString(16)).join(''), title: titles[Math.floor(r() * titles.length)]!, start, end: new Date(t).toISOString().replace('.000Z', 'Z') };
      const g = genres[Math.floor(r() * genres.length)];
      if (g) p.genre = g;
      if (r() < 0.6) p.episode = `S${1 + Math.floor(r() * 9)} · E${1 + Math.floor(r() * 20)} · Part ${Math.floor(r() * 1000)}`;
      if (r() < 0.1) p.isSports = true;
      if (r() < 0.1) p.isNews = true;
      if (r() < 0.05) p.isKids = true;
      if (r() < 0.05) p.isMovie = true;
      if (r() < 0.2) p.isNew = true;
      if (r() < 0.05) p.seriesId = 's' + i;
      return p;
    });
    return {
      id: `jf-${hex}`, number: String(1000 + i), name: `Channel ${i}`, logoSeed: hex, source: 'streaming', favorite: r() < 0.05, hd: r() < 0.5,
      logo: { kind: 'url', url: `/api/img?src=jfl%3A${hex}&lv=4&sig=abc` } as LiveChannel['logo'], programs,
      ...(r() < 0.01 ? { altIds: ['jf-x'] } : {}),
    };
  });
}

describe('guide wire form (GET /api/live?wire=2)', () => {
  it('gives back exactly the same guide', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const g = fakeGuide(200, seed);
      expect(roundTrip(g)).toEqual(json(g));
    }
  });

  it('keeps odd times, unknown fields, false flags and empty guides as they were', () => {
    const odd: LiveChannel[] = [
      { id: 'jf-a', number: 1, name: 'A', logoSeed: 'a', programs: [
        { id: 'p1', title: 'Fractional', start: '2026-12-13T00:00:00.5000000Z', end: '2026-12-13T01:00:00Z' },
        { id: 'p2', title: 'No end', start: '2026-12-13T01:00:00Z', end: '' },
        { id: 'p3', title: 'Back in time', start: '2026-12-12T23:00:00Z', end: '2026-12-13T00:30:00Z', isNew: false, timerId: 't1', seriesTimerId: 'st1', overview: 'Hi' },
        { id: 'p4', title: '', start: '2026-12-13T02:00:00+01:00', end: '2026-12-13T03:00:00Z', genre: '', episode: '' },
        { id: 'p5', title: 'Zero length', start: '2026-12-13T03:00:00Z', end: '2026-12-13T03:00:00Z' },
      ] },
      { id: 'jf-b', number: '2.1', name: 'B', logoSeed: 'b', dead: true, vpn: 'off', programs: [] },
    ];
    (odd[0]!.programs[0] as unknown as Record<string, unknown>).someday = { x: [1, 2] };
    expect(roundTrip(odd)).toEqual(json(odd));
    expect(roundTrip([])).toEqual([]);
  });

  it('is recognised, and an old array answer is not', () => {
    expect(isPackedGuide(json(packGuide(fakeGuide(3))))).toBe(true);
    expect(isPackedGuide(fakeGuide(3))).toBe(false);
    expect(isPackedGuide(null)).toBe(false);
  });

  it('is much smaller to parse and smaller to send', () => {
    const g = fakeGuide(1000, 9);
    const before = JSON.stringify(g);
    const after = JSON.stringify(packGuide(g));
    const br = (s: string) => brotliCompressSync(s, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }).length;
    expect(after.length).toBeLessThan(before.length * 0.6);
    expect(br(after)).toBeLessThan(br(before));
  });
});
