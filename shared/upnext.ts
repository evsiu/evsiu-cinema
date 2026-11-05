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
  for (const e of [...i.inProgress].filter((x) => playCta({ progress: x.progress }).kind === 'resume' /* the ledger already applied its own length rule: a short item it holds is listed */).sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed)))
    // audit fix: in-progress items can be removed ("Remove from Up Next" had no way in on a live install)
    push({ title: { ...e.title, user: { ...e.title.user, progress: e.progress } }, episode: e.episode, caption: e.episode ? `Resume S${e.episode.season} · E${e.episode.number}` : 'Resume', removable: true });
  // a new episode (aired in the last three weeks) after the one you finished: tagged "New" and listed first among the next ones
  const fresh = (n: (typeof i.nextEpisodes)[number]) => n.fresh || (!!n.episode.airDate && Date.now() - Date.parse(n.episode.airDate) < 21 * 86_400_000 && Date.parse(n.episode.airDate) <= Date.now());
  // then the show you watched most recently first (Jellyfin's own Next Up is already in that order and carries no date: it keeps its place at the front)
  const nexts = i.nextEpisodes.map((n, k) => ({ n, k })).sort((a, b) => Number(fresh(b.n)) - Number(fresh(a.n)) || (b.n.lastPlayed ?? '9999').localeCompare(a.n.lastPlayed ?? '9999') || a.k - b.k).map((x) => x.n);
  for (const n of nexts) push({ title: n.title, episode: n.episode, caption: `${fresh(n) ? 'New' : 'Next'} · S${n.episode.season} · E${n.episode.number}` });
  for (const m of i.nextMovies ?? []) push({ title: m.title, caption: `Next in ${m.collection}` });
  for (const t of i.readyRequests.filter((t) => t.availability.state === 'ready')) push({ title: t, caption: 'Just arrived' });
  for (const t of i.myList.filter((t) => t.availability.state === 'ready' || t.availability.state === 'partial')) push({ title: t, caption: 'From My List' });
  return out.length ? { id: 'upnext', title: 'Up Next', layout: 'landscape', items: out } : null;
}
