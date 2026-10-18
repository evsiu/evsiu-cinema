// Up Next (Apple TV app style): one queue mixing what you're watching, the next episodes, requests that just became
// ready, and My List titles that are ready. Deduped by title, in-progress first.
import type { Episode, Row, RowItem, TitleSummary } from './types';

export interface UpNextInput {
  inProgress: { title: TitleSummary; episode?: Episode; progress: number; lastPlayed: string }[];
  nextEpisodes: { title: TitleSummary; episode: Episode }[];
  readyRequests: TitleSummary[];
  myList: TitleSummary[];
  limit?: number;
}

export function upNextRow(i: UpNextInput): Row | null {
  const out: RowItem[] = [];
  const seen = new Set<string>();
  const push = (it: RowItem) => {
    if (seen.has(it.title.id) || out.length >= (i.limit ?? 20)) return;
    seen.add(it.title.id);
    out.push(it);
  };
  for (const e of [...i.inProgress].filter((x) => x.progress > 0.02 && x.progress < 0.95).sort((a, b) => b.lastPlayed.localeCompare(a.lastPlayed)))
    // audit fix: in-progress items can be removed ("Remove from Up Next" had no way in on a live install)
    push({ title: { ...e.title, user: { ...e.title.user, progress: e.progress } }, episode: e.episode, caption: e.episode ? `Resume S${e.episode.season} · E${e.episode.number}` : 'Resume', removable: true });
  for (const n of i.nextEpisodes) push({ title: n.title, episode: n.episode, caption: `Next · S${n.episode.season} · E${n.episode.number}` });
  for (const t of i.readyRequests.filter((t) => t.availability.state === 'ready')) push({ title: t, caption: 'Just arrived' });
  for (const t of i.myList.filter((t) => t.availability.state === 'ready' || t.availability.state === 'partial')) push({ title: t, caption: 'From My List' });
  return out.length ? { id: 'upnext', title: 'Up Next', layout: 'landscape', items: out } : null;
}
