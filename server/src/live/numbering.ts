// Channel numbers for the free streaming lineup, laid out the way real TV lineups are (15 Dec 2026, Edison: "look up how channel numbers are
// assigned now ... and reorder the channels").
//
// What real lineups do (DIRECTV, Samsung TV Plus, Pluto TV, cable): local stations get the low numbers, then each kind of channel has its own
// block with room left to grow (DIRECTV: news / sports ~200-220, entertainment ~230-340, kids ~290-300, Spanish ~400s, premium movies 500s,
// music 800s; Samsung TV Plus US: news 1000s, then entertainment, sports, food, kids, movies, music in order). A channel keeps its number for
// years, so people learn it. Here:
//
//   antenna            its real over-the-air number (2.1 ... 69.x, from the tuner; never touched here)
//     100 -  299       local and community stations (call-sign stations, city news streams, public access)
//     300 -  499       news, business, weather (English-language world news too: BBC News, Sky News, DW, France 24 ...)
//     500 -  699       sports
//     700 - 1699       entertainment: drama, reality, comedy, classic TV, everything general
//    1700 - 1899       movies
//    1900 - 2099       kids and animation
//    2100 - 2299       documentary, science, history, nature, travel, outdoors
//    2300 - 2499       food, home, cars, relax
//    2500 - 2699       music
//    3000 - 3999       en español
//    4000 - 4999       UK 4000s, Ireland 4200s, Canada 4400s, Australia 4600s, New Zealand 4800s
//    5000 - 5999       other languages, grouped by language
//    9000 - 9999       overflow, only when a block is full
//
// Big names lead their block (CNN first in News, ESPN first in Sports); the rest follows by kind of channel, then name. That order only
// decides a channel's FIRST number: from then on it keeps it (stored in channel-numbers.json beside the playlist), a new channel takes the
// lowest free number of its block, and a channel that leaves the lineup holds its number for HOLD_DAYS before anything else may take it.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface NumberBlock { key: string; label: string; from: number; to: number }

export const BLOCKS: NumberBlock[] = [
  { key: 'local', label: 'Local and community', from: 100, to: 299 },
  { key: 'news', label: 'News, business, weather', from: 300, to: 499 },
  { key: 'sports', label: 'Sports', from: 500, to: 699 },
  { key: 'ent', label: 'Entertainment', from: 700, to: 1699 },
  { key: 'movies', label: 'Movies', from: 1700, to: 1899 },
  { key: 'kids', label: 'Kids and animation', from: 1900, to: 2099 },
  { key: 'docs', label: 'Documentary, science, travel', from: 2100, to: 2299 },
  { key: 'life', label: 'Food, home, cars, relax', from: 2300, to: 2499 },
  { key: 'music', label: 'Music', from: 2500, to: 2699 },
  { key: 'es', label: 'En español', from: 3000, to: 3999 },
  { key: 'gb', label: 'UK', from: 4000, to: 4199 },
  { key: 'ie', label: 'Ireland', from: 4200, to: 4399 },
  { key: 'ca', label: 'Canada', from: 4400, to: 4599 },
  { key: 'au', label: 'Australia', from: 4600, to: 4799 },
  { key: 'nz', label: 'New Zealand', from: 4800, to: 4999 },
  { key: 'lang', label: 'Other languages', from: 5000, to: 5999 },
  { key: 'more', label: 'More', from: 9000, to: 9999 },
];
const BLOCK = new Map(BLOCKS.map((b) => [b.key, b]));

/** a number stays reserved this long after its channel left the lineup (a channel that comes back gets its old number) */
export const HOLD_DAYS = 90;

export interface NumberedEntry { id: string; name: string; group: string; country?: string; /** ISO 639-3 ('eng', 'spa') when the source says */ lang?: string }

/** the group (category) each block takes, in the order its channels are first laid out */
const GROUPS: Record<string, string[]> = {
  news: ['News', 'Business', 'Weather'],
  sports: ['Sports'],
  movies: ['Movies'],
  kids: ['Kids', 'Family', 'Animation'],
  docs: ['Documentary', 'Science', 'Education', 'Culture', 'Travel', 'Outdoor'],
  life: ['Lifestyle', 'Cooking', 'Auto', 'Relax'],
  music: ['Music'],
  ent: ['Series', 'Entertainment', 'Comedy', 'Classic', 'General', 'Public'],
};
const GROUP_BLOCK = new Map(Object.entries(GROUPS).flatMap(([b, gs]) => gs.map((g) => [g.toLowerCase(), b] as const)));

/** the names that lead their block, in this order (lower case, as listed) */
const LEAD: Record<string, string[]> = {
  news: ['cnn', 'fox news channel', 'msnbc', 'ms now', 'cnbc', 'fox business network', 'bloomberg tv', 'abc news live', 'cbs news 24/7', 'nbc news now', 'newsmax tv', 'hln',
    'cnn international', 'cnn headlines', 'cnn fast', 'livenow from fox', 'scripps news', 'reuters tv', 'the weather channel', 'fox weather', 'weathernation', 'yahoo! finance',
    'cheddar news', 'bbc news', 'sky news', 'al jazeera english', 'dw english', 'dw', 'france 24 english', 'france 24', 'euronews', 'cbc news network', 'c-span'],
  sports: ['espn', 'espn 2', 'espn2', 'espnu', 'espnews', 'sec network', 'acc network', 'big ten network', 'fox sports 1', 'fs1', 'fox sports', 'fs2', 'nfl channel', 'nfl network',
    'mlb', 'mlb network', 'nba tv', 'the nba channel', 'nhl network', 'golf channel', 'pga tour', 'tennis channel', 'tennis channel 2', 'cbs sports hq', 'cbs sports golazo network',
    'nbc sports now', 'bein sports xtra', 'espn8: the ocho'],
  es: ['univision', 'telemundo internacional', 'unimas', 'galavision', 'estrella tv', 'cnn en espanol', 'cnn en español', 'n+ univision 24/7', 'noticias univision 24/7',
    'noticias telemundo ahora', 'tudn', 'espn latin america', 'espn 2 latin america'],
};
/** blocks that hold every kind of channel (a language, a country, the locals) lay them out in the lineup's own order: news, sports, ... */
const KINDS = ['news', 'sports', 'ent', 'movies', 'kids', 'docs', 'life', 'music'];

const ENGLISH_COUNTRIES = new Set(['US', 'GB', 'UK', 'IE', 'CA', 'AU', 'NZ', 'INT', '']);
const COUNTRY_BLOCK: Record<string, string> = { GB: 'gb', UK: 'gb', IE: 'ie', CA: 'ca', AU: 'au', NZ: 'nz' };

/** Spanish-language channels the source does not label (FAST services list them by name): "en Español", "Cine de Oro", "ViX ...", Telemundo */
const SPANISH = /\b(?:en espa[nñ]ol|espa[nñ]ol|spanish|latino|latina|latinoam[eé]rica|latin america|telenovelas?|novelas(?: turcas)?|pel[ií]culas|noticias|deportes|vix|canela(?: tv)?|univision|unim[aá]s|telemundo|estrella(?: tv| news)?|azteca|caso cerrado|mexican[ao]|galavisi[oó]n|tudn|el chavo|la rosa de guadalupe|la fea|grandes parejas|cine (?:de|retro|aventura|rom[aá]ntico|terror|acci[oó]n|comedia|cl[aá]sico|mexicano|latino|familiar|western))\b/i;
/** a broadcast call sign: four letters from K or W (KTLA, WABC-TV, WFTS-TV 32.1), or three with a -TV / -DT style suffix */
const CALL_SIGN = /^(?:[KW][A-Z]{3}(?:-?(?:TV|DT|LD|CD|LP|CA|D))?|[KW][A-Z]{2}-(?:TV|DT|LD|CD))(?=[\s\d-]|$)/;
/** city news streams of the national networks (Xumo / Pluto / CBS's own) */
const CITY_NEWS = /^(?:fox local\b|cbs news (?!24\/7)[a-z]|nbc \d+ [a-z]|nbc (?:bay area|connecticut) news|news12\b|spectrum news\b|action news\b|boston 25\b)/i;
/** public access and community stations */
const COMMUNITY = /\b(?:channel \d+|access|community|city of|county|public|government|tv ?\d{1,2})\b/i;

const isSpanish = (e: NumberedEntry): boolean => (e.lang ? e.lang === 'spa' : SPANISH.test(e.name));

/** which block a channel's number comes from */
export function blockOf(e: NumberedEntry): string {
  const lang = e.lang?.toLowerCase();
  if (isSpanish(e)) return 'es';
  if (lang && lang !== 'eng') return 'lang';
  const cc = (e.country ?? '').toUpperCase();
  // no language listed and a country where English isn't spoken (Pluto Italia, Lebanese channels ...): other languages
  if (!lang && !ENGLISH_COUNTRIES.has(cc)) return 'lang';
  const g = (e.group || 'General').toLowerCase();
  const kind = GROUP_BLOCK.get(g) ?? 'ent';
  // world news in English sits with the news, wherever it comes from
  if (kind === 'news' && !CITY_NEWS.test(e.name) && !(cc === 'US' && CALL_SIGN.test(e.name))) return 'news';
  if (COUNTRY_BLOCK[cc]) return COUNTRY_BLOCK[cc]!;
  if (isLocal(e, kind)) return 'local';
  return kind;
}

function isLocal(e: NumberedEntry, kind: string): boolean {
  if (!['news', 'ent', 'docs'].includes(kind)) return false;
  if (CALL_SIGN.test(e.name.trim()) || CITY_NEWS.test(e.name)) return true;
  if (e.group === 'Public') return true;
  // community channels come from iptv-org (the FAST services have none, and "Pluto TV ... 24" style names are not stations)
  return !/^(?:pluto|stvp|xumo|ftv)\./.test(e.id) && ['general', 'public', 'education', 'culture'].includes((e.group || 'General').toLowerCase()) && COMMUNITY.test(e.name);
}

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const US_FIRST = (c?: string) => ((c ?? '').toUpperCase() === 'US' ? 0 : 1);

/** the order a block's NEW channels are laid out in: leading names, then kind of channel, then home country first, then name */
export function firstOrder(block: string): (a: NumberedEntry, b: NumberedEntry) => number {
  const lead = LEAD[block] ?? [];
  const groups = GROUPS[block] ?? [];
  const leadAt = (e: NumberedEntry) => { const i = lead.indexOf(e.name.trim().toLowerCase()); return i < 0 ? lead.length : i; };
  const groupAt = (e: NumberedEntry) => { const i = groups.findIndex((g) => g.toLowerCase() === (e.group || 'General').toLowerCase()); return i < 0 ? groups.length : i; };
  // other languages: by language (or, when none is listed, by country), so each language sits together
  const langOf = (e: NumberedEntry) => (block === 'lang' ? (e.lang ?? `~${(e.country ?? '').toLowerCase()}`) : '');
  const mixed = !GROUPS[block];
  const kindAt = (e: NumberedEntry) => (mixed ? KINDS.indexOf(GROUP_BLOCK.get((e.group || 'General').toLowerCase()) ?? 'ent') : 0);
  return (a, b) => leadAt(a) - leadAt(b) || langOf(a).localeCompare(langOf(b)) || kindAt(a) - kindAt(b) || groupAt(a) - groupAt(b) || US_FIRST(a.country) - US_FIRST(b.country) || natural.compare(a.name, b.name);
}

interface Rec { n: number; b: string; seen: number }

/** the lasting channel -> number book (one per server) */
export class ChannelNumbers {
  private book = new Map<string, Rec>();
  constructor(private file?: string, private log: (m: string) => void = () => undefined) {
    if (!file) return;
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as { v?: number; ch?: Record<string, Rec> };
      for (const [k, r] of Object.entries(j.ch ?? {})) if (Number.isInteger(r?.n) && typeof r.b === 'string') this.book.set(k, { n: r.n, b: r.b, seen: Number(r.seen) || 0 });
    } catch { /* first run */ }
  }

  get size(): number { return this.book.size; }

  /** the channel's lasting key: its source id (iptv-org id, pluto.<slug>, stvp.<id>, xumo.<id>) */
  static keyOf(e: Pick<NumberedEntry, 'id' | 'name'>): string { return (e.id || `name:${e.name}`).trim().toLowerCase(); }

  /**
   * A number for every entry: the one it had (same block), else the lowest free number of its block. Returns the numbers in entry order.
   * Numbers of channels that left are held for HOLD_DAYS.
   */
  assign<E extends NumberedEntry>(entries: E[], now = Date.now()): number[] {
    const hold = HOLD_DAYS * 86_400_000;
    for (const [k, r] of this.book) if (now - r.seen > hold) this.book.delete(k);
    const out = new Array<number>(entries.length);
    const taken = new Set<number>([...this.book.values()].map((r) => r.n));
    const keys = new Set<string>();
    const keyAt: string[] = [];
    const fresh = new Map<string, number[]>();
    entries.forEach((e, i) => {
      let k = ChannelNumbers.keyOf(e);
      if (keys.has(k)) k = `${k}#${e.name.trim().toLowerCase()}`;
      keys.add(k);
      keyAt[i] = k;
      const b = blockOf(e);
      const r = this.book.get(k);
      // an overflowed channel keeps its overflow number too (moving it would shift what people learned)
      if (r && (r.b === b || r.b === 'more')) { r.seen = now; out[i] = r.n; return; }
      if (r) { this.book.delete(k); this.book.set(`was:${k}:${r.n}`, { ...r, seen: now }); } // moved to another block: its old number is held, not handed on at once
      (fresh.get(b) ?? fresh.set(b, []).get(b)!).push(i);
    });
    let added = 0;
    for (const [b, idx] of fresh) {
      idx.sort((x, y) => firstOrder(b)(entries[x]!, entries[y]!));
      for (const i of idx) {
        const k = keyAt[i]!;
        const n = this.free(BLOCK.get(b)!, taken) ?? this.free(BLOCK.get('more')!, taken);
        if (n === undefined) continue; // 10,000 channels: nothing left to give (IPTV_MAX keeps the lineup far below that)
        taken.add(n);
        this.book.set(k, { n, b: n >= BLOCK.get('more')!.from ? 'more' : b, seen: now });
        out[i] = n;
        added++;
      }
    }
    if (added) this.log(`iptv: channel numbers: ${added} new, ${entries.length - added} kept`);
    return out;
  }

  private free(b: NumberBlock, taken: Set<number>): number | undefined {
    for (let n = b.from; n <= b.to; n++) if (!taken.has(n)) return n;
    return undefined;
  }

  save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ v: 1, ch: Object.fromEntries(this.book) }));
    } catch (e) { this.log(`iptv: channel numbers not saved: ${(e as Error).message}`); }
  }
}
