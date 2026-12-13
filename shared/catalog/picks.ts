// Home's "Picked for you": the titles that what a profile watches and keeps points at.
//
// The math was chosen by an offline test (11 Dec 2026): 3,536 films, 549 real viewers, each viewer's newest favourites hidden.
// Share of viewers with a hidden favourite in the top 10: plot-text embeddings 8-11 %, most popular 39 %, TMDB "fans also loved"
// alone 50 %, and the hybrid that rankRelated already is 55 %. So a pick's score is the item-to-item sum that won: every title
// you watched or kept votes for its related titles, weighted by how strong your signal is, and a title several of yours point
// at rises. Pure and deterministic (tests/unit/picks.test.ts).
import type { Candidate } from './merge';
import type { RelatedHit } from './related';
import { parseKey, watchedEnough, type LedgerRow } from '../ledger';

/** how a title of yours counts, strongest first */
export type SeedSignal = 'favourite' | 'finished' | 'watching' | 'list' | 'started';

export interface TasteSeed {
  /** `movie:<tmdb>` / `tv:<tmdb>` */
  key: string;
  kind: 'movie' | 'tv';
  tmdbId: number;
  title: string;
  signal: SeedSignal;
  /** ms epoch of the last play or the add (undefined: no date known, no decay) */
  at?: number;
}

/**
 * Favourite and finished say "I liked this"; watching (a show you keep coming back to) nearly as much; My List is a wish, not a
 * verdict; a film started and left is the weakest hint (it may have been abandoned).
 */
export const SIGNAL_WEIGHT: Record<SeedSignal, number> = { favourite: 1, finished: 1, watching: 0.85, list: 0.6, started: 0.35 };
/** a play a year ago counts half as much as one today, never less than a quarter */
export const HALF_LIFE_DAYS = 365;
export const MAX_SEEDS = 40;
/** at most this many picks may owe most of their score to one seed (one binge can't fill the row) */
export const MAX_PICKS_PER_SEED = 5;

export function seedWeight(seed: TasteSeed, now: number): number {
  const base = SIGNAL_WEIGHT[seed.signal];
  if (!seed.at || seed.at > now) return base;
  const days = (now - seed.at) / 86_400_000;
  return base * Math.max(0.25, Math.pow(0.5, days / HALF_LIFE_DAYS));
}

/** the strongest seeds, deduped by key (the strongest signal wins), ordered by weight then key so the result is stable */
export function pickSeeds(seeds: TasteSeed[], now: number, max = MAX_SEEDS): TasteSeed[] {
  const best = new Map<string, TasteSeed>();
  for (const s of seeds) {
    const cur = best.get(s.key);
    if (!cur || seedWeight(s, now) > seedWeight(cur, now)) best.set(s.key, s);
  }
  return [...best.values()].sort((a, b) => seedWeight(b, now) - seedWeight(a, now) || a.key.localeCompare(b.key)).slice(0, max);
}

export const candKey = (c: Candidate) => `${c.kind === 'movie' ? 'movie' : 'tv'}:${c.tmdbId}`;

export interface PicksInput<D = unknown> {
  seeds: TasteSeed[];
  /** each seed's related titles (rankRelatedScored), by seed key */
  related: Map<string, RelatedHit<D>[]>;
  /** never picked: anything the profile has played or kept (`movie:<tmdb>` / `tv:<tmdb>`) */
  exclude: Set<string>;
  now: number;
  max: number;
}

/** the picks, best first: each with its score against the best pick (0..1) */
export function rankPicks<D>(inp: PicksInput<D>): { c: Candidate<D>; score: number }[] {
  const seeds = pickSeeds(inp.seeds, inp.now);
  const seedKeys = new Set(seeds.map((s) => s.key));
  const acc = new Map<string, { c: Candidate<D>; score: number; from: { seed: number; v: number }[] }>();
  seeds.forEach((s, si) => {
    const w = seedWeight(s, inp.now);
    const hits = inp.related.get(s.key) ?? [];
    const top = Math.max(...hits.map((h) => h.s), 1e-9);
    for (const h of hits) {
      if (!h.c.tmdbId) continue;
      const k = candKey(h.c);
      if (seedKeys.has(k) || inp.exclude.has(k)) continue;
      let a = acc.get(k);
      if (!a) acc.set(k, (a = { c: h.c, score: 0, from: [] }));
      const v = w * (Math.max(0, h.s) / top);
      a.score += v;
      a.from.push({ seed: si, v });
    }
  });
  const ranked = [...acc.values()].sort((x, y) => y.score - x.score || candKey(x.c).localeCompare(candKey(y.c)));
  const perSeed = new Map<number, number>();
  const out: { c: Candidate<D>; score: number }[] = [];
  for (const a of ranked) {
    if (out.length >= inp.max) break;
    a.from.sort((x, y) => y.v - x.v || x.seed - y.seed);
    const lead = a.from[0]!.seed;
    const n = perSeed.get(lead) ?? 0;
    if (n >= MAX_PICKS_PER_SEED) continue;
    perSeed.set(lead, n + 1);
    out.push({ c: a.c, score: a.score });
  }
  const best = out[0]?.score || 1;
  return out.map((p) => ({ c: p.c, score: p.score / best }));
}

/** a My List title, as seeds see it */
export interface KeptTitle { kind: 'movie' | 'show'; tmdbId?: number; title: string }

/**
 * The profile's seeds from its ledger (two years of plays) and My List, and the titles never to pick (all of them).
 * - a film or episode opened for a moment (a look, a test play: not watchedEnough) is never picked back, but says nothing about taste
 *   (live, 12 Dec 2026: 6 s plays of Wonka, Coco, Wicked and a 5 s look at The Simpsons were seeds)
 * - a film: finished or started; a show: three finished episodes = finished, any finished or two watched = watching, one episode
 *   part-way = started (a sample is a hint, not a habit)
 * - My List: kept AND watched = a favourite; kept but not watched yet = a wish
 */
export function ledgerSeeds(rows: Iterable<Pick<LedgerRow, 'key' | 'kind' | 'tmdb' | 'title' | 'played' | 'positionSec' | 'durationSec' | 'playedAt' | 'updatedAt'>>, kept: KeptTitle[]): { seeds: TasteSeed[]; exclude: Set<string> } {
  const seeds: TasteSeed[] = [];
  const exclude = new Set<string>();
  const shows = new Map<number, { played: number; seen: number; at: number; title?: string }>();
  for (const r of rows) {
    if (!(r.played || r.positionSec > 0)) continue;
    const k = parseKey(r.key);
    const id = r.kind === 'movie' ? (r.tmdb ?? (k?.db === 'tmdb' ? k.id : undefined)) : k?.db === 'tmdb' ? k.id : undefined;
    if (!id) continue;
    const key = `${r.kind === 'movie' ? 'movie' : 'tv'}:${id}`;
    exclude.add(key);
    if (!watchedEnough(r)) continue;
    const at = r.playedAt ?? r.updatedAt;
    if (r.kind === 'movie') {
      seeds.push({ key, kind: 'movie', tmdbId: id, title: r.title ?? '', signal: r.played ? 'finished' : 'started', at });
      continue;
    }
    const sh = shows.get(id) ?? { played: 0, seen: 0, at: 0, title: r.title };
    if (r.played) sh.played++;
    sh.seen++;
    sh.at = Math.max(sh.at, at);
    shows.set(id, sh);
  }
  for (const [id, sh] of shows) {
    const signal: SeedSignal = sh.played >= 3 ? 'finished' : sh.played >= 1 || sh.seen >= 2 ? 'watching' : 'started';
    seeds.push({ key: `tv:${id}`, kind: 'tv', tmdbId: id, title: sh.title ?? '', signal, at: sh.at });
  }
  for (const t of kept) {
    if (!t.tmdbId) continue;
    const key = `${t.kind === 'show' ? 'tv' : 'movie'}:${t.tmdbId}`;
    const watched = seeds.some((x) => x.key === key);
    seeds.push({ key, kind: t.kind === 'show' ? 'tv' : 'movie', tmdbId: t.tmdbId, title: t.title, signal: watched ? 'favourite' : 'list' });
    exclude.add(key);
  }
  return { seeds, exclude };
}
