// Marvel phase rows come from Wikidata (catalog/mcu-phases.ts): the parser never guesses, a thin answer never replaces a good list,
// and the copy saved with the app answers while Wikidata is down.
import { describe, expect, it } from 'vitest';
import { McuPhases, parsePhases } from '../../server/src/catalog/mcu-phases';
import saved from '../../server/src/catalog/mcu-phases.json';

const row = (id: string, phase: string, label = 'X', saga = 'The Infinity Saga') => ({ tmdbMovie: { value: id }, phaseOrdinal: { value: phase }, itemLabel: { value: label }, sagaLabel: { value: saga } });

describe('MCU phases (Wikidata)', () => {
  it('the saved copy: phases 1-6, Iron Man in One, Endgame in Three, Thunderbolts* in Five, First Steps in Six, no repeats', () => {
    const by = new Map(saved.map((f) => [f.tmdb, f.phase]));
    expect(by.get(1726)).toBe(1);
    expect(by.get(299534)).toBe(3);
    expect(by.get(986056)).toBe(5);
    expect(by.get(617126)).toBe(6);
    expect(new Set(saved.map((f) => f.phase))).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(by.size).toBe(saved.length);
  });
  it('rows without a phase number or a TMDB id are left out; a film listed twice keeps its first phase', () => {
    const got = parsePhases({ results: { bindings: [row('1726', '1'), row('', '2'), row('99', 'x'), row('1726', '2'), row('5|6', '4')] } });
    expect(got.map((f) => [f.tmdb, f.phase])).toEqual([[1726, 1], [5, 4], [6, 4]]);
  });
  it('a failed or thin Wikidata answer keeps the list it has', async () => {
    const down = new McuPhases(null, (async () => ({ ok: false, status: 503 })) as unknown as typeof fetch);
    await down.refresh();
    expect(down.films().length).toBe(saved.length);
    const thin = new McuPhases(null, (async () => ({ ok: true, json: async () => ({ results: { bindings: [row('1726', '1')] } }) })) as unknown as typeof fetch);
    await thin.refresh();
    expect(thin.films().length).toBe(saved.length);
  });
  it('a full Wikidata answer replaces the saved copy (a new film joins its phase)', async () => {
    const bindings = [...saved.map((f) => row(String(f.tmdb), String(f.phase), f.title, f.saga)), row('424242', '6', 'New Film', 'The Multiverse Saga')];
    const p = new McuPhases(null, (async () => ({ ok: true, json: async () => ({ results: { bindings } }) })) as unknown as typeof fetch);
    await p.refresh();
    expect(p.films().find((f) => f.tmdb === 424242)?.phase).toBe(6);
  });
});
