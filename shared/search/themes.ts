// The theme / holiday / mood / occasion taxonomy (themes.json) and what it does for search.
// Data-driven: add an entry to themes.json (id, label, group, aliases, strong + weak words, genres, TMDB keyword names / ids, season window)
// and it is searchable, shows as a chip on Search, has a landing page, and (with a season window) is highlighted on Home in season.
import raw from './themes.json';
import { fold, queryTerms, stem, STOP_WORDS, words } from './text';
import { allowedTypos, editDistance } from './fuzzy';
import { dayNum, eventSpans, type EventId } from '../catalog/season-calendar';

export type ThemeWindow = { from: string; to: string } | { event: EventId; before: number; after: number };

export type ThemeGroup = 'holidays' | 'moods' | 'occasions' | 'plots' | 'real' | 'styles';

export interface ThemeDef {
  id: string;
  label: string;
  group: ThemeGroup;
  /** other names people type for it ("xmas") */
  aliases: string[];
  /** words that make a title belong on their own, in any field (title, overview, tags, keywords) */
  strong: string[];
  /** words that count only in the title, tags, keywords or genres (never in a long overview alone): "snow", "elf" */
  weak?: string[];
  /** library genre names that count toward this theme (they rank a title higher; alone they qualify it only when genreOnly) */
  genres?: string[];
  /** the genre alone is enough: "horror", "western", "documentary" (not for "heist", where Crime is far wider than the theme) */
  genreOnly?: boolean;
  /** collections (shared/catalog/collections.ts) that ARE this theme: one recipe for the tile and the theme page. Read out of season too; they lead */
  collections?: string[];
  /** TMDB genre ids that ARE this theme: that kind's list is the genre, not the keywords */
  tmdbGenres?: { movie?: number; tv?: number };
  /** TMDB keyword NAMES; ids are resolved through Seerr's /search/keyword and cached on disk */
  keywords?: string[];
  /** TMDB keyword ids already verified (christmas = 207317, from the Seerr API docs) */
  keywordIds?: number[];
  /** annual window as MM-DD (from > to wraps the new year): the theme is highlighted on Home inside it */
  /** the yearly window: fixed MM-DD dates, or around a moving event computed exactly for the year (Easter, Diwali, Hanukkah, Thanksgiving…) */
  season?: ThemeWindow;
  /** a title belongs when its ORIGINAL language is not English (TMDB's original_language): never a word like "French" in a title */
  nonEnglish?: boolean;
  /** original languages whose most popular titles the theme reads from TMDB (discover by original language) */
  languages?: string[];
  /** false: the label and aliases only name the theme; they are not words a title is matched by ("international" ≠ "The International") */
  aliasWords?: boolean;
  /** false: hidden on Kids profiles */
  kids?: boolean;
  blurb?: string;
  related?: string[];
}

export const THEMES: ThemeDef[] = (raw as { themes: ThemeDef[] }).themes;
const BY_ID = new Map(THEMES.map((t) => [t.id, t]));
export const themeById = (id: string): ThemeDef | undefined => BY_ID.get(id);

export const GROUP_TITLES: Record<ThemeGroup, string> = {
  holidays: 'Holidays & occasions of the year', moods: 'Moods', occasions: 'Occasions', plots: 'Themes & plots', real: 'Real life & topics', styles: 'Styles & seasons',
};
export const GROUP_ORDER: ThemeGroup[] = ['holidays', 'moods', 'occasions', 'plots', 'real', 'styles'];

/** folded alias → theme ids (label, id, aliases) */
const ALIAS = new Map<string, string[]>();
const add = (k: string, id: string) => {
  if (!k) return;
  const l = ALIAS.get(k) ?? [];
  if (!l.includes(id)) l.push(id);
  ALIAS.set(k, l);
};
for (const t of THEMES) {
  for (const n of [t.label, t.id.replace(/-/g, ' '), ...t.aliases]) {
    add(fold(n), t.id);
    add(words(n).join(' '), t.id);
  }
}

export interface ThemeHit {
  theme: ThemeDef;
  /** how sure: 1 = the whole query is the theme's name / alias, lower = prefix / typo / part of the query */
  score: number;
  /** the words of the query it accounts for */
  covers: string[];
}

/** themes a query asks for. "christmas" → christmas; "xmas movies" → christmas; "chrismas" (typo) → christmas; "christmas heist" → christmas + heist */
export function matchThemes(q: string, limit = 4): ThemeHit[] {
  const folded = fold(q);
  const ws = words(q);
  if (!folded) return [];
  const hits = new Map<string, ThemeHit>();
  const put = (id: string, score: number, covers: string[]) => {
    const theme = BY_ID.get(id);
    if (!theme) return;
    const prev = hits.get(id);
    if (!prev || prev.score < score) hits.set(id, { theme, score, covers });
  };
  const content = queryTerms(q);
  const wholeStems = content.join(' ');
  // 1) the whole query (with or without stop words) is an alias
  for (const key of [folded, ws.join(' '), wholeStems]) for (const id of ALIAS.get(key) ?? []) put(id, 1, ws);
  // 2) a run of 1..3 query words is an alias ("christmas heist" → christmas, heist)
  if (ws.length > 1) {
    for (let n = Math.min(3, ws.length); n >= 1; n--) {
      for (let i = 0; i + n <= ws.length; i++) {
        const run = ws.slice(i, i + n);
        if (run.every((w) => w.length <= 2)) continue;
        for (const key of [run.join(' '), fold(run.join(' '))]) for (const id of ALIAS.get(key) ?? []) put(id, 0.8 * (n / ws.length) + 0.1, run);
      }
    }
  }
  // 3) the query is the start of a name ("hallo" → halloween) or one typo away from it ("chrismas", "halowen")
  if (folded.length >= 3 && ws.length <= 3) {
    for (const [key, ids] of ALIAS) {
      if (key.startsWith(folded) && key !== folded) {
        // one plain word is not the start of a name that is only a name: "best", "academy" and "oscar" are searches of their own
        for (const id of ids) if (ws.length > 1 || BY_ID.get(id)!.aliasWords !== false) put(id, 0.6, ws);
      } else if (folded.length >= 5 && Math.abs(key.length - folded.length) <= 2 && editDistance(folded, key, allowedTypos(folded.length)) <= Math.min(2, allowedTypos(folded.length))) for (const id of ids) put(id, 0.55, ws);
      else if (ws.length === 1 && stem(key) === ws[0]) for (const id of ids) put(id, 0.9, ws);
    }
  }
  return [...hits.values()].sort((a, b) => b.score - a.score || a.theme.label.localeCompare(b.theme.label)).slice(0, limit);
}

/** the query words a theme did not account for ("christmas heist" with theme christmas → ["heist"]) */
export function leftover(q: string, covered: string[]): string[] {
  const cov = new Set(covered);
  return queryTerms(q).filter((w) => !cov.has(w));
}

// ---------- seasons ----------
/** the America/Phoenix calendar day (Arizona keeps UTC−7 all year), not the server's own zone */
const phoenixDay = (d: Date): { y: number; m: number; d: number } => {
  const t = new Date(d.getTime() - 7 * 3600_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
export function inWindow(w: ThemeWindow, at: Date): boolean {
  const l = phoenixDay(at);
  if ('event' in w) {
    const today = dayNum(l.y, l.m, l.d);
    for (const y of [l.y - 1, l.y, l.y + 1]) for (const [a, b] of eventSpans(w.event, y)) if (today >= a - w.before && today <= b + w.after) return true;
    return false;
  }
  const k = `${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;
  return w.from <= w.to ? k >= w.from && k <= w.to : k >= w.from || k <= w.to;
}
/** how long a window is (shorter = more specific, listed first) */
function windowLength(w: ThemeWindow): number {
  if ('event' in w) return w.before + w.after + 8; // the event's own days, at most a week and a bit
  const day = (s: string) => Number(s.slice(0, 2)) * 31 + Number(s.slice(3));
  const a = day(w.from);
  const b = day(w.to);
  return b >= a ? b - a + 1 : 372 - a + b + 1;
}
/** themes in season on `d`, shortest (most specific) window first */
export function themesInSeason(d: Date, opts: { kids?: boolean } = {}): ThemeDef[] {
  return THEMES.filter((t) => t.season && inWindow(t.season, d) && !(opts.kids && t.kids === false) && (t.group === 'holidays' || t.group === 'styles'))
    .sort((a, b) => windowLength(a.season!) - windowLength(b.season!) || a.label.localeCompare(b.label));
}

/** words to match a title against, per theme: strong (any field), weak (title / tags / keywords / genres) */
export function themeTerms(t: ThemeDef): { strong: string[][]; weak: string[][] } {
  const seq = (xs: string[]) => [...new Set(xs.map((x) => words(x).join(' ')).filter(Boolean))].map((x) => x.split(' '));
  const aliasTerms = t.aliasWords === false ? [] : t.aliases.map((a) => fold(a).split(' ').filter((w) => !STOP_WORDS.has(w)).join(' ')).filter((a) => a.length > 3 && a.split(' ').length <= 2);
  return { strong: seq([...t.strong, ...(t.aliasWords === false ? [] : [t.label]), ...aliasTerms]), weak: seq(t.weak ?? []) };
}
