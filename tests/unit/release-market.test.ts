// Copies packed for another country's viewers (server/src/pipeline/release-market.ts). 26 Dec 2026: a friend who reads English got a French
// copy of Naruto Shippuden: French + Japanese audio, French subtitles only.
import { describe, expect, it } from 'vitest';
import { goodInstead, homeFirst, madeForElsewhere } from '../../server/src/pipeline/release-market';
import { marketOf } from '../../server/src/pipeline/release-prefilter';
import type { TriageCandidate } from '../../server/src/pipeline/release-triage';

const cand = (title: string, rank: number): TriageCandidate => ({ sig: title, guid: title, indexerId: 1, title, rank });
const order = (titles: string[], m: Parameters<typeof homeFirst>[1]) => homeFirst(titles.map(cand), m).map((c) => c.title);

describe('made for another country', () => {
  const rows: [string, string, string[], boolean][] = [
    // anime, watched in English
    ['Naruto.Shippuden.S01E01.MULTi.1080p.WEB.x264-FRGRP', 'Japanese', ['en'], true],
    ['Naruto.Shippuden.S01E01.FRENCH.1080p.WEB.x264-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.VOSTFR.1080p.WEB.x264-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.GERMAN.DL.1080p.WEB.x264-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.DUAL.LATINO.1080p.WEB-DL-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.DUAL.PT-BR.1080p.WEB-DL-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.iTA.JAP.1080p.WEB-DL-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.LEKTOR.PL.1080p.WEB-DL-GRP', 'ja', ['en'], true],
    ['Naruto.Shippuden.S01E01.1080p.CR.WEB-DL.AAC2.0.H.264-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.JAPANESE.1080p.WEB-DL-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.DUAL.1080p.WEB-DL-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.Dual-Audio.1080p.BluRay-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.JPN.ENG.FRE.1080p.WEB-DL-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.Multi-Audio.1080p.CR.WEB-DL-GRP', 'ja', ['en'], false],
    ['Naruto.Shippuden.S01E01.MULTi.1080p.CR.WEB-DL.MSubs-GRP', 'ja', ['en'], false],
    ['[Group] Naruto Shippuden - S01E01 (1080p) [Multiple Subtitle]', 'ja', ['en'], false],
    // a Korean show, an Indian film
    ['Squid.Game.S01E01.MULTi.2160p.NF.WEB-DL-GRP', 'ko', ['en'], true],
    ['Squid.Game.S01E01.2160p.NF.WEB-DL-GRP', 'ko', ['en'], false],
    ['RRR.2022.Hindi.Tamil.Telugu.1080p.WEB-DL.ESubs-GRP', 'te', ['en'], false],
    // a film or show in English: MULTi and GERMAN.DL still carry the English sound; a plain dub doesn't
    ['Dune.Part.Two.2024.MULTi.2160p.WEB-DL-GRP', 'English', ['en'], false],
    ['Dune.Part.Two.2024.GERMAN.DL.2160p.WEB-DL-GRP', 'English', ['en'], false],
    ['Dune.Part.Two.2024.VOSTFR.2160p.WEB-DL-GRP', 'English', ['en'], false],
    ['Dune.Part.Two.2024.TRUEFRENCH.2160p.WEB-DL-GRP', 'English', ['en'], true],
    ['The.French.Dispatch.2021.1080p.WEB-DL-GRP', 'English', ['en'], false],
    // a French film: French is its own language
    ['Amelie.2001.FRENCH.1080p.BluRay-GRP', 'French', ['en'], false],
    ['Amelie.2001.MULTi.1080p.BluRay-GRP', 'French', ['en'], false],
    ['Amelie.2001.GERMAN.1080p.BluRay-GRP', 'French', ['en'], true],
    // a French household keeps its French copies
    ['Naruto.Shippuden.S01E01.MULTi.1080p.WEB.x264-FRGRP', 'ja', ['fr'], false],
    ['Naruto.Shippuden.S01E01.GERMAN.DL.1080p.WEB.x264-GRP', 'ja', ['fr'], true],
  ];
  for (const [title, original, yours, want] of rows) it(`${want ? 'elsewhere' : 'ours'}: ${title} (${original}, ${yours})`, () => expect(madeForElsewhere(title, { original, yours })).toBe(want));
  it('claims nothing when the original language is not known', () => expect(madeForElsewhere('Some.Show.S01E01.FRENCH.1080p-GRP', { yours: ['en'] })).toBe(false));
});

describe('the order', () => {
  const ja = { original: 'Japanese', yours: ['en'] };
  const fr = 'Naruto.S01E01.MULTi.1080p.WEB-FR';
  it('ours goes first at the same resolution or one step below, the rest keeps its order', () => {
    expect(order([fr, 'Naruto.S01E01.1080p.WEB-A', 'Naruto.S01E01.1080p.WEB-B'], ja)).toEqual(['Naruto.S01E01.1080p.WEB-A', 'Naruto.S01E01.1080p.WEB-B', fr]);
    expect(order([fr, 'Naruto.S01E01.720p.WEB-A'], ja)).toEqual(['Naruto.S01E01.720p.WEB-A', fr]);
  });
  it('a DVD copy never replaces a 1080p one, and a whole season never one episode', () => {
    expect(order([fr, 'Naruto.S01E01.480p.DVDRip-A'], ja)).toEqual([fr, 'Naruto.S01E01.480p.DVDRip-A']);
    expect(order([fr, 'Naruto.S01.1080p.WEB-A'], ja)).toEqual([fr, 'Naruto.S01.1080p.WEB-A']);
    expect(goodInstead('A.S01E01.1080p-X', 'A.S01E01.2160p-Y')).toBe(true);
    expect(goodInstead('A.S01E01.720p-X', 'A.S01E01.2160p-Y')).toBe(false);
    expect(goodInstead('A.2013.2160p.AI.Upscale-X', 'A.2013.1080p-Y')).toBe(false);
  });
  it('nothing is dropped, and the foreign ones are marked so a slower check of ours is waited for', () => {
    const out = homeFirst([cand(fr, 0), cand('Naruto.S01E01.1080p.WEB-A', 3)], ja);
    expect(out.map((c) => [c.rank, !!c.elsewhere])).toEqual([[0, false], [1, true]]);
    const same = [cand('Naruto.S01E01.1080p.WEB-A', 3), cand('Naruto.S01E01.1080p.WEB-B', 7)];
    expect(homeFirst(same, ja)).toBe(same);
  });
  it('a language picked for the title is ours too; picking the original changes nothing', () => {
    expect(order([fr, 'Naruto.S01E01.1080p.WEB-A'], marketOf({ lang: { original: 'Japanese', want: 'fr' } }))[0]).toBe(fr);
    expect(order([fr, 'Naruto.S01E01.1080p.WEB-A'], marketOf({ lang: { original: 'Japanese', want: 'ja' } }))[0]).toBe('Naruto.S01E01.1080p.WEB-A');
    expect(marketOf({ lang: { want: 'fr' } })).toBeUndefined();
  });
});
