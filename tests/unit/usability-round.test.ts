// The usability round of 23 Dec 2026: the small rules behind the fixes, each on its own.
import { describe, expect, it } from 'vitest';
import { partyTicketOf, linkCodeOf } from '../../shared/partyLink';
import { subtitleMode } from '../../shared/title-prefs';
import { mainSubtitles, plainTrackName } from '../../shared/subtitle-list';
import type { Settings } from '../../shared/types';
import { titleFor } from '../../web/src/app/pageTitle';
import { shelfStop, trapTarget } from '../../web/src/nav/tabKey';
import { letterAct } from '../../web/src/player/letterKeys';

describe('party links', () => {
  it('reads a same-home link, with or without the address', () => {
    expect(partyTicketOf('https://media.example/party/abcDEF123456')).toBe('abcDEF123456');
    expect(partyTicketOf('/party/abc%3D123456')).toBe('abc=123456');
    expect(partyTicketOf('https://home.example/evsiu/party/abcDEF123456/')).toBe('abcDEF123456');
  });
  it('leaves the other kind, and anything else, alone', () => {
    for (const x of ['https://party.example/Ab3dE9xYz12Q', 'https://home/together/join#evsiu-party-1.abc', 'party', '']) expect(partyTicketOf(x)).toBeNull();
    expect(linkCodeOf('https://media.example/party/abcDEF123456')).toBeNull();
  });
});

describe('subtitle names', () => {
  it('says the language, not the file format', () => {
    expect(plainTrackName('English · Blu-ray (PGS)')).toBe('English');
    expect(plainTrackName('Spanish (ASS)')).toBe('Spanish');
    expect(plainTrackName('English (SDH)')).toBe('English (SDH)');
    expect(plainTrackName('Classic Greek')).toBe('Classic Greek');
    expect(plainTrackName('PGS')).toBe('PGS'); // never an empty row
  });
  it('one row a language first, the other versions apart', () => {
    const t = (index: number, language: string, label: string, format?: string) => ({ index, language, label, format });
    const { main, others } = mainSubtitles([t(1, 'eng', 'English (Forced)'), t(2, 'eng', 'English · Blu-ray (PGS)', 'burn-in'), t(3, 'eng', 'English', 'vtt'), t(4, 'spa', 'Spanish (SDH)')]);
    expect(main.map((x) => x.index)).toEqual([3, 4]);
    expect(others.map((x) => x.index)).toEqual([1, 2]);
  });
});

describe('when subtitles show', () => {
  const s = (x: Partial<Settings>) => subtitleMode(x as Settings);
  it('keeps what an older app had saved', () => {
    expect(s({ subtitleMode: 'always' })).toBe('always');
    expect(s({ subtitleMode: 'off' })).toBe('off');
    expect(s({})).toBe('needed');
  });
});

describe('player letters', () => {
  it('does what every video site does', () => {
    expect(letterAct({ key: 'M' }, false)).toEqual({ do: 'mute' });
    expect(letterAct({ key: 'j' }, false)).toEqual({ do: 'skip', sec: -10 });
    expect(letterAct({ key: '3' }, false)).toEqual({ do: 'jump', at: 0.3 });
    expect(letterAct({ key: '?' }, false)).toEqual({ do: 'help' });
  });
  it('a held M does not flicker, live has no tenths, and remote keys are not letters', () => {
    expect(letterAct({ key: 'm', repeat: true }, false)).toBeNull();
    expect(letterAct({ key: '3' }, true)).toBeNull();
    for (const key of ['ArrowLeft', 'Enter', ' ', 'MediaPlayPause', 'GoBack', undefined]) expect(letterAct({ key }, false)).toBeNull();
  });
});

describe('Tab', () => {
  it('stops once on a shelf: where Tab is, else the ring, else the last one, else the first', () => {
    expect(shelfStop(['a', 'b', 'c'], null, 'b', 'c')).toBe('b');
    expect(shelfStop(['a', 'b', 'c'], null, null, 'c')).toBe('c');
    expect(shelfStop(['a', 'b', 'c'], null, null, 'gone')).toBe('a');
  });
  it('stays inside an open sheet', () => {
    expect(trapTarget(['a', 'b'], 'b', false)).toBe('a');
    expect(trapTarget(['a', 'b'], 'a', true)).toBe('b');
    expect(trapTarget(['a', 'b'], 'a', false)).toBeNull();
  });
});

describe('page titles', () => {
  it('names the page, and the thing on it', () => {
    expect(titleFor('/')).toBe('evsiu Media');
    expect(titleFor('/movies')).toBe('Movies, evsiu Media');
    expect(titleFor('/title/show/x', 'Low Tide')).toBe('Low Tide, evsiu Media');
  });
});
