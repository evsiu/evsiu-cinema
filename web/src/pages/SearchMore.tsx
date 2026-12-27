// Search v2 building blocks: a paged, abortable search hook, the filter bar, the "N results" list that splits the library from what can be
// got (and loads more on D-pad Down / scroll), theme chips and the themed shelves of the empty Search screen. Used by Search and Theme.
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isOnNas } from '../../../shared/filters';
import { GENRES } from '../../../shared/genres';
import type { CinemaSource, SearchPage, SearchQuery, ThemeChip, ThemeList, TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { PosterCard } from '../components/cards';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/ui';
import { keepForBack, keptForBack, usePageState, usePageStateOf } from '../nav/restore';
import { VirtualGrid } from '../components/VirtualGrid';
import { Focusable, FocusSection } from '../nav/spatial';
import { fadeSwap } from '../nav/pageFade';
import '../styles/search-more.css';

export const PAGE_SIZE = 60;

export interface Filters {
  kind: 'all' | 'movie' | 'show' | 'people';
  where: 'all' | 'nas' | 'ondemand';
  sort: NonNullable<SearchQuery['sort']>;
  genre: string;
  decade: number;
  minScore: number;
}
export const NO_FILTERS: Filters = { kind: 'all', where: 'all', sort: 'relevance', genre: '', decade: 0, minScore: 0 };

export const toQuery = (q: string, f: Filters, extra: Partial<SearchQuery> = {}): SearchQuery => ({
  q,
  kind: f.kind === 'people' ? 'all' : f.kind,
  where: f.where,
  sort: f.sort,
  ...(f.genre ? { genre: f.genre } : {}),
  ...(f.decade ? { decade: f.decade } : {}),
  ...(f.minScore ? { minScore: f.minScore } : {}),
  pageSize: PAGE_SIZE,
  ...extra,
});

export interface PagedState {
  pg: SearchPage | null;
  items: TitleSummary[];
  loading: boolean;
  loadingMore: boolean;
  failed: string | null;
  moreFailed: boolean;
  hasMore: boolean;
  loadMore: () => void;
  retry: () => void;
}

interface KeptSearch { pg: SearchPage; items: TitleSummary[]; page: number }

/** the filters of a results page, remembered with the visit: Back must not come back to another list than the one that was left */
export function useFilters(): [Filters, (f: Filters) => void] {
  const [raw, setRaw] = usePageState('filters', '', true);
  const f = useMemo<Filters>(() => (raw ? { ...NO_FILTERS, ...(JSON.parse(raw) as Partial<Filters>) } : NO_FILTERS), [raw]);
  return [f, useCallback((n: Filters) => setRaw(JSON.stringify(n) === JSON.stringify(NO_FILTERS) ? '' : JSON.stringify(n)), [setRaw])];
}

/** one page at a time: a new query aborts the one in flight (stale answers are ignored), "load more" appends the next page without duplicates */
export function usePagedSearch(source: CinemaSource, query: SearchQuery | null, opts: { theme?: boolean; debounce?: number } = {}): PagedState {
  const key = query ? JSON.stringify(query) : '';
  // Back from a title: the list as it was, every page of it that had been loaded (asked for again it was one page long, or not there yet)
  const [was] = useState(() => (key ? keptForBack<KeptSearch>(`search:${opts.theme ? 'theme' : 'all'}:${key}`) : undefined));
  const [pg, setPg] = useState<SearchPage | null>(was?.pg ?? null);
  const [items, setItems] = useState<TitleSummary[]>(was?.items ?? []);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const seq = useRef(0);
  const ctl = useRef<AbortController | null>(null);
  const busy = useRef(false);
  const state = useRef({ page: was?.page ?? 1, hasMore: !!was?.pg.hasMore, query });
  const skip = useRef(was ? key : null);
  state.current.query = query;
  const call = useCallback((q: SearchQuery, signal: AbortSignal) => (opts.theme ? source.getTheme(q, signal) : source.searchPage(q, signal)), [source, opts.theme]);

  useEffect(() => {
    if (skip.current === key && !attempt) return; // (back on it: what is shown is that answer)
    skip.current = null;
    ctl.current?.abort();
    busy.current = false;
    setLoadingMore(false);
    setMoreFailed(false);
    if (!query) {
      setPg(null);
      setItems([]);
      setFailed(null);
      setLoading(false);
      return;
    }
    const n = ++seq.current;
    const c = new AbortController();
    ctl.current = c;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await call({ ...query, page: 1 }, c.signal);
        if (n !== seq.current) return;
        state.current = { page: 1, hasMore: r.hasMore, query };
        // the results draw as a transition: React yields to the remote between pieces of a long result list, so a key
        // pressed while the answer for the last one is drawing moves / types at once (Fire TV: ~150 ms of drawing per answer)
        startTransition(() => {
          setPg(r);
          setItems(r.items);
          setFailed(null);
          setLoading(false);
        });
      } catch (e) {
        if (n !== seq.current || c.signal.aborted) return;
        setPg(null);
        setItems([]);
        setFailed((e as Error).message || 'The search didn’t answer');
        setLoading(false);
      }
    }, attempt ? 0 : opts.debounce ?? 150);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [key, attempt, call]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pg && key && !loading) keepForBack(`search:${opts.theme ? 'theme' : 'all'}:${key}`, { pg, items, page: state.current.page } satisfies KeptSearch);
  }, [pg, items, loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = useCallback(() => {
    const st = state.current;
    if (!st.query || !st.hasMore || busy.current) return;
    const n = seq.current;
    const c = ctl.current ?? new AbortController();
    busy.current = true;
    setLoadingMore(true);
    setMoreFailed(false);
    void call({ ...st.query, page: st.page + 1 }, c.signal)
      .then((r) => {
        if (n !== seq.current) return;
        state.current = { ...st, page: r.page, hasMore: r.hasMore && r.items.length > 0 };
        setItems((cur) => {
          const seen = new Set(cur.map((x) => x.id));
          return [...cur, ...r.items.filter((x) => !seen.has(x.id))];
        });
        setPg((p) => (p ? { ...p, hasMore: state.current.hasMore, total: Math.max(p.total, r.total), sources: r.sources } : p));
      })
      .catch(() => n === seq.current && !c.signal.aborted && setMoreFailed(true))
      .finally(() => {
        busy.current = false;
        if (n === seq.current) setLoadingMore(false);
      });
  }, [call]);

  return { pg, items, loading, loadingMore, failed, moreFailed, hasMore: !!pg?.hasMore, loadMore, retry: () => setAttempt((x) => x + 1) };
}

const SORTS: { v: Filters['sort']; label: string }[] = [
  { v: 'relevance', label: 'Best match' },
  { v: 'popular', label: 'Popular' },
  { v: 'newest', label: 'Newest' },
  { v: 'score', label: 'Top rated' },
  { v: 'az', label: 'A to Z' },
];
const DECADES = [2020, 2010, 2000, 1990, 1980, 1970, 1960];
const RATINGS = [6, 7, 8];

const hiddenFilters = (f: Filters) => !!(f.genre || f.decade || f.minScore);

/** Type / place / sort chips, and a "Filters" chip that opens genre, decade and rating */
export function FilterBar({ f, set, page, people, prefix = 'SRF' }: { f: Filters; set: (n: Filters) => void; page: SearchPage | null; people?: boolean; prefix?: string }) {
  const [more, setMore] = useState(false);
  const c = page?.counts;
  // a service searched by name: the chips carry TMDB's real catalogue size while only part of it is read (the filters below narrow only what is read)
  const sz = page && !page.sources.complete && !hiddenFilters(f) ? page.sources : undefined;
  const real = (v: number | undefined, k: 'upstreamTotal' | 'upstreamMovies' | 'upstreamShows') => (sz && sz[k] && v !== undefined && sz[k]! > v ? `${sz.upstreamCapped ? 'more than' : 'about'} ${sz[k]!.toLocaleString('en-US')}` : v);
  const n = (v: number | string | undefined) => (v === undefined ? '' : ` ${v}`);
  const hidden = (f.genre ? 1 : 0) + (f.decade ? 1 : 0) + (f.minScore ? 1 : 0);
  const kinds: { v: Filters['kind']; label: string; count?: number | string }[] = [
    { v: 'all', label: 'All', count: real(c?.all, 'upstreamTotal') },
    { v: 'movie', label: 'Movies', count: real(c?.movies, 'upstreamMovies') },
    { v: 'show', label: 'Shows', count: real(c?.shows, 'upstreamShows') },
    ...(people ? [{ v: 'people' as const, label: 'People', count: page?.people?.length }] : []),
  ];
  const places: { v: Filters['where']; label: string; count?: number | string }[] = [
    { v: 'all', label: 'Everything' },
    { v: 'nas', label: 'Ready', count: c?.library },
    { v: 'ondemand', label: 'On demand', count: real(c?.available, 'upstreamTotal') },
  ];
  const nextSort = () => set({ ...f, sort: SORTS[(SORTS.findIndex((s) => s.v === f.sort) + 1) % SORTS.length]!.v });
  return (
    <>
      <FocusSection focusKey={`${prefix}-BAR`} className="filter-bar sm-filters" row testId="search-filters">
        <div className="sg-seg glass-seg" role="group" aria-label="Type">
          {kinds.map((o) => (
            <Focusable key={o.v} focusKey={`${prefix}-kind-${o.v}`} className={`seg${f.kind === o.v ? ' on' : ''}`} selected={f.kind === o.v} onEnter={() => fadeSwap(() => set({ ...f, kind: o.v }))} testId={`sf-kind-${o.v}`} label={`${o.label}${n(o.count)}`}>
              {o.label}
            </Focusable>
          ))}
        </div>
        <div className="sg-seg glass-seg" role="group" aria-label="Where">
          {places.map((o) => (
            <Focusable key={o.v} focusKey={`${prefix}-where-${o.v}`} className={`seg${f.where === o.v ? ' on' : ''}`} selected={f.where === o.v} onEnter={() => fadeSwap(() => set({ ...f, where: o.v }))} testId={`sf-where-${o.v}`} label={`${o.label}${n(o.count)}`}>
              {o.label}
            </Focusable>
          ))}
        </div>
        <Focusable focusKey={`${prefix}-sort`} className="chip" onEnter={nextSort} testId="sf-sort" label={`Sort: ${SORTS.find((s) => s.v === f.sort)?.label}. Press to change`}>
          <Icon name="reorder" size={15} /> {SORTS.find((s) => s.v === f.sort)?.label}
        </Focusable>
        <Focusable focusKey={`${prefix}-more`} className={`chip${hidden ? ' active' : ''}`} onEnter={() => setMore(!more)} testId="sf-more" label="More filters">
          <Icon name="filter" size={16} /> Filters{hidden ? ` · ${hidden}` : ''}
        </Focusable>
        {(hidden > 0 || f.kind !== 'all' || f.where !== 'all' || f.sort !== 'relevance') && (
          <Focusable focusKey={`${prefix}-reset`} className="chip" onEnter={() => set(NO_FILTERS)} testId="sf-reset">
            Reset
          </Focusable>
        )}
      </FocusSection>
      {more && (
        <FocusSection focusKey={`${prefix}-BAR2`} className="filter-bar filter-more sm-filters" row testId="search-filters-more">
          <span className="sm-flabel">Genre</span>
          <Focusable focusKey={`${prefix}-g-any`} className={`chip${!f.genre ? ' active' : ''}`} onEnter={() => set({ ...f, genre: '' })} testId="sf-genre-any">Any</Focusable>
          {GENRES.filter((g) => g.id !== 'sports').map((g) => (
            <Focusable key={g.id} focusKey={`${prefix}-g-${g.id}`} className={`chip${f.genre === g.id ? ' active' : ''}`} onEnter={() => set({ ...f, genre: f.genre === g.id ? '' : g.id })} testId={`sf-genre-${g.id}`}>{g.name}</Focusable>
          ))}
          <span className="sm-flabel">Year</span>
          {DECADES.map((d) => (
            <Focusable key={d} focusKey={`${prefix}-d-${d}`} className={`chip${f.decade === d ? ' active' : ''}`} onEnter={() => set({ ...f, decade: f.decade === d ? 0 : d })} testId={`sf-decade-${d}`}>{d}s</Focusable>
          ))}
          <span className="sm-flabel">Rating</span>
          {RATINGS.map((r) => (
            <Focusable key={r} focusKey={`${prefix}-r-${r}`} className={`chip${f.minScore === r ? ' active' : ''}`} onEnter={() => set({ ...f, minScore: f.minScore === r ? 0 : r })} testId={`sf-rating-${r}`}>{r}+</Focusable>
          ))}
        </FocusSection>
      )}
    </>
  );
}

/** "Christmas", "Halloween" ... chips: Enter opens the theme's landing page */
export function ThemeChips({ title, themes, focusKey, testId }: { title: string; themes: ThemeChip[] | undefined; focusKey: string; testId?: string }) {
  const nav = useNavigate();
  if (!themes?.length) return null;
  return (
    <FocusSection focusKey={focusKey} className="result-group sm-themechips" row testId={testId}>
      <h2 className="row-title">{title}</h2>
      <div className="chips">
        {themes.map((t) => (
          <Focusable key={t.id} focusKey={`${focusKey}-${t.id}`} className={`chip sm-theme${t.inSeason ? ' season' : ''}`} to={`/theme/${t.id}`} onEnter={() => nav(`/theme/${t.id}`)} testId={`theme-chip-${t.id}`} label={`${t.label}${t.blurb ? `, ${t.blurb}` : ''}`}>
            {t.label}
          </Focusable>
        ))}
      </div>
    </FocusSection>
  );
}

export function summaryLine(pg: SearchPage, shown: number): { total: string; library: string; available: string; note: string } {
  const plus = pg.sources.complete ? '' : '+';
  // a service searched by name: TMDB's real catalogue size, while only part of it is read
  const big = !pg.sources.complete && pg.sources.upstreamTotal && pg.sources.upstreamTotal > pg.total ? `${pg.sources.upstreamCapped ? 'more than' : 'about'} ${pg.sources.upstreamTotal.toLocaleString('en-US')}` : '';
  return { total: `${big || `${pg.total}${plus}`} ${pg.total === 1 && !big ? 'result' : 'results'}${shown < pg.total ? ` · showing ${shown}` : ''}`, library: `${pg.counts.library} ready`, available: `${big || `${pg.counts.available}${plus}`} on demand`, note: big ? `${pg.counts.available} read so far${pg.sources.confirmed !== undefined ? ` · ${pg.sources.confirmed} confirmed on your indexers` : ''} · the rest load as you scroll` : '' };
}

/** The titles of a search page: "N results", then Ready / On demand, each a windowed grid; further pages load on scroll or when the button is focused */
export function ResultsList({ st, prefix = 'SR', storeKey, emptyText }: { st: PagedState; prefix?: string; storeKey: string; emptyText?: string }) {
  const { pg, items } = st;
  const lib = useMemo(() => items.filter(isOnNas), [items]);
  const rest = useMemo(() => items.filter((t) => !isOnNas(t)), [items]);
  const sentinel = useRef<HTMLDivElement>(null);
  const { loadMore, hasMore, moreFailed } = st;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || moreFailed || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && loadMore(), { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, moreFailed, loadMore, items.length]);
  if (!pg) return null;
  const s = summaryLine(pg, items.length);
  return (
    <div className="sm-results" data-testid="search-results-list">
      <p className="result-count sm-summary" data-testid="result-summary" role="status">
        <strong data-testid="result-total">{s.total}</strong>
        <span className="sr-only">
          <span className="sm-sep"> · </span>
          <span data-testid="result-library">{s.library}</span>
          <span className="sm-sep"> · </span>
          <span data-testid="result-available">{s.available}</span>
        </span>
      </p>
      {s.note && <p className="result-count sm-note" data-testid="result-note">{s.note}</p>}
      {lib.length > 0 && (
        <section className="sm-split" data-testid="split-library">
          <h2 className="row-title">Ready <span className="count">{pg.counts.library}</span></h2>
          <VirtualGrid items={lib} focusPrefix={`${prefix}-LIB`} storeKey={`${storeKey}:lib`} onNearEnd={rest.length ? undefined : loadMore} />
        </section>
      )}
      {rest.length > 0 && (
        <section className="sm-split" data-testid="split-available">
          <h2 className="row-title">On demand <span className="count">{summaryLine(pg, items.length).available.replace(' on demand', '')}</span></h2>
          <VirtualGrid items={rest} focusPrefix={`${prefix}-AV`} storeKey={`${storeKey}:av`} onNearEnd={loadMore} />
        </section>
      )}
      {items.length === 0 && emptyText && <p className="empty">{emptyText}</p>}
      {hasMore && (
        <FocusSection focusKey={`${prefix}-more`} className="browse-more sm-more" row>
          <div ref={sentinel} aria-hidden="true" />
          <Focusable className="btn btn-pill" focusKey={`${prefix}-more-btn`} onEnter={loadMore} onFocused={loadMore} testId="search-load-more" label={moreFailed ? 'Couldn’t load more. Press to try again' : `Load more results (${items.length} of ${summaryLine(pg, items.length).total.split(' results')[0].split(' result')[0]} shown)`}>
            {st.loadingMore ? 'Loading…' : moreFailed ? 'Couldn’t load more — try again' : 'Load more'}
          </Focusable>
        </FocusSection>
      )}
    </div>
  );
}

/** the empty Search screen: what is in season now, then every theme by group */
export function ThemeShelves({ onSettled }: { onSettled?: () => void } = {}) {
  const { source } = useApp();
  const nav = useNavigate();
  type Season = { theme: ThemeChip; items: TitleSummary[] } | null;
  const [was] = useState(() => keptForBack<{ list: ThemeList; season: Season }>('themes'));
  const [list, setList] = useState<ThemeList | null>(was?.list ?? null);
  const [season, setSeason] = useState<Season>(was?.season ?? null);
  const [gid, setGid] = usePageStateOf<string | null>('themeGroup', null, true);
  // the screen draws once, with its season row already in place: the row arriving a moment after the themes pushed the whole theme
  // grid ~470 px down under the reader's eyes. A season row that takes longer than 1.5 s is left out rather than shoved in later.
  const [settled, setSettled] = useState(!!was);
  useEffect(() => {
    if (was) return;
    let alive = true;
    let late = false;
    const cap = setTimeout(() => ((late = true), alive && setSettled(true)), 1500);
    const done = () => (clearTimeout(cap), alive && setSettled(true));
    source
      .getThemes()
      .then(async (l) => {
        if (!alive) return;
        setList(l);
        for (const th of l.inSeason.slice(0, 4)) {
          const r = await source.getTheme({ q: '', theme: th.id, pageSize: 18 }).catch(() => null);
          if (!alive || late) return;
          if (r && r.items.length >= 4) {
            setSeason({ theme: th, items: r.items });
            return done();
          }
        }
        done();
      })
      .catch(done);
    return () => (clearTimeout(cap), void (alive = false));
  }, [source]);
  useEffect(() => {
    if (settled) onSettled?.();
    if (settled && list) keepForBack('themes', { list, season });
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list || !settled) return <Spinner />;
  const active = list.groups.find((g) => g.id === gid) ?? list.groups.find((g) => g.themes.some((t) => t.inSeason)) ?? list.groups[0];
  return (
    <div className="sm-shelves" data-testid="theme-shelves">
      {season && (
        <FocusSection focusKey="TS-SEASON" className="row" row testId="theme-season">
          <div className="row-head">
            <h2 className="row-title">{season.theme.label} <span className="count">in season</span></h2>
            <Focusable focusKey="TS-SEASON-all" className="btn btn-pill row-seeall" to={`/theme/${season.theme.id}`} onEnter={() => nav(`/theme/${season.theme.id}`)} testId="theme-season-all" label={`${season.theme.label}, see all`}>See all <span aria-hidden="true">›</span></Focusable>
          </div>
          <div className="row-track">
            {season.items.map((t, i) => (
              <PosterCard key={t.id} t={t} focusKey={`TS-SEASON-${i}`} />
            ))}
          </div>
        </FocusSection>
      )}
      <h2 className="row-title sm-browse-h">Browse by theme</h2>
      <FocusSection focusKey="TS-TABS" className="sm-tabs" row testId="theme-tabs">
        {list.groups.map((g) => (
          <Focusable key={g.id} focusKey={`TS-TAB-${g.id}`} className={`chip sm-tab${g.id === active?.id ? ' on' : ''}`} onEnter={() => setGid(g.id)} testId={`theme-tab-${g.id}`} label={g.title}>
            {g.title}
          </Focusable>
        ))}
      </FocusSection>
      {active && (
        <FocusSection key={active.id} focusKey={`TS-${active.id}`} className="sm-grid" testId={`theme-group-${active.id}`}>
          {active.themes.map((t) => (
            <Focusable key={t.id} focusKey={`TS-${active.id}-${t.id}`} className={`sm-tile${t.inSeason ? ' season' : ''}`} to={`/theme/${t.id}`} onEnter={() => nav(`/theme/${t.id}`)} testId={`theme-tile-${t.id}`} label={`${t.label}${t.blurb ? `. ${t.blurb}` : ''}`}>
              <span className="sm-tile-name">{t.label}</span>
            </Focusable>
          ))}
        </FocusSection>
      )}
    </div>
  );
}
