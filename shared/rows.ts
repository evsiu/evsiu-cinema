// Home-row builders. Pure; MockSource composes them over its catalog and the BFF over Jellyfin + Seerr data.
import { allowedForProfile, isOnNas } from './filters';
import { GENRES } from './genres';
import { isUnreleased } from './release-gate';
import { titleKeys } from './upnext';
import type { Episode, Profile, Row, RowItem, TitleSummary } from './types';

const item = (title: TitleSummary, extra: Partial<RowItem> = {}): RowItem => ({ title, ...extra });

export interface ContinueEntry {
  title: TitleSummary;
  episode?: Episode;
  progress: number;
  lastPlayed: string; // ISO
}

/** In-progress items (2%..95%), most recent first. */
export function continueWatchingRow(entries: ContinueEntry[], hidden: Set<string> = new Set()): Row | null {
  const items = entries
    .filter((e) => e.progress > 0.02 && e.progress < 0.95 && !hidden.has(e.title.id))
    .sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed))
    .map((e) =>
      item({ ...e.title, user: { ...e.title.user, progress: e.progress } }, {
        episode: e.episode,
        caption: e.episode ? `S${e.episode.season} · E${e.episode.number}  ${e.episode.title}` : undefined,
      }),
    );
  return items.length ? { id: 'continue', title: 'Continue Watching', layout: 'landscape', items, removable: true } : null;
}

/** how long a play stays in the Recently played row (server: RECENT_PLAYED_DAYS) */
export const RECENT_PLAYED_DAYS = 30;

/**
 * Recently played: what this profile watched lately, whatever the percentage (finished and barely-started included), newest play first,
 * ONE card per show / film (the latest thing played of it). It EXPIRES: an entry whose last play is older than `maxAgeDays` (default
 * 30), has no known date, or is at or before `clearedAt` ("Clear Recently played") is not listed. The row is a view of play history,
 * so a show that is only in Up Next (no play in the window) is not added here. Watched marks and resume points are not affected.
 */
export function recentRow(entries: ContinueEntry[], o: { now?: number; maxAgeDays?: number; clearedAt?: number } = {}): Row | null {
  const now = o.now ?? Date.now();
  const oldest = now - (o.maxAgeDays ?? RECENT_PLAYED_DAYS) * 86_400_000;
  const at = (e: ContinueEntry): number => Date.parse(e.lastPlayed) || 0;
  const seen = new Set<string>();
  const items = entries
    .filter((e) => at(e) > oldest && at(e) > (o.clearedAt ?? 0))
    .sort((a, b) => at(b) - at(a))
    // cover art (poster cards that open the title's page), one per show / film: the latest thing played of it
    .filter((e) => {
      const ks = titleKeys(e.title);
      if (ks.some((k) => seen.has(k))) return false;
      for (const k of ks) seen.add(k);
      return true;
    })
    .slice(0, 20)
    .map((e) => item({ ...e.title, user: { ...e.title.user, progress: e.progress < 1 ? e.progress : undefined, played: e.progress >= 1 ? true : e.title.user?.played } }));
  return items.length ? { id: 'recent', title: 'Recently played', layout: 'poster', items } : null;
}

export function nextUpRow(next: { title: TitleSummary; episode: Episode }[]): Row | null {
  if (!next.length) return null;
  return {
    id: 'nextup',
    title: 'Next Up',
    layout: 'episode',
    items: next.map((n) => item(n.title, { episode: n.episode, caption: `S${n.episode.season} · E${n.episode.number}  ${n.episode.title}` })),
  };
}

export function top10Row(titles: TitleSummary[], label = 'Top 10 on evsiu Today'): Row | null {
  const items = [...titles].sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 10).map((t) => item(t));
  return items.length >= 3 ? { id: 'top10', title: label, layout: 'top10', items } : null;
}

export function newOnEvsiuRow(titles: TitleSummary[]): Row | null {
  const items = titles
    .filter((t) => isOnNas(t) && t.addedOn)
    .sort((a, b) => (b.addedOn ?? '').localeCompare(a.addedOn ?? ''))
    .slice(0, 20)
    .map((t) => item(t));
  return items.length ? { id: 'new', title: 'New on evsiu', layout: 'poster', items, seeAll: '/browse?where=nas&sort=added' } : null;
}

/** Overlap score on genres, ties broken by popularity. */
export function similarTitles(seed: TitleSummary, candidates: TitleSummary[], n = 12): TitleSummary[] {
  return candidates
    .filter((c) => c.id !== seed.id)
    .map((c) => ({ c, s: c.genres.filter((g) => seed.genres.includes(g)).length + (c.kind === seed.kind ? 0.5 : 0) + (c.collection && c.collection === seed.collection ? 2 : 0) }))
    .filter((x) => x.s >= 1)
    .sort((a, b) => b.s - a.s || (b.c.popularity ?? 0) - (a.c.popularity ?? 0))
    .slice(0, n)
    .map((x) => x.c);
}

export function becauseYouWatchedRow(seed: TitleSummary | undefined, candidates: TitleSummary[]): Row | null {
  if (!seed) return null;
  const items = similarTitles(seed, candidates).map((t) => item(t));
  return items.length >= 3 ? { id: `byw-${seed.id}`, title: `Because you watched ${seed.title}`, layout: 'poster', items } : null;
}

export function genreRows(titles: TitleSummary[], genreIds: string[], minItems = 4): Row[] {
  const rows: Row[] = [];
  for (const id of genreIds) {
    const g = GENRES.find((x) => x.id === id);
    if (!g) continue;
    const items = titles.filter((t) => t.genres.includes(g.name)).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).map((t) => item(t));
    if (items.length >= minItems) rows.push({ id: `genre-${id}`, title: g.name, layout: 'poster', items, seeAll: `/genre/${id}` });
  }
  return rows;
}

export function leavingSoonRow(titles: TitleSummary[], now: Date, days = 14): Row | null {
  const limit = new Date(now.getTime() + days * 86400_000).toISOString();
  const nowIso = now.toISOString();
  const items = titles
    .filter((t) => t.leavingOn && t.leavingOn >= nowIso && t.leavingOn <= limit)
    .sort((a, b) => (a.leavingOn ?? '').localeCompare(b.leavingOn ?? ''))
    .map((t) => item(t, { caption: `Leaving ${new Date(t.leavingOn!).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` }));
  return items.length ? { id: 'leaving', title: 'Leaving Soon', layout: 'poster', items } : null;
}

export function preparingRow(titles: TitleSummary[]): Row | null {
  const items = titles.filter((t) => t.availability.state === 'preparing' || t.availability.state === 'requested').map((t) => item(t));
  return items.length ? { id: 'preparing', title: 'Requested by You', layout: 'poster', items } : null;
}

export function collectionRows(titles: TitleSummary[]): Row[] {
  const by = new Map<string, TitleSummary[]>();
  for (const t of titles) if (t.collection) by.set(t.collection, [...(by.get(t.collection) ?? []), t]);
  return [...by.entries()]
    .filter(([, ts]) => ts.length >= 2)
    .map(([name, ts]) => ({ id: `col-${name}`, title: name, layout: 'poster' as const, items: ts.sort((a, b) => a.year - b.year).map((t) => item(t)) }));
}

/** what is on the NAS right now (Jellyfin's latest additions): starts instantly, no request, no wait */
export function readyRow(titles: TitleSummary[]): Row | null {
  return titles.length ? { id: 'ready', title: 'Ready to play', layout: 'poster', items: titles.map((t) => item(t)) } : null;
}
export function myListRow(titles: TitleSummary[]): Row | null {
  return titles.length ? { id: 'mylist', title: 'My List', layout: 'poster', items: titles.map((t) => item(t)), seeAll: '/mylist' } : null;
}

/** Kids/parental filter applied to every row; empty rows dropped. */
export function filterRowsForProfile(rows: (Row | null)[], profile: Profile | null): Row[] {
  return rows
    .filter((r): r is Row => !!r)
    .map((r) => ({ ...r, items: r.items.filter((i) => allowedForProfile(i.title, profile)) }))
    .filter((r) => r.items.length > 0 || (r.genres?.length ?? 0) > 0);
}

/** Hero picks: the most popular titles that have backdrops, Ready first. */
export function pickHero(titles: TitleSummary[], n = 5, now: number = Date.now()): TitleSummary[] {
  // de-duplicate, keep only titles with a usable picture
  const pool = [...new Map(titles.map((t) => [t.id, t])).values()];
  if (pool.length <= 1) return pool.slice(0, n);
  // popularity as a percentile inside the pool (raw TMDB popularity is heavy-tailed, one blockbuster would drown the rest)
  const byPop = [...pool].sort((a, b) => (a.popularity ?? 0) - (b.popularity ?? 0));
  const pct = new Map(byPop.map((t, i) => [t.id, (i + 0.5) / pool.length]));
  const base = (t: TitleSummary): number => {
    let s = (pct.get(t.id) ?? 0) * 30;
    const rel = Date.parse(t.released ?? t.releaseDate ?? '') || 0;
    if (rel) {
      const days = (now - rel) / 86400000;
      if (days >= -14 && days <= 120) s += 25 * (1 - Math.max(0, days) / 120); // fresh: just out or about to be
      else if (days > 120 && days < 365) s += 6;
    }
    // not out yet: the hero's button would read "Not available". The hero is the one slot that must be playable, so an unreleased title
    // only leads when nothing released is left (the "Coming ..." rows still show it, with its date)
    if (isUnreleased(t, now) || (rel && rel > now)) s -= 80;
    if (isOnNas(t)) s += 20; // ready to press play beats "request it"
    if (t.score) s += Math.max(0, Math.min(10, (t.score - 5.5) * 2.5)); // quality, only above a middling 5.5
    if (t.official && Object.keys(t.official).length) s += 8; // sits on an official chart
    if (t.logo) s += 3; // lettering art loads: the hero looks finished
    if (t.overview.trim().length < 40) s -= 12; // a hero with no story reads empty
    return s;
  };
  // greedy pick with diversity: each choice lowers titles sharing its kind / lead genre / collection
  const left = pool.map((t) => ({ t, s: base(t) }));
  const out: TitleSummary[] = [];
  while (out.length < n && left.length) {
    let best = 0;
    let bestScore = -Infinity;
    left.forEach((c, i) => {
      let s = c.s;
      for (const p of out) {
        if (p.kind === c.t.kind) s -= 5;
        if (p.genres[0] && p.genres[0] === c.t.genres[0]) s -= 7;
        if (p.collection && p.collection === c.t.collection) s -= 25;
        if (p.studio && p.studio === c.t.studio) s -= 3;
      }
      if (s > bestScore) { bestScore = s; best = i; }
    });
    out.push(left.splice(best, 1)[0]!.t);
  }
  return out;
}

/** rows that are personal or ranked lists: never thinned by the balance rule */
const KEEP_WHOLE = /^(upnext|continue|recent|nextup|mylist|my-list|top10|top-10|toptv|trending|new|requested|leaving|because|hero|season-)/;

/**
 * Page balance: the same title may sit in a few rows of one page (a film is a comedy AND an animation) but never in a dozen.
 * Walking the rows in order, a title already shown `max` times is dropped from later rows; a row that is left thin (under
 * `minLeft` of what it had, or fewer than 4 titles) disappears so a page never reads as the same posters over and over.
 * `max: 1` is what a search narrowing uses: each result once, in the first row that has it.
 */
export function balanceRows(rows: Row[], max = 2, minLeft = 0.5): Row[] {
  const seen = new Map<string, number>();
  const out: Row[] = [];
  for (const r of rows) {
    if (KEEP_WHOLE.test(r.id)) {
      for (const it of r.items) for (const k of titleKeys(it.title).slice(0, 1)) seen.set(k, (seen.get(k) ?? 0) + 1);
      out.push(r);
      continue;
    }
    const kept = r.items.filter((it) => (seen.get(titleKeys(it.title)[0]!) ?? 0) < max);
    if (kept.length === r.items.length) { out.push(r); for (const it of kept) seen.set(titleKeys(it.title)[0]!, (seen.get(titleKeys(it.title)[0]!) ?? 0) + 1); continue; }
    if (r.items.length >= 4 && (kept.length < 4 || kept.length < r.items.length * minLeft)) continue;
    if (!kept.length) continue;
    for (const it of kept) seen.set(titleKeys(it.title)[0]!, (seen.get(titleKeys(it.title)[0]!) ?? 0) + 1);
    out.push({ ...r, items: kept });
  }
  return out;
}

/**
 * Smart row order for every page (the same idea as the season shelf: what is personal or in season first, then related things
 * together). Tiers: 0 personal (Up Next, Continue, Recent, My List …), 1 ranked / fresh (Top 10, Trending, New), 2 in season now
 * (ids starting "season"/"holiday"), 3 everything else. Inside the tail, rows of one family (the id up to its first "-", so
 * anime-action sits with anime-fantasy, svc-netflix-* together) stay together, families in the order they first appeared, so a
 * page reads as groups instead of a shuffle. Stable: rows inside a family and within a tier keep their order.
 */
const TIER0 = /^(upnext|continue|recent|nextup|mylist|my-list|requested|because)/;
const TIER1 = /^(top10|top-10|toptv|trending|new|leaving|hero)/;
const TIER2 = /^(season|holiday|seasonal)/;
export function organizeRows(rows: Row[]): Row[] {
  const tier = (r: Row): number => (TIER0.test(r.id) ? 0 : TIER1.test(r.id) ? 1 : TIER2.test(r.id) ? 2 : 3);
  const fam = (r: Row): string => r.id.split('-')[0]!;
  const firstSeen = new Map<string, number>();
  rows.forEach((r, i) => { const k = `${tier(r)}:${fam(r)}`; if (!firstSeen.has(k)) firstSeen.set(k, i); });
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ta = tier(a.r), tb = tier(b.r);
      if (ta !== tb) return ta - tb;
      if (ta < 3) return a.i - b.i;
      return (firstSeen.get(`3:${fam(a.r)}`)! - firstSeen.get(`3:${fam(b.r)}`)!) || a.i - b.i;
    })
    .map((x) => x.r);
}

/**
 * Franchise key: the TMDB collection name when the title has one, else the title with its sequel marker removed
 * ("Toy Story 3", "Toy Story: The Return" → "toy story"). Too-short stems never group (a one-word stem like "up" would
 * pull in unrelated titles).
 */
export function franchiseKey(t: TitleSummary): string | null {
  if (t.collection) return `${t.kind}:${t.collection.toLowerCase().replace(/\s+(collection|saga|trilogy|franchise)$/, '').trim()}`;
  const stem = t.title.toLowerCase()
    .replace(/^(the|a|an) /, '')
    .split(/\s*[:–—]\s+|\s+-\s+/)[0]!
    .replace(/\s+(part\s+)?(\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/, '')
    .replace(/[^a-z0-9 ]/g, '')
    .trim();
  return stem.length >= 5 ? `${t.kind}:${stem}` : null;
}

/** rows whose order carries meaning (rank, recency, my progress): never regrouped */
const KEEP_ORDER = /^(upnext|continue|recent|nextup|mylist|my-list|top10|top-10|toptv|trending|requested|leaving|because|hero)/;

/**
 * Sequels and related titles sit together: members of one franchise are pulled next to each other, in release order, at the
 * spot of the franchise's best-placed member (so a row still opens with its strongest title). Rows with a ranked / personal
 * order are left alone.
 */
export function groupFranchises(rows: Row[]): Row[] {
  return rows.map((r) => {
    if (KEEP_ORDER.test(r.id) || r.items.some((i) => i.rank != null || i.episode)) return r;
    const keys = r.items.map((i) => franchiseKey(i.title));
    const count = new Map<string, number>();
    for (const k of keys) if (k) count.set(k, (count.get(k) ?? 0) + 1);
    if (![...count.values()].some((n) => n > 1)) return r;
    const out: RowItem[] = [];
    const done = new Set<string>();
    r.items.forEach((it, i) => {
      const k = keys[i];
      if (!k || (count.get(k) ?? 0) < 2) { out.push(it); return; }
      if (done.has(k)) return;
      done.add(k);
      out.push(...r.items.filter((_, j) => keys[j] === k).sort((a, b) => (a.title.year || 0) - (b.title.year || 0) || a.title.title.localeCompare(b.title.title)));
    });
    return { ...r, items: out };
  });
}

/**
 * zk-manage: the key a title is dismissed under (Up Next / Recently played). TMDB identity when known, else the id.
 * The same key the server derives from a ledger row: `tmdb:movie:<id>` / `tmdb:show:<id>`.
 */
export const dismissKey = (t: Pick<TitleSummary, 'id' | 'kind' | 'tmdbId'>): string => (t.tmdbId ? `tmdb:${t.kind}:${t.tmdbId}` : `id:${t.id}`);

/**
 * Drop what the profile removed from a list. An item stays hidden while its newest activity (ledger) is at or before the removal time;
 * playing it again later brings it back. An item with no activity at all (a My List suggestion, a "just arrived" request) stays hidden
 * until restored. Returns null when nothing is left. Pure; never deletes anything.
 */
/** two dismissal maps as one (the later removal time per title wins) */
export function mergeDismissed(a: Map<string, number>, b: Map<string, number>): Map<string, number> {
  const m = new Map(a);
  for (const [k, v] of b) m.set(k, Math.max(v, m.get(k) ?? 0));
  return m;
}

export function dropDismissed(row: Row | null, dismissed: Map<string, number>, activity: Map<string, number>): Row | null {
  if (!row || !dismissed.size) return row;
  const items = row.items.filter((it) => {
    const at = dismissed.get(dismissKey(it.title));
    return at === undefined || (activity.get(dismissKey(it.title)) ?? 0) > at;
  });
  return items.length ? { ...row, items } : null;
}
