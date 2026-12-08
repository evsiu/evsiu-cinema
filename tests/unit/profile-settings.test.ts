import { describe, expect, it } from 'vitest';
import { StateDb } from '../../server/src/state';

describe('profile settings store', () => {
  it('round-trips per profile and keeps profiles apart', () => {
    const db = new StateDb(':memory:');
    expect(db.getSettings('a')).toBeNull();
    db.putSettings('a', JSON.stringify({ sportsView: { hidden: ['pace'] } }), 5);
    db.putSettings('b', JSON.stringify({ glass: 'on' }), 6);
    db.putSettings('a', JSON.stringify({ sportsView: { hidden: [] } }), 7);
    expect(JSON.parse(db.getSettings('a')!.json)).toEqual({ sportsView: { hidden: [] } });
    expect(db.getSettings('a')!.at).toBe(7);
    expect(JSON.parse(db.getSettings('b')!.json)).toEqual({ glass: 'on' });
  });
});

import { indexTvLogos } from '../../server/src/live/iptvorg';
describe('tv-logos index', () => {
  it('keeps CNN and CNN International apart', () => {
    const m = indexTvLogos(['countries/world-europe/cnn-int.png', 'countries/united-states/cnn-us.png', 'countries/united-kingdom/cnn-international-uk.png']);
    expect(m.get('cnn')).toContain('united-states');
    expect(m.get('cnninternational')).toBeTruthy();
    expect(m.get('cnninternational')).not.toBe(m.get('cnn'));
  });
});

import { playerGain } from '../../web/src/components/previewGain';
describe('player taper', () => { it('is monotone, full at 100, silent at 0', () => { expect(playerGain(0)).toBe(0); expect(playerGain(100)).toBe(1); expect(playerGain(50)).toBeLessThan(0.4); expect(playerGain(30)).toBeLessThan(playerGain(31)); }); });

import { mergeSameId, urlRank } from '../../server/src/live/iptvorg';
describe('stream order of a merged channel', () => {
  it('the broadcaster\'s own feed leads and a session-bound aggregator link goes last', () => {
    const e = (url: string, alts?: string[]) => ({ id: 'BloombergTV.us', name: 'Bloomberg TV', group: 'News', country: 'US', url, quality: 480, ...(alts ? { alts } : {}) });
    const out = mergeSameId([e('https://jmp2.uk/plu-1.m3u8'), e('https://cdn.example/b.m3u8'), e('https://bloomberg.com/media-manifest/streams/us.m3u8')]);
    expect(out[0]!.url).toBe('https://bloomberg.com/media-manifest/streams/us.m3u8');
    expect(out[0]!.alts!.at(-1)).toBe('https://jmp2.uk/plu-1.m3u8');
    expect(urlRank('https://jmp2.uk/x')).toBeGreaterThan(urlRank('https://cdn.example/x'));
  });
});

describe('mergeSameId', () => {
  it('turns twin rows of one channel into one with failover streams', () => {
    const e = (id: string, name: string, url: string, alts?: string[]) => ({ id, name, group: 'News', country: 'US', url, quality: 480, ...(alts ? { alts } : {}) });
    const out = mergeSameId([e('BloombergTV.us', 'Bloomberg TV', 'https://pluto/x.m3u8'), e('CNN.us', 'CNN', 'https://c/1.m3u8'), e('BloombergTV.us', 'Bloomberg Television (US)', 'https://bloomberg.com/us.m3u8', ['https://b/2.m3u8'])]);
    expect(out.length).toBe(2);
    expect(out[0]!.alts).toEqual(['https://bloomberg.com/us.m3u8', 'https://b/2.m3u8']);
    expect(out[1]!.name).toBe('CNN');
  });
});

import { languageName, tracksFrom } from '../../server/src/catalog/map';
describe('track labels are language names', () => {
  it('names languages and only disambiguates duplicates', () => {
    expect(languageName('eng')).toBe('English');
    expect(languageName('fre')).toBe('French');
    expect(languageName('und')).toBeUndefined();
    const { audio, subs } = tracksFrom(undefined, [
      { Type: 'Audio', Index: 1, Language: 'eng', DisplayTitle: 'English - Dolby Digital - 5.1 - Default' },
      { Type: 'Audio', Index: 2, Language: 'jpn', DisplayTitle: 'Japanese - AAC - Stereo' },
      { Type: 'Subtitle', Index: 3, Language: 'eng', DisplayTitle: 'English - SubRip', IsTextSubtitleStream: true },
      { Type: 'Subtitle', Index: 4, Language: 'eng', DisplayTitle: 'English - Forced - SubRip', IsTextSubtitleStream: true },
    ] as never, (u) => u);
    expect(audio.map((a) => a.label)).toEqual(['English', 'Japanese']);
    expect(subs.map((a) => a.label)).toEqual(['English', 'English (Forced)']);
  });
});
