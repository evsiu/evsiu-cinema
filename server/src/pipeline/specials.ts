// A show's specials (season 0): deleted scenes, webisodes, Christmas episodes. Edison, 30 Dec 2026: "only specials we can really get", so a special is
// listed when it is in the library, on its way, or a search found a copy of it.
//
// TMDB and TheTVDB (Sonarr, release names, Jellyfin) number specials differently far more often than episodes, so a number alone proves nothing: pressing
// Play on "Deleted Scenes" would fetch some other special. A special is matched by its name, or by an air day only one special on each side has.
// One indexer search per show, when its page is open, remembered for KNOWN_MS; nothing is fetched before Play.
import type { HedgedSearch, Hit } from './hedged-search';
import { seriesNameMatches } from './hedged-search';
import { hardcodedSubs } from './release-rank';
import type { CutStore } from './cuts';

const KNOWN_MS = 14 * 86_400_000;
const LATE_MS = 10_000;
/** how names are read from releases: a row kept by an older reading is looked up again */
const READING = 2;

/** a special as TMDB lists it */
export interface TmdbSpecial { number: number; name?: string; airDate?: string | null }
/** one under the library's numbers: from Sonarr's list, a file, or a release name */
export interface LibrarySpecial { number: number; name?: string | null; airDate?: string | null }
/** what a search found: the library's number, and the name when the release carries one */
export interface FoundSpecial { number: number; name?: string }

const TAIL_RX = /[ ._[(-]+(?:19|20)\d\d[ ._-]|[ ._[(-]+(?:2160p|1080[pi]|720p|576p|480p|4k|uhd|web|web[ ._-]?dl|webrip|blu[ ._-]?ray|bdrip|brrip|dvd(?:rip)?|hdtv|remux|repack|proper|internal|multi|amzn|nf|dsnp|hmax|x26[45]|h[ ._]?26[45]|xvid|hevc|aac|e?ac-?3|e-ac-?3|flac|av1|10bit|hdr(?:10)?|dts|ddp?[ ._]?\d)(?=$|[ ._\])-])/i;
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const ORDINAL_RX = new RegExp(`\\b(?:${ORDINALS.join('|')})\\b`, 'g');
const S0_RX = /\bS00[ ._-]?E(\d{1,3})(?![ ._-]?E?\d{1,3}\b)\b|\b0?0x(\d{2,3})\b/i;

/** the comparison form of a special's name ("Webisodes: The Third Floor" = "The 3rd Floor"); "Episode 3" and "Special 3" name nothing */
export function specialName(x: string | null | undefined): string {
  const n = (x ?? '').normalize('NFKD').replace(/[\u0300-\u036f'\u2019`]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/^webisodes? (?=\p{L}|\d+\p{L})/u, '').replace(ORDINAL_RX, (w) => { const i = ORDINALS.indexOf(w) + 1; return `${i}${['st', 'nd', 'rd'][i - 1] ?? 'th'}`; });
  return /^(?:(?:episode|special|tba|tbd)(?: \d+)?|\d+)$/.test(n) ? '' : n;
}

/** the special a release name belongs to */
export function specialOfRelease(title: string, names: string[]): FoundSpecial | undefined {
  const m = S0_RX.exec(title);
  if (!m || (names.length && !seriesNameMatches(title, names))) return undefined;
  const rest = title.slice(m.index + m[0].length);
  const cut = TAIL_RX.exec(rest);
  const name = specialName(cut ? rest.slice(0, cut.index) : rest);
  return { number: Number(m[1] ?? m[2]), ...(name ? { name } : {}) };
}

/**
 * "Webisodes.Blackmail.Part3.Kelly" is a piece of "Webisodes.Blackmail", posted under the same number: when the whole one is there too, Play
 * must not fetch a piece of it
 */
export function withoutPieces<T extends { title?: string | null }>(rows: T[]): T[] {
  const read = rows.map((r) => specialOfRelease(r.title ?? '', []));
  const whole = new Set(read.flatMap((f) => (f?.name ? [`${f.number}|${f.name}`] : [])));
  return rows.filter((_, i) => {
    const f = read[i];
    const base = f?.name && /^(.+?) part ?\d{1,2} ./.exec(f.name)?.[1];
    return !base || !whole.has(`${f!.number}|${base}`);
  });
}

/** several of TMDB's specials that are one in the library: "Blackmail: Oscar", "Blackmail: Andy"... are its "Blackmail" */
export interface SpecialSet { name: string; parts: number[] }

/** the sets in TMDB's list, by the comparison form of their shared name; the show's own name before a colon makes no set */
function setsOf(tmdb: TmdbSpecial[], showNames: string[]): Map<string, SpecialSet> {
  const own = new Set(showNames.map(specialName));
  const sets = new Map<string, SpecialSet>();
  for (const x of tmdb) {
    const head = /^(.+?):\s/.exec(x.name ?? '')?.[1];
    const k = specialName(head);
    if (!k || own.has(k)) continue;
    const s = sets.get(k) ?? { name: head!.replace(/^webisodes?\s*-\s*/i, ''), parts: [] };
    s.parts.push(x.number);
    sets.set(k, s);
  }
  for (const [k, s] of sets) if (s.parts.length < 2) sets.delete(k);
  return sets;
}

/** one name goes on where the other stops: a release that dropped the last word, or added some. Three words at least, and never up to a number */
function goesOn(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.split(' ').length >= 3 && long.startsWith(`${short} `) && !/^(?:part |vol(?:ume)? )?\d/.test(long.slice(short.length + 1));
}

/** which of TMDB's specials is which of the library's: TMDB number → library number. Only sure ones. `sets`: filled with the sets found whole, by the TMDB number that stands for each */
export function matchSpecials(tmdb: TmdbSpecial[], library: LibrarySpecial[], showNames: string[] = [], sets: Map<number, SpecialSet> = new Map()): Map<number, number> {
  const out = new Map<number, number>();
  const taken = new Set<number>();
  // parts of a set found whole: they are in it, so nothing else may be taken for them
  const inside = new Set<number>();
  const pair = (t: number, l: number) => { out.set(t, l); taken.add(l); };
  const pass = (key: (x: { name?: string | null; airDate?: string | null }) => string) => {
    const [a, b] = [tmdb.filter((x) => !out.has(x.number) && !inside.has(x.number)), library.filter((x) => !taken.has(x.number))].map((list) => {
      const by = new Map<string, Set<number>>();
      for (const x of list) if (key(x)) by.set(key(x), (by.get(key(x)) ?? new Set()).add(x.number));
      return by;
    }) as [Map<string, Set<number>>, Map<string, Set<number>>];
    for (const [k, mine] of a) {
      const theirs = b.get(k);
      if (mine.size !== 1 || theirs?.size !== 1) continue;
      const [t, l] = [[...mine][0]!, [...theirs][0]!];
      if (!taken.has(l)) pair(t, l);
    }
  };
  pass((x) => specialName(x.name));

  for (const [k, s] of setsOf(tmdb, showNames)) {
    const whole = new Set(library.filter((x) => specialName(x.name) === k).map((x) => x.number));
    if (whole.size !== 1) continue;
    const l = [...whole][0]!;
    const free = s.parts.filter((n) => !out.has(n));
    // "The Podcast" itself is in TMDB's list too: that one stands for it
    if (!taken.has(l) && free.length) { pair(free[0]!, l); sets.set(free[0]!, s); }
    if (taken.has(l)) for (const n of free) inside.add(n);
  }

  const near = (x: string, list: { number: number; name?: string | null }[]) => new Set(list.filter((y) => goesOn(x, specialName(y.name))).map((y) => y.number));
  for (const t of tmdb) {
    const name = specialName(t.name);
    if (!name || out.has(t.number) || inside.has(t.number)) continue;
    const theirs = near(name, library);
    const l = [...theirs][0];
    if (theirs.size !== 1 || taken.has(l!)) continue;
    // no other special of TMDB's fits any of that one's names
    if (library.filter((x) => x.number === l).every((x) => [...near(specialName(x.name), tmdb)].every((n) => n === t.number))) pair(t.number, l!);
  }

  pass((x) => x.airDate?.slice(0, 10) ?? '');
  return out;
}

export class Specials {
  private known = new Map<string, { at: number; /** how many specials TMDB listed then */ listed: number; found: FoundSpecial[]; reading?: number }>();
  private looking = new Map<number, Promise<void>>();

  constructor(private d: { store: CutStore; hedge?: Pick<HedgedSearch, 'search'>; now?: () => number; lateMs?: number; log?: (msg: string, d?: Record<string, unknown>) => void }) {
    for (const r of d.store.all()) try { this.known.set(r.key, JSON.parse(r.value)); } catch { /* a broken row is looked up again */ }
  }

  private now(): number { return (this.d.now ?? Date.now)(); }

  found(tmdbId: number): FoundSpecial[] {
    return this.known.get(String(tmdbId))?.found ?? [];
  }

  /** nobody has looked, it was long ago, or TMDB lists other specials now */
  pending(tmdbId: number, listed: number): boolean {
    const k = this.known.get(String(tmdbId));
    return !!this.d.hedge && (!k || k.listed !== listed || k.reading !== READING || this.now() - k.at > KNOWN_MS);
  }

  /** one search for the whole season; one that could not run (budget, indexers away) teaches nothing and is tried another time */
  look(q: { tmdbId: number; tvdbId: number; names: string[]; listed: number }): Promise<void> {
    const have = this.looking.get(q.tmdbId);
    if (have || !this.d.hedge) return have ?? Promise.resolve();
    const p = (async () => {
      const r = await this.d.hedge!.search({ kind: 'tv', tvdbId: q.tvdbId, season: 0, names: q.names }, 'resolve');
      const late = r.complete ? [] : await Promise.race([r.late.catch(() => [] as Hit[]), new Promise<Hit[]>((res) => setTimeout(() => res([]), this.d.lateMs ?? LATE_MS).unref?.())]);
      if (!r.perIndexer.some((x) => x.status === 'ok')) return;
      const by = new Map<string, FoundSpecial>();
      for (const h of [...r.hits, ...late]) {
        const f = h.title && !hardcodedSubs(h.title) ? specialOfRelease(h.title, q.names) : undefined;
        if (f) by.set(`${f.number}|${f.name ?? ''}`, f);
      }
      const row = { at: this.now(), listed: q.listed, reading: READING, found: [...by.values()] };
      this.known.set(String(q.tmdbId), row);
      this.d.store.put(String(q.tmdbId), JSON.stringify(row));
    })().catch((e: Error) => this.d.log?.('looking for specials failed', { tmdb: q.tmdbId, why: e.message })).finally(() => this.looking.delete(q.tmdbId));
    this.looking.set(q.tmdbId, p);
    return p;
  }
}
