// Subtitles in ANY language from the title menu (Edison, 14 Dec: "all possible languages in the world", audio and subtitles). A pick asks
// Bazarr (the subtitle downloader beside Radarr / Sonarr) to search its providers for a REAL track in that language and save it next to the
// file; Jellyfin is asked to re-read the item so the next play lists it. Until then (or when no provider has one) the play offers a translated
// track in that language (shared/subs/translated.ts), so a pick always gives words on screen. "Found for this title": Bazarr's manual search
// lists the languages its providers hold for the file. Off without BAZARR_URL + BAZARR_API_KEY. Tests in tests/unit/subrequests.test.ts.

export interface SubReqConfig {
  bazarr?: { url: string; apiKey: string };
  radarr?: { url: string; apiKey: string };
  sonarr?: { url: string; apiKey: string };
}

export function subReqConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SubReqConfig {
  const pair = (u?: string, k?: string) => (u?.trim() && k?.trim() ? { url: u.trim().replace(/\/+$/, ''), apiKey: k.trim() } : undefined);
  return { bazarr: pair(env.BAZARR_URL, env.BAZARR_API_KEY), radarr: pair(env.RADARR_URL, env.RADARR_API_KEY), sonarr: pair(env.SONARR_URL, env.SONARR_API_KEY) };
}

/** what the title menu knows about one file: a film (tmdb id) or an episode (its show's tvdb id, season, number) */
export interface SubTarget {
  itemId: string;
  kind: 'movie' | 'tv';
  tmdbId?: string;
  tvdbId?: string;
  season?: number;
  episode?: number;
}

export interface SubReqState {
  status: 'none' | 'working' | 'ready' | 'failed';
  why?: string;
}

interface Deps {
  fetchImpl: typeof fetch;
  /** ask Jellyfin to re-read the item (new external subtitle on disk) */
  refresh?: (itemId: string) => Promise<void>;
  now?: () => number;
  log?: (msg: string, d?: Record<string, unknown>) => void;
}

const DAY = 86_400_000;

export class SubtitleRequests {
  private state = new Map<string, SubReqState & { at: number }>();
  private found = new Map<string, { at: number; langs: Promise<string[]> }>();
  private ids = new Map<string, Promise<{ movie?: number; series?: number; episode?: number } | null>>();
  constructor(
    readonly cfg: SubReqConfig,
    private d: Deps,
  ) {}

  get enabled(): boolean {
    return !!this.cfg.bazarr && !!(this.cfg.radarr || this.cfg.sonarr);
  }

  status(itemId: string, lang: string): SubReqState {
    const s = this.state.get(`${itemId}|${lang}`);
    return s ? { status: s.status, ...(s.why ? { why: s.why } : {}) } : { status: 'none' };
  }

  /** ask Bazarr for a real track in `lang` (2-letter code); answers at once, the search runs on (Bazarr takes 10-40 s) */
  request(t: SubTarget, lang: string): SubReqState {
    const key = `${t.itemId}|${lang}`;
    const cur = this.state.get(key);
    const now = (this.d.now ?? Date.now)();
    // one search a day per language and file: a provider that had nothing today rarely has it an hour later
    if (cur && (cur.status === 'working' || cur.status === 'ready' || now - cur.at < DAY)) return this.status(t.itemId, lang);
    if (!this.enabled) return { status: 'failed', why: 'no subtitle downloader' };
    this.state.set(key, { status: 'working', at: now });
    void this.run(t, lang).then(
      (ok) => this.state.set(key, ok ? { status: 'ready', at: (this.d.now ?? Date.now)() } : { status: 'failed', why: 'no subtitle site has it', at: (this.d.now ?? Date.now)() }),
      (e: Error) => {
        this.d.log?.('subtitle request failed', { item: t.itemId, lang, why: e.message });
        this.state.set(key, { status: 'failed', why: e.message, at: (this.d.now ?? Date.now)() });
      },
    );
    return { status: 'working' };
  }

  /** the subtitle languages Bazarr's providers hold for this file (2-letter codes), cached a day; [] when it can't tell */
  languagesFound(t: SubTarget): Promise<string[]> {
    if (!this.enabled) return Promise.resolve([]);
    const now = (this.d.now ?? Date.now)();
    const hit = this.found.get(t.itemId);
    if (hit && now - hit.at < DAY) return hit.langs;
    const langs = (async () => {
      const id = await this.arrIds(t);
      if (!id) return [];
      const path = t.kind === 'movie' ? `/api/providers/movies?radarrid=${id.movie}` : `/api/providers/episodes?episodeid=${id.episode}`;
      const r = await this.bazarr('GET', path, 90_000);
      const rows = ((r as { data?: { language?: string }[] } | null)?.data ?? []) as { language?: string }[];
      return [...new Set(rows.map((x) => (x.language ?? '').toLowerCase().split(/[:_-]/)[0]!).filter((c) => /^[a-z]{2}$/.test(c)))];
    })().catch(() => [] as string[]);
    this.found.set(t.itemId, { at: now, langs });
    if (this.found.size > 500) for (const k of [...this.found.keys()].slice(0, 100)) this.found.delete(k);
    return langs;
  }

  private async run(t: SubTarget, lang: string): Promise<boolean> {
    const id = await this.arrIds(t);
    if (!id) throw new Error('not in Radarr / Sonarr');
    const qs = new URLSearchParams({ language: lang, forced: 'False', hi: 'False' });
    const path = t.kind === 'movie' ? `/api/movies/subtitles?radarrid=${id.movie}&${qs}` : `/api/episodes/subtitles?seriesid=${id.series}&episodeid=${id.episode}&${qs}`;
    await this.bazarr('PATCH', path, 180_000).catch((e: Error) => (/\b(404|500)\b/.test(e.message) ? undefined : Promise.reject(e)));
    // Bazarr answers the same whether a provider had one or not: what the file has afterwards decides
    const after = t.kind === 'movie' ? `/api/movies?radarrid%5B%5D=${id.movie}` : `/api/episodes?episodeid%5B%5D=${id.episode}`;
    const rows = ((await this.bazarr('GET', after, 30_000)) as { data?: { subtitles?: { code2?: string; path?: string | null }[] }[] } | null)?.data ?? [];
    const ok = rows.some((r) => (r.subtitles ?? []).some((x) => (x.code2 ?? '').toLowerCase() === lang && !!x.path));
    if (ok) await this.d.refresh?.(t.itemId).catch(() => undefined);
    this.d.log?.('subtitle request', { item: t.itemId, lang, ok });
    return ok;
  }

  private arrIds(t: SubTarget): Promise<{ movie?: number; series?: number; episode?: number } | null> {
    let p = this.ids.get(t.itemId);
    if (!p) {
      p = (async () => {
        if (t.kind === 'movie') {
          if (!this.cfg.radarr || !t.tmdbId) return null;
          const m = (await this.arr(this.cfg.radarr, `/api/v3/movie?tmdbId=${encodeURIComponent(t.tmdbId)}`)) as { id?: number }[];
          return m?.[0]?.id ? { movie: m[0].id } : null;
        }
        if (!this.cfg.sonarr || !t.tvdbId || t.season === undefined || t.episode === undefined) return null;
        const s = (await this.arr(this.cfg.sonarr, `/api/v3/series?tvdbId=${encodeURIComponent(t.tvdbId)}`)) as { id?: number }[];
        const series = s?.[0]?.id;
        if (!series) return null;
        const eps = (await this.arr(this.cfg.sonarr, `/api/v3/episode?seriesId=${series}&seasonNumber=${t.season}`)) as { id?: number; episodeNumber?: number }[];
        const ep = eps?.find((e) => e.episodeNumber === t.episode)?.id;
        return ep ? { series, episode: ep } : null;
      })().catch(() => null);
      p.then((v) => (v ? undefined : this.ids.delete(t.itemId)), () => this.ids.delete(t.itemId));
      this.ids.set(t.itemId, p);
    }
    return p;
  }

  private async arr(a: { url: string; apiKey: string }, path: string): Promise<unknown> {
    const r = await this.d.fetchImpl(`${a.url}${path}`, { headers: { 'X-Api-Key': a.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`arr ${r.status}`);
    return r.json();
  }

  private async bazarr(method: 'GET' | 'PATCH', path: string, ms: number): Promise<unknown> {
    const b = this.cfg.bazarr!;
    const r = await this.d.fetchImpl(`${b.url}${path}`, { method, headers: { 'X-API-KEY': b.apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new Error(`bazarr ${r.status}`);
    const txt = await r.text();
    return txt ? JSON.parse(txt) : null;
  }
}
