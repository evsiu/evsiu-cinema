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

/** a special as TMDB lists it */
export interface TmdbSpecial { number: number; name?: string; airDate?: string | null }
/** one under the library's numbers: from Sonarr's list, a file, or a release name */
export interface LibrarySpecial { number: number; name?: string | null; airDate?: string | null }
/** what a search found: the library's number, and the name when the release carries one */
export interface FoundSpecial { number: number; name?: string }

const TAIL_RX = /[ ._[(-]+(?:19|20)\d\d[ ._-]|[ ._[(-]+(?:2160p|1080[pi]|720p|576p|480p|4k|uhd|web|web[ ._-]?dl|webrip|blu[ ._-]?ray|bdrip|brrip|dvd(?:rip)?|hdtv|remux|repack|proper|internal|multi|amzn|nf|dsnp|hmax|x26[45]|h[ ._]?26[45]|xvid|hevc|aac|ac3|dts|ddp?[ ._]?\d)(?=$|[ ._\])-])/i;
const S0_RX = /\bS00[ ._-]?E(\d{1,3})(?![ ._-]?E?\d{1,3}\b)\b|\b0?0x(\d{2,3})\b/i;

/** the comparison form of a special's name; "Episode 3" and "Special 3" name nothing */
export function specialName(x: string | null | undefined): string {
  const n = (x ?? '').normalize('NFKD').replace(/[\u0300-\u036f'\u2019`]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return /^(?:(?:episode|special|tba|tbd)(?: \d+)?|\d+)$/.test(n) ? '' : n;
}

/** the special a release name belongs to */
export function specialOfRelease(title: string, names: string[]): FoundSpecial | undefined {
  const m = S0_RX.exec(title);
  if (!m || (names.length && !seriesNameMatches(title, names))) return undefined;
  const rest = title.slice(m.index + m[0].length);
  const cut = TAIL_RX.exec(rest);
  const name = specialName(cut ? rest.slice(0, cut.index) : '');
  return { number: Number(m[1] ?? m[2]), ...(name ? { name } : {}) };
}

/** which of TMDB's specials is which of the library's: TMDB number → library number. Only sure ones */
export function matchSpecials(tmdb: TmdbSpecial[], library: LibrarySpecial[]): Map<number, number> {
  const out = new Map<number, number>();
  const taken = new Set<number>();
  const pass = (key: (x: { name?: string | null; airDate?: string | null }) => string) => {
    const [a, b] = [tmdb.filter((x) => !out.has(x.number)), library.filter((x) => !taken.has(x.number))].map((list) => {
      const by = new Map<string, Set<number>>();
      for (const x of list) if (key(x)) by.set(key(x), (by.get(key(x)) ?? new Set()).add(x.number));
      return by;
    }) as [Map<string, Set<number>>, Map<string, Set<number>>];
    for (const [k, mine] of a) {
      const theirs = b.get(k);
      if (mine.size !== 1 || theirs?.size !== 1) continue;
      const [t, l] = [[...mine][0]!, [...theirs][0]!];
      if (taken.has(l)) continue;
      out.set(t, l);
      taken.add(l);
    }
  };
  pass((x) => specialName(x.name));
  pass((x) => x.airDate?.slice(0, 10) ?? '');
  return out;
}

export class Specials {
  private known = new Map<string, { at: number; /** how many specials TMDB listed then */ listed: number; found: FoundSpecial[] }>();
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
    return !!this.d.hedge && (!k || k.listed !== listed || this.now() - k.at > KNOWN_MS);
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
      const row = { at: this.now(), listed: q.listed, found: [...by.values()] };
      this.known.set(String(q.tmdbId), row);
      this.d.store.put(String(q.tmdbId), JSON.stringify(row));
    })().catch((e: Error) => this.d.log?.('looking for specials failed', { tmdb: q.tmdbId, why: e.message })).finally(() => this.looking.delete(q.tmdbId));
    this.looking.set(q.tmdbId, p);
    return p;
  }
}
