import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BLOCKS, ChannelNumbers, HOLD_DAYS, blockOf, type NumberedEntry } from '../../server/src/live/numbering';
import { compareChannelNumber, orderByNumber } from '../../shared/live/channelOrder';
import { buildM3u, NUMBERED_HEADER, type IptvEntry } from '../../server/src/live/iptvorg';

const e = (name: string, group = 'General', extra: Partial<NumberedEntry> = {}): NumberedEntry => ({ id: `${name.replace(/\W+/g, '')}.us`, name, group, country: 'US', ...extra });
const range = (key: string) => BLOCKS.find((b) => b.key === key)!;
const inBlock = (n: number, key: string) => n >= range(key).from && n <= range(key).to;

describe('channel number blocks (how real lineups group channels)', () => {
  it('puts each kind of channel in its own block', () => {
    expect(blockOf(e('CNN', 'News'))).toBe('news');
    expect(blockOf(e('Bloomberg TV', 'Business'))).toBe('news');
    expect(blockOf(e('The Weather Channel', 'Weather'))).toBe('news');
    expect(blockOf(e('ESPN', 'Sports'))).toBe('sports');
    expect(blockOf(e('Pluto TV Action Movies', 'Movies', { id: 'pluto.action' }))).toBe('movies');
    expect(blockOf(e('Nick Jr. Club', 'Kids'))).toBe('kids');
    expect(blockOf(e('Pluto TV Anime', 'Animation', { id: 'pluto.anime' }))).toBe('kids');
    expect(blockOf(e('Love Nature', 'Documentary'))).toBe('docs');
    expect(blockOf(e('America\'s Test Kitchen', 'Cooking'))).toBe('life');
    expect(blockOf(e('Stingray Hits', 'Music'))).toBe('music');
    expect(blockOf(e('Beverly Hillbillies', 'Classic'))).toBe('ent');
    expect(blockOf(e('Bravo', 'General'))).toBe('ent');
  });
  it('local stations, city news and public access go to the local block', () => {
    expect(blockOf(e('WFTS-TV 32.1', 'News'))).toBe('local');
    expect(blockOf(e('KIIO-LD 10.1', 'Documentary'))).toBe('local');
    expect(blockOf(e('FOX LOCAL Atlanta', 'News', { id: 'xumo.99951426' }))).toBe('local');
    expect(blockOf(e('CBS News Boston', 'News'))).toBe('local');
    expect(blockOf(e('NBC 4 New York News', 'News', { id: 'xumo.99951163' }))).toBe('local');
    expect(blockOf(e('CAN TV21', 'General'))).toBe('local');
    expect(blockOf(e('Access Nashua', 'General'))).toBe('local');
    // not stations
    expect(blockOf(e('CBS News 24/7', 'News'))).toBe('news');
    expect(blockOf(e('WWE', 'Sports'))).toBe('sports');
    expect(blockOf(e('Adult Swim Channel 5', 'Animation'))).toBe('kids');
    expect(blockOf(e('Pluto TV Bang Bang', 'Movies', { id: 'pluto.bang' }))).toBe('movies');
  });
  it('Spanish-language channels go to en español, by the listed language or by name', () => {
    expect(blockOf(e('CNN en Espanol', 'News'))).toBe('es');
    expect(blockOf(e('Telemundo Noticias Texas', 'News', { id: 'xumo.1' }))).toBe('es');
    expect(blockOf(e('Cine de Oro', 'Movies', { id: 'stvp.X' }))).toBe('es');
    expect(blockOf(e('Some Channel', 'General', { lang: 'spa' }))).toBe('es');
    expect(blockOf(e('Retro TV', 'Classic'))).toBe('ent');
  });
  it('English world news joins the news block; other English countries get their own block; other languages theirs', () => {
    expect(blockOf(e('BBC News', 'News', { country: 'UK', id: 'BBCNews.uk' }))).toBe('news');
    expect(blockOf(e('Sky News', 'News', { country: 'IE' }))).toBe('news');
    expect(blockOf(e('RTÉ One', 'General', { country: 'IE' }))).toBe('ie');
    expect(blockOf(e('ABC TV', 'General', { country: 'AU' }))).toBe('au');
    expect(blockOf(e('Gusto TV', 'Cooking', { country: 'CA', lang: 'eng' }))).toBe('ca');
    expect(blockOf(e('C Malayalam TV', 'General', { country: 'CA', lang: 'mal' }))).toBe('lang');
    expect(blockOf(e('Film Azione – Pluto TV', 'Movies', { country: 'IT', id: 'ftv.filmazione' }))).toBe('lang');
    expect(blockOf(e('TRT World', 'News', { country: 'TR', lang: 'eng' }))).toBe('news');
  });
});

describe('lasting channel numbers', () => {
  it('lays a block out with the big names first, then by kind and name', () => {
    const list = [e('Newsmax TV', 'News'), e('Yahoo! Finance', 'Business'), e('MSNBC', 'News'), e('CNN', 'News'), e('ABC News Live 10', 'News'), e('ABC News Live 2', 'News'), e('Fox News Channel', 'News')];
    const n = new ChannelNumbers().assign(list);
    const by = Object.fromEntries(list.map((x, i) => [x.name, n[i]]));
    expect(by.CNN).toBe(300);
    expect(by['Fox News Channel']).toBe(301);
    expect(by.MSNBC).toBe(302);
    // natural order: 2 before 10
    expect(by['ABC News Live 2']!).toBeLessThan(by['ABC News Live 10']!);
  });
  it('keeps a channel\'s number when others come and go; a new one takes the lowest free number of its block', () => {
    const book = new ChannelNumbers();
    const day = 86_400_000;
    const a = [e('CNN', 'News'), e('HLN', 'News'), e('ESPN', 'Sports')];
    const first = book.assign(a, 0);
    expect(first).toEqual([300, 301, 500]);
    // MSNBC is new (leads the block by name, but CNN and HLN keep theirs), HLN left
    const second = book.assign([e('MSNBC', 'News'), e('CNN', 'News'), e('ESPN', 'Sports')], day);
    expect(second).toEqual([302, 300, 500]);
    // HLN's 301 is held; a newcomer skips it
    expect(book.assign([e('CNN', 'News'), e('Cheddar News', 'News')], 2 * day)).toEqual([300, 303]);
    // HLN comes back inside the hold: its old number
    expect(book.assign([e('HLN', 'News')], 3 * day)).toEqual([301]);
  });
  it('frees a number only after the hold', () => {
    const book = new ChannelNumbers();
    book.assign([e('Old', 'Music')], 0);
    expect(book.assign([e('New', 'Music')], 10 * 86_400_000)).toEqual([2501]);
    expect(book.assign([e('Newer', 'Music')], (HOLD_DAYS + 11) * 86_400_000)).toEqual([2500]);
  });
  it('a full block spills into the overflow block, and the book survives a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chnum-'));
    const file = join(dir, 'channel-numbers.json');
    const book = new ChannelNumbers(file);
    const many = Array.from({ length: 201 }, (_, i) => e(`Music ${i}`, 'Music'));
    const n = book.assign(many, 0);
    expect(n.filter((x) => inBlock(x, 'music')).length).toBe(200);
    expect(n.filter((x) => inBlock(x, 'more')).length).toBe(1);
    expect(new Set(n).size).toBe(201);
    book.save();
    expect(JSON.parse(readFileSync(file, 'utf8')).v).toBe(1);
    expect(new ChannelNumbers(file).assign(many, 1)).toEqual(n);
  });
  it('a channel that moves to another block gets a number there', () => {
    const book = new ChannelNumbers();
    expect(book.assign([e('Flip', 'General')], 0)).toEqual([700]);
    expect(book.assign([e('Flip', 'Movies')], 1)).toEqual([1700]);
  });
});

describe('the playlist and the guide order', () => {
  const entry = (name: string, number?: number): IptvEntry => ({ id: name, name, group: 'News', country: 'US', url: `https://x/${name}.m3u8`, quality: 720, ...(number ? { number } : {}) });
  it('writes the lasting numbers, in number order, with the numbered header', () => {
    const m3u = buildM3u([entry('B', 501), entry('A', 300)]);
    expect(m3u.startsWith(NUMBERED_HEADER)).toBe(true);
    expect(m3u.indexOf('tvg-chno="300"')).toBeLessThan(m3u.indexOf('tvg-chno="501"'));
  });
  it('orders by number: antenna sub-channels first, then the lineup, no number last', () => {
    const l = [{ name: 'X', number: '1004' }, { name: 'Ant 7.2', number: '7.2' }, { name: 'Ant 2.1', number: '2.1' }, { name: 'None', number: '' }, { name: 'News', number: 300 }, { name: 'Ant 7.10', number: '7.10' }];
    expect(orderByNumber(l).map((c) => c.name)).toEqual(['Ant 2.1', 'Ant 7.2', 'Ant 7.10', 'News', 'X', 'None']);
    const sorted = orderByNumber(l);
    expect(orderByNumber(sorted)).toBe(sorted);
    expect(compareChannelNumber({ number: '300' }, { number: 300 })).toBe(0);
  });
});
