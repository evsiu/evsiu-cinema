// What the app knows about release dates beyond Radarr's and Sonarr's own: TMDB's facts per film, titles someone pressed Play on although their date could not be trusted, and
// why each refused title was refused. One shared book, so the page, the request, the re-searches and the sweeper all give the same answer.
import { episodeGate, filmVerdict, ruleText, type FilmVerdict, type RadarrMovieDates, type ReleaseGate, type SonarrEpisodeDates, type SourceAnswer, type TmdbFacts } from '../../../shared/release-gate';

export interface BookStore {
  load(): { key: string; value: string; at: number }[];
  save(key: string, value: string, at: number): void;
}
export interface Refusal {
  key: string;
  title?: string;
  /** where it was refused: 'page', 'search', 'sweep' */
  by: string;
  at: string;
  rule: string;
  why: string;
  date?: string;
  uncertain: boolean;
  sources: SourceAnswer[];
}

const FACTS_FRESH = 6 * 3_600_000;
const MAX = 3000;
const REFUSALS = 300;

export class ReleaseBook {
  private facts = new Map<number, { at: number; f: TmdbFacts }>();
  private marks = new Map<string, number>();
  private refusals = new Map<string, Refusal>();
  private store?: BookStore;
  private lookup?: (tmdbId: number) => Promise<TmdbFacts | undefined>;

  constructor(private now: () => number = Date.now) {}

  attach(store: BookStore, lookup?: (tmdbId: number) => Promise<TmdbFacts | undefined>): void {
    this.store = store;
    this.lookup = lookup;
    for (const r of store.load()) {
      try {
        if (r.key.startsWith('film:')) this.facts.set(Number(r.key.slice(5)), { at: r.at, f: JSON.parse(r.value) as TmdbFacts });
        else if (r.key.startsWith('mark:')) this.marks.set(r.key.slice(5), r.at);
        else if (r.key.startsWith('no:')) this.refusals.set(r.key.slice(3), JSON.parse(r.value) as Refusal);
      } catch { /* a damaged row is read again from its source */ }
    }
  }

  private put(key: string, value: unknown): void {
    try { this.store?.save(key, JSON.stringify(value), this.now()); } catch { /* memory still has it */ }
  }

  // ---------- films ----------
  noteFilm(tmdbId: number, f: TmdbFacts): void {
    const same = JSON.stringify(this.facts.get(tmdbId)?.f) === JSON.stringify(f);
    this.facts.delete(tmdbId);
    this.facts.set(tmdbId, { at: this.now(), f });
    if (this.facts.size > MAX) this.facts.delete(this.facts.keys().next().value as number);
    if (!same) this.put(`film:${tmdbId}`, f);
  }
  /** TMDB's facts read again when they are missing or old; a failed read keeps what is known */
  async refresh(tmdbId: number | undefined): Promise<void> {
    if (!tmdbId || !this.lookup || this.now() - (this.facts.get(tmdbId)?.at ?? 0) < FACTS_FRESH) return;
    const f = await this.lookup(tmdbId).catch(() => undefined);
    if (f) this.noteFilm(tmdbId, f);
  }
  knows(tmdbId: number): boolean {
    return this.facts.has(tmdbId);
  }
  film(tmdbId: number | undefined, m: RadarrMovieDates | undefined, now = this.now()): FilmVerdict {
    return filmVerdict(m, tmdbId ? this.facts.get(tmdbId)?.f : undefined, !!tmdbId && this.marks.has(`movie:${tmdbId}`), now);
  }

  // ---------- episodes ----------
  /** `ep:<sonarr id>` is written too once Sonarr's id is known: the re-searches only have that one */
  episode(ep: (SonarrEpisodeDates & { id?: number }) | undefined, now = this.now()): ReleaseGate {
    return ep?.id && this.marks.has(`ep:${ep.id}`) ? { unreleased: false } : episodeGate(ep, now);
  }

  mark(key: string): void {
    if (this.marks.has(key)) return;
    this.marks.set(key, this.now());
    this.put(`mark:${key}`, 1);
  }
  marked(key: string): boolean {
    return this.marks.has(key);
  }

  // ---------- why a title was refused ----------
  refused(key: string, by: string, v: FilmVerdict, title?: string): Refusal {
    const r: Refusal = { key, ...(title ? { title } : {}), by, at: new Date(this.now()).toISOString(), rule: v.rule, why: ruleText(v.rule), ...(v.date ? { date: v.date } : {}), uncertain: !!v.uncertain, sources: v.sources };
    const old = this.refusals.get(key);
    this.refusals.delete(key);
    this.refusals.set(key, r);
    if (this.refusals.size > REFUSALS) this.refusals.delete(this.refusals.keys().next().value as string);
    // a page opened again and again writes nothing new
    if (!old || old.rule !== r.rule || old.by !== r.by || JSON.stringify(old.sources) !== JSON.stringify(r.sources)) this.put(`no:${key}`, r);
    return r;
  }
  view(): { refused: Refusal[]; asked: { key: string; at: string }[] } {
    return { refused: [...this.refusals.values()].reverse(), asked: [...this.marks].map(([key, at]) => ({ key, at: new Date(at).toISOString() })).reverse() };
  }
}

let shared: ReleaseBook | undefined;
export const sharedReleaseBook = (): ReleaseBook => (shared ??= new ReleaseBook());
