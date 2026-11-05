// resolve-ahead (client side): which things on screen are about to be played, and so are worth resolving (search + verify a release, grab
// nothing) before Play is pressed. Pure: the pages ask, the source (LiveSource.resolveAhead -> POST /api/resolve) does the work. The server
// skips what is on the NAS, unreleased or not allowed for the profile; this only keeps the client from asking twice or for hopeless things.
import type { Row, TitleDetail, TitleSummary } from './types';
import { isUnreleased } from './release-gate';

export type ResolveWhy = 'title-open' | 'play-focus' | 'next-episode' | 'continue-watching' | 'my-list';

export interface ResolveTarget { titleId: string; reason: ResolveWhy; episodeId?: string }

/** a library-only item (jf-...) has no TMDB id to search for; the server refuses anything else it cannot resolve */
const resolvable = (id: string | undefined): id is string => !!id && !id.startsWith('jf-');

/** only something that is neither on the NAS, nor being fetched, nor unreleased is worth a search */
const wanted = (t: { availability: TitleSummary['availability']; unreleased?: TitleSummary['unreleased'] }): boolean => t.availability.state === 'ondemand' && !isUnreleased(t);

/** the film, or the next episode of a show, that Play on this open title page would fetch */
export function titleTarget(t: TitleDetail, reason: ResolveWhy = 'title-open'): ResolveTarget | null {
  if (!resolvable(t.id)) return null;
  if (t.kind === 'movie') return wanted(t) ? { titleId: t.id, reason } : null;
  const ep = t.seasons?.flatMap((s) => s.episodes).find((e) => e.id === t.nextEpisodeId);
  if (!ep || !resolvable(ep.id) || !wanted(ep)) return null;
  return { titleId: t.id, reason, episodeId: ep.id };
}

/** Home: the first few cards of Up Next / Continue Watching / My List that are not on the NAS */
export function rowTargets(rows: Row[], max = 3): ResolveTarget[] {
  const out: ResolveTarget[] = [];
  for (const r of rows) {
    const reason: ResolveWhy | null = r.id === 'upnext' ? 'next-episode' : r.id === 'continue' ? 'continue-watching' : r.id === 'mylist' ? 'my-list' : null;
    if (!reason) continue;
    let n = 0;
    for (const it of r.items) {
      if (n >= 2 || out.length >= max) break;
      if (!resolvable(it.title.id)) continue;
      if (it.title.kind === 'show') {
        if (!it.episode || !resolvable(it.episode.id) || !wanted(it.episode)) continue;
        out.push({ titleId: it.title.id, reason, episodeId: it.episode.id });
      } else {
        if (!wanted(it.title)) continue;
        out.push({ titleId: it.title.id, reason });
      }
      n++;
    }
  }
  return out;
}

/** a bounded memory of what was asked recently: the same thing is not asked again for `ttlMs` */
export class ResolveMemo {
  private m = new Map<string, number>();
  constructor(private ttlMs = 10 * 60_000, private now: () => number = Date.now, private cap = 200) {}
  clear(): void {
    this.m.clear();
  }
  /** true the first time inside the window */
  fresh(t: ResolveTarget): boolean {
    const k = `${t.titleId}|${t.episodeId ?? ''}`;
    const at = this.m.get(k);
    const n = this.now();
    if (at !== undefined && n - at < this.ttlMs) return false;
    this.m.delete(k);
    this.m.set(k, n);
    if (this.m.size > this.cap) this.m.delete(this.m.keys().next().value as string);
    return true;
  }
}
