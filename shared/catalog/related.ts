// "You might also like" / "Because you watched": what is genuinely related to one title.
//
// TMDB's own recommendations are one signal, not the answer: measured on 9 Dec 2026 they put Rush Hour 2 next to The Dark
// Knight, Paycheck and xXx next to Inception and an all-English list next to Money Heist, and TMDB's "similar" list is
// worse (pages of 0-vote titles). So the candidates come from several sources and are scored on what actually makes two
// titles related:
//   1. the franchise (the movie's TMDB collection) first, in release order;
//   2. shared TMDB keywords, weighted by how rare each keyword is (IDF over the whole catalogue: "jidaigeki" says far more
//      than "based on novel or book"), read from discover lists of the best-known titles carrying each keyword;
//   3. TMDB's recommendations (collaborative), the same director / creator, the same original language for a non-English
//      title, and, weakly, TMDB's similar list;
//   4. gates that are never crossed: animation ↔ live action, documentary ↔ fiction, kids/family ↔ grown-up, talk /
//      news / reality / soap ↔ scripted, no shared genre, too few votes to be anything but filler.
// Pure and deterministic (tests/unit/related.test.ts); the BFF (catalog.similar) fetches the inputs.
import type { Candidate } from './merge';

export interface RelatedSource {
  tmdbId: number;
  kind: 'movie' | 'tv';
  genreIds: number[];
  /** original language (ISO 639-1) */
  language?: string;
  year?: number;
}

/** one keyword of the source: how many titles carry it (`total`) and the best-known of them */
export interface KeywordList<D = unknown> {
  total: number;
  /** the keyword itself ("heist"), shown as the reason a title is linked */
  name?: string;
  items: Candidate<D>[];
}

export interface RelatedInput<D = unknown> {
  src: RelatedSource;
  /** TMDB recommendations, in TMDB's order (pages 1-2) */
  recs: Candidate<D>[];
  /** TMDB similar, in TMDB's order */
  similar: Candidate<D>[];
  /** the movie's collection parts (any order) */
  franchise: Candidate<D>[];
  keywords: KeywordList<D>[];
  /** titles in the catalogue the keyword lists were read from (same kind, same vote floor): the IDF base */
  catalogSize: number;
  /** other work of the director(s) / creator(s), best known first */
  people: Candidate<D>[];
  /** best-known titles in the source's original language and genres (non-English sources only) */
  sameLanguage: Candidate<D>[];
  limit?: number;
}

const ANIMATION = 16;
const DOCUMENTARY = 99;
const FAMILY = 10751;
const KIDS = 10762;
/** TV News, Reality, Soap, Talk: never mixed into scripted recommendations (and the other way round) */
const UNSCRIPTED = new Set([10763, 10764, 10766, 10767]);

/** a title with fewer votes than this is filler (unknown even to TMDB's own users); same-language picks of a non-English title get 40 % of it */
export const RELATED_VOTE_FLOOR = { movie: 100, tv: 40 } as const;
const MAX_FRANCHISE = 6;

interface Acc<D> {
  c: Candidate<D>;
  rec: number;
  sim: number;
  kw: number;
  kwn: number;
  people: number;
  lang: number;
  franchise: boolean;
  /** the rarest keyword this candidate shares with the source */
  kwName?: string;
}

/** why a related title is linked to its source: the single strongest real signal, never a guess */
export type RelatedWhy =
  | { kind: 'franchise' }
  | { kind: 'people' }
  | { kind: 'keyword'; keyword: string }
  | { kind: 'fans' }
  | { kind: 'language'; language: string }
  | { kind: 'genre' };

export interface RelatedHit<D = unknown> {
  c: Candidate<D>;
  /** the hybrid score (franchise parts sit above every other title) */
  s: number;
  why: RelatedWhy;
}

const yearOf = (c: Candidate) => Number((c.date ?? '').slice(0, 4)) || 0;

/** the related titles for `inp.src`, best first */
export function rankRelated<D>(inp: RelatedInput<D>): Candidate<D>[] {
  return rankRelatedScored(inp).map((h) => h.c);
}

/** rankRelated with each title's score and the reason it is linked (the Map draws the reason on the line) */
export function rankRelatedScored<D>(inp: RelatedInput<D>): RelatedHit<D>[] {
  const { src } = inp;
  const limit = inp.limit ?? 24;
  const acc = new Map<string, Acc<D>>();
  const srcKey = `${src.kind}:${src.tmdbId}`;
  const at = (c: Candidate<D>): Acc<D> | null => {
    if (c.key === srcKey || c.kind !== src.kind) return null;
    let a = acc.get(c.key);
    if (!a) acc.set(c.key, (a = { c, rec: 0, sim: 0, kw: 0, kwn: 0, people: 0, lang: 0, franchise: false }));
    return a;
  };
  const decay = (i: number, n: number) => 1 / (1 + i / n);
  inp.recs.forEach((c, i) => { const a = at(c); if (a) a.rec = Math.max(a.rec, decay(i, 8)); });
  inp.similar.forEach((c, i) => { const a = at(c); if (a) a.sim = Math.max(a.sim, decay(i, 8)); });
  inp.franchise.forEach((c) => { const a = at(c); if (a) a.franchise = true; });
  inp.people.forEach((c, i) => { const a = at(c); if (a) a.people = Math.max(a.people, decay(i, 6)); });
  inp.sameLanguage.forEach((c, i) => { const a = at(c); if (a) a.lang = Math.max(a.lang, decay(i, 10)); });
  // keywords: informative ones only (carried by more than the source itself), weighted by rarity, normalised by the source's five rarest
  const N = Math.max(inp.catalogSize, 1);
  const kws = inp.keywords.filter((k) => k.total >= 2 && k.items.length).map((k) => ({ idf: Math.log(N / Math.min(k.total, N)), items: k.items, name: k.name })).filter((k) => k.idf > 0).sort((a, b) => b.idf - a.idf);
  const norm = kws.slice(0, 5).reduce((n, k) => n + k.idf, 0) || 1;
  for (const k of kws) for (const c of k.items) {
    const a = at(c);
    if (a) {
      a.kw += k.idf / norm;
      a.kwn++;
      // kws is rarest first: the first named keyword a candidate meets is the most telling one, but a subject ("time travel")
      // beats a mood tag ("awestruck"), which only names the shared keyword when nothing else does
      if (k.name && (!a.kwName || (isMoodTag(a.kwName) && !isMoodTag(k.name)))) a.kwName = k.name;
    }
  }

  const sg = new Set(src.genreIds);
  const srcAnim = sg.has(ANIMATION);
  const srcDoc = sg.has(DOCUMENTARY);
  const srcKids = sg.has(FAMILY) || sg.has(KIDS);
  const srcUnscripted = [...sg].some((g) => UNSCRIPTED.has(g));
  const lang = src.language;
  const floor = RELATED_VOTE_FLOOR[src.kind];

  const franchise: Candidate<D>[] = [];
  const strong: RelatedHit<D>[] = [];
  const weak: RelatedHit<D>[] = [];
  for (const a of acc.values()) {
    const { c } = a;
    // no date means not out (TMDB lists announced sequels like "Frozen IV" undated): nothing to watch yet
    if (c.adult || !c.hasPoster || !c.date) continue;
    if (a.franchise) {
      franchise.push(c);
      continue;
    }
    const g = new Set(c.genreIds ?? []);
    if (srcAnim !== g.has(ANIMATION)) continue;
    if (srcDoc !== g.has(DOCUMENTARY)) continue;
    if (srcUnscripted !== [...g].some((x) => UNSCRIPTED.has(x))) continue;
    // a grown-up title never suggests a kids' one, and a kids' title only suggests family / kids titles
    const kids = g.has(FAMILY) || g.has(KIDS);
    if (srcKids !== kids) continue;
    const shared = [...g].filter((x) => sg.has(x)).length;
    if (sg.size && !shared) continue;
    const sameLang = !!lang && c.language === lang;
    const votes = c.voteCount ?? 0;
    if (votes < floor * (sameLang && lang !== 'en' ? 0.4 : 1) && !a.people) continue;

    const jaccard = shared / Math.max(1, new Set([...sg, ...g]).size);
    let s = 1.6 * Math.min(a.kw, 1.5) + 1.0 * a.rec + 0.3 * a.sim + 0.8 * a.people + 1.2 * jaccard;
    if (lang && lang !== 'en') s += (sameLang ? 0.6 : c.language === 'en' ? -0.35 : -0.5) + 0.4 * a.lang;
    else if (lang && !sameLang) s -= 0.6;
    s += 0.35 * Math.min(1, Math.log10(Math.max(votes, 1)) / 4) + 0.25 * Math.max(0, ((c.voteAverage ?? 6) - 6) / 3);
    const y = yearOf(c);
    if (src.year && y) s -= 0.15 * Math.min(1, Math.abs(src.year - y) / 30);
    // strong: more than one weak hint agrees (a rare shared keyword, TMDB's top recommendations, both TMDB lists, the same people or language)
    const supported = a.kw >= 0.25 || a.rec >= 0.5 || (a.kw > 0 && (a.rec > 0 || a.sim > 0)) || (a.rec > 0 && a.sim > 0) || a.people >= 0.4 || (a.lang >= 0.5 && jaccard >= 0.5);
    // the reason shown is the largest single part of the score that is a real shared fact
    const parts: [number, RelatedWhy][] = [
      [0.8 * a.people, { kind: 'people' }],
      [a.kwName ? 1.6 * Math.min(a.kw, 1.5) : 0, { kind: 'keyword', keyword: a.kwName ?? '' }],
      [1.0 * a.rec, { kind: 'fans' }],
      [lang && lang !== 'en' && sameLang ? 0.6 + 0.4 * a.lang : 0, { kind: 'language', language: lang ?? '' }],
      [0.01, { kind: 'genre' }],
    ];
    const why = parts.reduce((b, p) => (p[0] > b[0] ? p : b))[1];
    (supported ? strong : weak).push({ c, s, why });
  }
  // the franchise: the nearest parts in release order (the title page links the whole collection)
  const sy = src.year ?? 0;
  franchise.sort((a, b) => Math.abs(yearOf(a) - sy) - Math.abs(yearOf(b) - sy) || yearOf(a) - yearOf(b));
  const byScore = (x: { s: number }, y: { s: number }) => y.s - x.s;
  strong.sort(byScore);
  weak.sort(byScore);
  const top = (strong[0] ?? weak[0])?.s ?? 1;
  const fr: RelatedHit<D>[] = franchise
    .slice(0, MAX_FRANCHISE)
    .sort((a, b) => (yearOf(a) || 9999) - (yearOf(b) || 9999))
    .map((c) => ({ c, s: top + 0.5, why: { kind: 'franchise' } }));
  // weak picks only top up a thin row (an obscure source), never push a supported one out
  const rest = [...strong, ...(strong.length < 12 ? weak.slice(0, 12 - strong.length) : [])];

  // not a wall of one other franchise: at most 3 titles sharing a leading title word
  const lead = (t: string) => t.toLowerCase().replace(/^(the|a|an) /, '').split(/[\s:–-]/)[0] ?? '';
  const per = new Map<string, number>();
  const out: RelatedHit<D>[] = [...fr];
  for (const h of rest) {
    if (out.length >= limit) break;
    const k = lead(h.c.title);
    const n = per.get(k) ?? 0;
    if (k.length > 2 && n >= 3) continue;
    per.set(k, n + 1);
    out.push(h);
  }
  return out.slice(0, limit);
}

/**
 * TMDB's mood / tone tags (single adjectives: "awestruck", "suspenseful", "lighthearted", "admiring") as opposed to subjects
 * ("time travel", "superhero team"). A reason line reads "Space" or "Superhero team", never "Awestruck".
 */
export function isMoodTag(name: string): boolean {
  const w = name.trim().toLowerCase();
  if (!w || w.includes(' ')) return false;
  if (MOOD_WORDS.has(w)) return true;
  return /(ful|ous|struck)$/.test(w);
}
const MOOD_WORDS = new Set(['admiring', 'amazed', 'appreciative', 'approving', 'assertive', 'audacious', 'bewildered', 'cautionary', 'celebratory', 'compassionate', 'defiant', 'empathetic', 'enchanted', 'excited', 'exhilarated', 'frustrated', 'humorous', 'informative', 'inspirational', 'inspiring', 'reflective', 'suspenseful', 'thoughtful', 'uplifting', 'vibrant', 'zealous', 'ambivalent', 'aggressive', 'arrogant', 'baffled', 'callous', 'comforting', 'confident', 'depressing', 'didactic', 'disheartening', 'dreary', 'enraged', 'harsh', 'horrified', 'hopeless', 'mischievous', 'pessimistic', 'powerful', 'sarcastic', 'tender', 'triumphant', 'amused', 'angry', 'anxious', 'awestruck', 'bold', 'calm', 'complex', 'cozy', 'cruel', 'dark', 'dramatic', 'earnest', 'familiar', 'hopeful', 'intense', 'joyful', 'lighthearted', 'melancholy', 'nostalgic', 'playful', 'romantic', 'sad', 'sincere', 'tense', 'whimsical', 'witty', 'zany', 'absurd', 'admiring', 'adoring', 'sentimental', 'tragic', 'sympathetic', 'provocative', 'mysterious', 'gloomy', 'bittersweet', 'quirky', 'cheerful', 'hilarious']);
