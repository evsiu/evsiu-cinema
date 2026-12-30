// A title without subtitles (30 Dec 2026, a friend's Louis Theroux): the server looks for them while it plays.
import { describe, expect, it, vi } from 'vitest';
import { SubtitleRequests } from '../../server/src/pipeline/subrequests';
import { playExtraFrom, playExtraOf } from '../../server/src/catalog/catalog';
import { subtitleRequestNote } from '../../web/src/components/titleMenuLogic';
import { languageNotes } from '../../shared/subs/language-notes';
import { onlineLanguages, onlineTrack } from '../../shared/subs/online';
import { plannedTranslations } from '../../shared/subs/translated';
import { startSubtitleTrack } from '../../shared/subtitle-pick';
import type { Track } from '../../shared/types';

const t = (index: number, language: string, label = language, more: Partial<Track> = {}): Track => ({ index, language, label, format: 'vtt', url: `/u/${index}`, ...more });

describe('what a play offers when the copy lacks your language', () => {
  it('no subtitles at all: yours are looked for', () => {
    expect(onlineLanguages([], ['en'])).toEqual(['en']);
    expect(onlineLanguages([], ['pt-br', 'por'])).toEqual(['pt']);
  });
  it('only the forced lines are there: the full ones are looked for, and start before the forced ones', () => {
    const forced = t(3, 'eng', 'English · Forced');
    expect(onlineLanguages([forced], ['en'])).toEqual(['en']);
    const list = [forced, onlineTrack('en', 0, '/s/evsiu/f/en')];
    expect(startSubtitleTrack(list, 'en', 'eng')).toBe(950_000);
    expect(startSubtitleTrack(list, 'off', 'eng')).toBe(3);
  });
  it('the copy has them, as pictures too, or a translation can be made: nothing is offered', () => {
    expect(onlineLanguages([t(2, 'eng')], ['en'])).toEqual([]);
    expect(onlineLanguages([t(2, 'eng', 'English', { format: 'burn-in', url: undefined })], ['en'])).toEqual([]);
    expect(onlineLanguages([t(2, 'fre'), t(900_001, 'en', 'English · Translated', { translated: { from: 2 } })], ['en'])).toEqual([]);
  });
  it('the offer is never taken for the copy\'s own track', () => {
    const o = onlineTrack('en', 0, '/s/evsiu/f/en');
    expect(plannedTranslations([o])?.tracks.some((x) => x.translated?.from !== o.index)).not.toBe(true);
    expect(languageNotes({ audioTracks: [t(1, 'eng')], subtitleTracks: [o] }, 'en').subtitles).toContain('look for them online');
  });
  it('the menu promises no translated track when there is nothing to translate', () => {
    for (const st of [{ status: 'working' }, { status: 'failed' }, { status: 'failed', down: true }]) expect(subtitleRequestNote('en', st, false)).not.toMatch(/translated track/);
  });
});

it('a restart keeps the translated subtitles of a playing title', () => {
  const trans = { from: 2, fromLang: 'fre', path: '/m/a.fr.srt', lang: { 900001: 'en' } };
  expect(playExtraFrom(JSON.stringify(playExtraOf({ trans } as never))).trans).toEqual(trans);
});

describe('the search', () => {
  const cfg = { bazarr: { url: 'http://bz', apiKey: 'k' }, radarr: { url: 'http://rd', apiKey: 'r' } };
  const target = { itemId: 'a', kind: 'movie' as const, tmdbId: '1' };
  function rig(o: { listedAfter?: number; found?: boolean } = {}) {
    const s = { profile: 1, reads: 0, got: false, searchedOn: [] as number[] };
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      const m = init?.method ?? 'GET';
      if (u.startsWith('http://rd/')) return Response.json([{ id: 7 }]);
      if (u.endsWith('/languages/profiles')) return Response.json([{ profileId: 1, items: [1] }, { profileId: 2, items: [1, 2, 3] }]);
      if (m === 'POST' && u.includes('/api/movies?')) { s.profile = Number(/profileid=(\d+)/.exec(u)![1]); return new Response(null, { status: 204 }); }
      if (u.includes('/api/providers/movies')) {
        if (m === 'POST') { s.got = true; return new Response(null, { status: 204 }); }
        s.searchedOn.push(s.profile);
        return Response.json({ data: o.found === false ? [] : [{ language: 'fr', provider: 'x', subtitle: 'one', score: 60, forced: 'False', hearing_impaired: 'False' }] });
      }
      if (u.startsWith('http://bz/api/movies?')) return Response.json({ data: s.reads++ < (o.listedAfter ?? 0) ? [] : [{ profileId: s.profile, subtitles: s.got ? [{ code2: 'fr', path: '/m/a.fr.srt' }] : [] }] });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    return { s, sr: new SubtitleRequests(cfg, { fetchImpl, sleep: async () => undefined }) };
  }
  it('lists every language, then puts the title back on its own short list', async () => {
    const { s, sr } = rig();
    sr.request(target, 'fr');
    expect(await sr.settled('a', 'fr', 5000)).toEqual({ status: 'ready' });
    expect(sr.pathOf('a', 'fr')).toBe('/m/a.fr.srt');
    expect(s.searchedOn).toEqual([2]);
    expect(s.profile).toBe(1);
  });
  it('waits for Bazarr to hear of a file that has just arrived', async () => {
    const { sr } = rig({ listedAfter: 3 });
    sr.request(target, 'fr');
    expect((await sr.settled('a', 'fr', 5000)).status).toBe('ready');
  });
  it('a file Bazarr never lists is asked for again, not given up on for the day', async () => {
    const { sr } = rig({ listedAfter: 1000 });
    sr.request(target, 'fr');
    expect(await sr.settled('a', 'fr', 5000)).toMatchObject({ status: 'failed', down: true });
    expect(sr.gaveUp('a', 'fr')).toBe(false);
  });
  it('nobody has them: not offered again that day', async () => {
    const { sr } = rig({ found: false });
    sr.request(target, 'fr');
    await sr.settled('a', 'fr', 5000);
    expect(sr.gaveUp('a', 'fr')).toBe(true);
  });
  it('a player waits no longer than it was told', async () => {
    const sr = new SubtitleRequests(cfg, { fetchImpl: vi.fn(() => new Promise(() => undefined)) as unknown as typeof fetch });
    sr.request(target, 'fr');
    expect((await sr.settled('a', 'fr', 20)).status).toBe('working');
  });
});
