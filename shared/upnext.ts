// Up Next (Apple TV app style): one queue mixing what you're watching, the next episodes, requests that just became
// ready, and My List titles that are ready. Deduped by title, in-progress first.
import type { Episode, Row, RowItem, TitleSummary } from './types';
import { playCta } from './resume';

export interface UpNextInput {
  inProgress: { title: TitleSummary; episode?: Episode; progress: number; lastPlayed: string }[];
  nextEpisodes: { title: TitleSummary; episode: Episode; fresh?: boolean; /** when the episode before it was watched (ISO): newest first among the ones that are not new */ lastPlayed?: string }[];
  /** the next film of a series of films whose earlier part was finished (a sequel, the next in a collection) */
  nextMovies?: { title: TitleSummary; collection: string }[];
  readyRequests: TitleSummary[];
  myList: TitleSummary[];
  limit?: number;
}

/** identity keys of a title: its id, TMDB id and plain name (different sources name the same show differently) */
export const titleKeys = (t: TitleSummary): string[] => {
  const name = t.title.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return [`id:${t.id}`, ...(t.tmdbId ? [`tmdb:${t.kind}:${t.tmdbId}`] : []), ...(name ? [`name:${t.kind}:${name}`] : [])];
};

/**
 * Jellyfin's own Next Up (it can name another episode, e.g. after the highest one played or downloaded) only fills in shows the ledger has never
 * seen: for a show the ledger knows (`known` = identity keys from ProgressService.knownShows) the ledger's most-recent-play decision is the only one.
 */
export function withoutKnownShows<T extends { title: TitleSummary }>(items: T[], known: Set<string>): T[] {
  return items.filter((n) => !titleKeys(n.title).some((k) => known.has(k)));
}

export function upNextRow(i: UpNextInput): Row | null {
  const out: RowItem[] = [];
  const seen = new Set<string>();
  // one entry per show or film, whichever source it came from: Jellyfin's Next Up and the watch history name the same
  // show with different ids (and Jellyfin's stub carries no TMDB id), so the TMDB id and the plain name count too
  const at = new Map<string, RowItem>();
  const push = (it: RowItem) => {
    const keys = titleKeys(it.title);
    const dup = keys.map((k) => at.get(k)).find(Boolean);
    if (dup) {
      // the same show from a second source: keep the first entry, but a poster it lacks (Jellyfin's Next Up stub has none) comes from the other
      if (dup.title.poster?.kind === 'proc' && it.title.poster?.kind === 'url') dup.title = { ...dup.title, poster: it.title.poster, backdrop: dup.title.backdrop?.kind === 'proc' && it.title.backdrop ? it.title.backdrop : dup.title.backdrop, tmdbId: dup.title.tmdbId ?? it.title.tmdbId };
      return;
    }
    if (keys.some((k) => seen.has(k)) || out.length >= (i.limit ?? 40)) return;
    for (const k of keys) { seen.add(k); at.set(k, it); }
    out.push(it);
  };
  // ONE order for the shows you are watching: the show played most recently is leftmost, down to the least recent. What a show offers is
  // decided before it gets here (progress.showPlaces: the most recently played episode, resumed if unfinished, else the one after it);
  // when two sources name the same show (Jellyfin's resume / Next Up and the ledger), the one with the newer play wins the dedupe.
  // A "New" episode keeps its tag but not a place at the front. Entries with no date (Jellyfin's Next Up for a show the ledger does not know)
  // come after the dated ones, in the order they were given.
  const fresh = (n: (typeof i.nextEpisodes)[number]) => n.fresh || (!!n.episode.airDate && Date.now() - Date.parse(n.episode.airDate) < 21 * 86_400_000 && Date.parse(n.episode.airDate) <= Date.now());
  const watching: { k: number; at: string; make: () => RowItem }[] = [];
  for (const e of i.inProgress)
    // the ledger already applied its own length rule: a short item it holds is listed
    if (playCta({ progress: e.progress }).kind === 'resume')
      // audit fix: in-progress items can be removed ("Remove from Up Next" had no way in on a live install)
      watching.push({ k: watching.length, at: e.lastPlayed, make: () => ({ title: { ...e.title, user: { ...e.title.user, progress: e.progress } }, episode: e.episode, caption: e.episode ? `Resume S${e.episode.season} · E${e.episode.number}` : 'Resume', removable: true }) });
  for (const n of i.nextEpisodes) watching.push({ k: watching.length, at: n.lastPlayed ?? '', make: () => ({ title: n.title, episode: n.episode, caption: `${fresh(n) ? 'New' : 'Next'} · S${n.episode.season} · E${n.episode.number}` }) });
  watching.sort((a, b) => (a.at && b.at ? Date.parse(b.at) - Date.parse(a.at) || 0 : a.at ? -1 : b.at ? 1 : 0) || a.k - b.k);
  for (const w of watching) push(w.make());
  for (const m of i.nextMovies ?? []) push({ title: m.title, caption: `Next in ${m.collection}` });
  for (const t of i.readyRequests.filter((t) => t.availability.state === 'ready')) push({ title: t, caption: 'Just arrived' });
  for (const t of i.myList.filter((t) => t.availability.state === 'ready' || t.availability.state === 'partial')) push({ title: t, caption: 'From My List' });
  return out.length ? { id: 'upnext', title: 'Up Next', layout: 'landscape', items: out } : null;
}
