// "Get another copy" (title page "..." menu): the copy here has no sound and no subtitles in the viewer's language (26 Dec 2026, Naruto
// Shippuden S01E01 on a friend's server: French and Japanese sound, French subtitles). Looks for a copy that was not made for another
// country's viewers, checks on Usenet that it is really there, and only then takes the old file out and grabs the new one, so a title is
// never lost to a search that finds nothing. For a show, every episode here with the same problem is done, the asked one first.
import { arrCall } from '../arr/arrhttp';
import type { HealArr, LibFile } from './healer';
import type { PrefilterRequest } from './release-prefilter';
import { isJapaneseAnime } from './release-rank';

export interface CopySwapState {
  status: 'none' | 'working' | 'ready' | 'failed';
  /** files replaced so far, and how many had the problem */
  done?: number;
  total?: number;
}

export interface CopySwapDeps {
  /** Jellyfin paths of the copies that lack these languages: the asked item first, then the rest of its show; [] = nothing to do */
  lacking: (itemId: string, yours: string[]) => Promise<string[]>;
  fileFor: (jfPath: string) => Promise<LibFile | undefined>;
  /** the release name the file came from */
  releaseOf: (f: LibFile) => Promise<string | undefined>;
  /** the checked search; `drop` runs right before the grab of a copy that is known to be there (false = don't grab) */
  grab: (f: LibFile, from: string, yours: string[], drop: () => Promise<boolean>) => Promise<boolean>;
  /** takes the file out of the library */
  drop: (f: LibFile) => Promise<void>;
  /** the file is out but the new copy's grab was refused: the normal search, which takes any copy */
  refill: (f: LibFile, yours: string[]) => Promise<unknown>;
  audit?: (target: string, ok: boolean, detail: Record<string, unknown>) => void;
  now?: () => number;
}

/** one press never replaces more than this many episodes */
const MAX_FILES = 12;
/** a search that found nothing is not run again before this */
const AGAIN_MS = 10 * 60_000;

export class CopySwap {
  private runs = new Map<string, { at: number; st: CopySwapState; paths: Set<string> }>();
  private now: () => number;
  constructor(private d: CopySwapDeps) {
    this.now = d.now ?? Date.now;
  }

  status(itemId: string): CopySwapState {
    return this.runs.get(itemId)?.st ?? { status: 'none' };
  }

  async start(itemId: string, yours: string[]): Promise<CopySwapState> {
    const cur = this.runs.get(itemId);
    if (cur && (cur.st.status === 'working' || this.now() - cur.at < AGAIN_MS)) return cur.st;
    const run = { at: this.now(), st: { status: 'working' } as CopySwapState, paths: new Set<string>() };
    this.runs.set(itemId, run);
    if (this.runs.size > 200) this.runs.delete(this.runs.keys().next().value as string);
    void this.work(itemId, yours, run).catch(() => (run.st = { ...run.st, status: run.st.done ? 'ready' : 'failed' }));
    return run.st;
  }

  private async work(itemId: string, yours: string[], run: { at: number; st: CopySwapState; paths: Set<string> }): Promise<void> {
    // another press (a second device, the next episode's menu) may be at some of the same files already
    const busy = new Set([...this.runs.values()].filter((r) => r !== run && r.st.status === 'working').flatMap((r) => [...r.paths]));
    const paths = (await this.d.lacking(itemId, yours)).filter((p) => !busy.has(p)).slice(0, MAX_FILES);
    for (const p of paths) run.paths.add(p);
    let done = 0;
    run.st = { status: 'working', done, total: paths.length };
    for (const p of paths) {
      if (await this.one(p, yours).catch(() => false)) done++;
      run.st = { status: 'working', done, total: paths.length };
    }
    run.at = this.now();
    run.st = { status: done ? 'ready' : 'failed', done, total: paths.length };
  }

  private async one(path: string, yours: string[]): Promise<boolean> {
    const f = await this.d.fileFor(path);
    // (a file that holds several episodes stays: the new copy would bring back only one of them)
    if (!f || (f.kind === 'sonarr' && f.episodeIds.length !== 1)) return false;
    const from = (await this.d.releaseOf(f).catch(() => undefined)) ?? f.path.split('/').pop()!.replace(/\.[a-z0-9]{2,4}$/i, '');
    let dropped = false;
    const got = await this.d.grab(f, from, yours, async () => {
      if (!dropped) {
        await this.d.drop(f);
        dropped = true;
      }
      return true;
    }).catch(() => false);
    if (dropped && !got) await this.d.refill(f, yours).catch(() => undefined);
    this.d.audit?.(f.label, got, { app: f.app, from: from.slice(0, 140), ...(dropped && !got ? { refilled: true } : {}) });
    return got;
  }
}

/** the checked search for a file that is already here: what the arr knows of the title, in the shape release-prefilter.ts wants */
export async function requestFor(fetchImpl: typeof fetch, inst: HealArr, f: LibFile, yours: string[]): Promise<PrefilterRequest> {
  const call = <T>(method: 'GET' | 'PUT', path: string, body?: unknown) => arrCall<T>(fetchImpl, inst.e, method, path, {}, body, 15_000);
  type Title = { id: number; title?: string; year?: number; imdbId?: string; tmdbId?: number; tvdbId?: number; monitored?: boolean; seriesType?: string; genres?: string[]; originalLanguage?: { name?: string }; alternateTitles?: { title?: string }[] };
  const tv = f.kind === 'sonarr';
  const t = await call<Title>('GET', `/api/v3/${tv ? 'series' : 'movie'}/${f.parentId}`);
  const ep = tv ? await call<{ id: number; monitored?: boolean; absoluteEpisodeNumber?: number }>('GET', `/api/v3/episode/${f.episodeIds[0]}`) : undefined;
  // the arr refuses every copy of something it doesn't watch over
  if (ep?.monitored === false) await call('PUT', '/api/v3/episode/monitor', { episodeIds: [ep.id], monitored: true });
  if (t.monitored === false) await (tv ? call('PUT', '/api/v3/series/editor', { seriesIds: [t.id], monitored: true }) : call('PUT', '/api/v3/movie/editor', { movieIds: [t.id], monitored: true }));
  const at = f.episodes?.[0];
  return {
    kind: f.kind,
    app: inst.name,
    e: inst.e,
    itemId: tv ? f.episodeIds[0]! : f.parentId,
    ...(tv ? { seriesId: f.parentId, season: at?.season, episode: at?.episode } : {}),
    label: f.label,
    ledgerScope: t.tmdbId ? `tmdb:${t.tmdbId}` : t.tvdbId ? `tvdb:${t.tvdbId}` : undefined,
    ids: { tvdbId: t.tvdbId, tmdbId: t.tmdbId, imdbId: t.imdbId, title: t.title, year: t.year, alt: (t.alternateTitles ?? []).map((a) => a.title ?? '').filter(Boolean), anime: t.seriesType === 'anime', absolute: ep?.absoluteEpisodeNumber },
    bothAudio: isJapaneseAnime(t),
    lang: { original: t.originalLanguage?.name, yours },
  };
}
