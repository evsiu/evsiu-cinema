import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';
import { GENRES } from '../../../shared/genres';
import type { BrowseFilters, Genre, TitleSummary } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { VirtualGrid } from '../components/VirtualGrid';
import { Icon } from '../components/Icon';
import { PageFind } from '../components/PageFind';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, setFocus, useBackHandler, useInitialFocus } from '../nav/spatial';
import { fadeSwap } from '../nav/pageFade';
import { CollectionsLane } from '../components/SeasonalHub';
import { ListHead, PillLane } from '../components/ListHead';
import { useSubtiles } from '../components/useSubtiles';

import '../styles/sports.css';

const primaryKeys = ['where', 'sort'];
type Opt = { v: string; label: string };
export const FILTERS: { key: keyof BrowseFilters; label: string; opts: Opt[] }[] = [
  { key: 'kind', label: 'Type', opts: [{ v: 'all', label: 'All' }, { v: 'movie', label: 'Movies' }, { v: 'show', label: 'Shows' }] },
  { key: 'genre', label: 'Genre', opts: [{ v: '', label: 'Any' }, ...GENRES.map((g) => ({ v: g.id, label: g.name }))] },
  { key: 'decade', label: 'Decade', opts: [{ v: '', label: 'Any' }, ...[2020, 2010, 2000, 1990, 1980].map((d) => ({ v: String(d), label: `${d}s` }))] },
  { key: 'minScore', label: 'Rating', opts: [{ v: '', label: 'Any' }, { v: '6', label: '6+' }, { v: '7', label: '7+' }, { v: '8', label: '8+' }] },
  { key: 'maxRuntime', label: 'Runtime', opts: [{ v: '', label: 'Any' }, { v: '90', label: 'Under 90 min' }, { v: '120', label: 'Under 2 h' }] },
  { key: 'language', label: 'Language', opts: [{ v: '', label: 'English' }, ...[['any', 'Any language'], ['ko', 'Korean'], ['ja', 'Japanese'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['tr', 'Turkish'], ['sv', 'Swedish'], ['da', 'Danish'], ['ru', 'Russian'], ['ar', 'Arabic'], ['th', 'Thai'], ['nl', 'Dutch'], ['pl', 'Polish']].map(([v, label]) => ({ v: v!, label: label! }))] },
  { key: 'where', label: 'Where', opts: [{ v: 'all', label: 'Everywhere' }, { v: 'nas', label: 'In your library' }, { v: 'ondemand', label: 'On demand' }] },
  { key: 'sort', label: 'Sort', opts: [{ v: 'popular', label: 'Popular' }, { v: 'newest', label: 'Newest' }, { v: 'oldest', label: 'Oldest' }, { v: 'score', label: 'Top rated' }, { v: 'az', label: 'A–Z' }, { v: 'added', label: 'Recently added' }] },
];

export function parseFilters(p: URLSearchParams): BrowseFilters {
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  return {
    kind: (p.get('kind') as BrowseFilters['kind']) ?? 'all',
    genre: p.get('genre') ?? undefined,
    decade: num('decade'),
    minScore: num('minScore'),
    maxRuntime: num('maxRuntime'),
    language: p.get('language') ?? undefined,
    where: (p.get('where') as BrowseFilters['where']) ?? 'all',
    service: p.get('service') ?? undefined,
    sort: (p.get('sort') as BrowseFilters['sort']) ?? 'popular',
  };
}

type ListState = { items: TitleSummary[]; page: number; hasMore: boolean };
/** the pages already loaded for a filter set: Back from a title returns to the same long list, at the same card */
const listCache = new Map<string, ListState>();
const LANG = FILTERS.find((x) => x.key === 'language')!;

/** a genre as a glass capsule: the name only (long-press still opens its sub-tiles) */
function GenrePill({ g, focusKey }: { g: Genre; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('genre', { g }, g.name);
  return (
    <Focusable focusKey={focusKey} extraProps={hold} className="chip lane-pill" onEnter={() => nav(`/genre/${g.id}`)} label={g.name} testId={`genre-${g.id}`}>
      {g.name}
    </Focusable>
  );
}

export function BrowsePage() {
  const { source, profile } = useApp();
  const [params, setParams] = useSearchParams();
  const back = useNavigationType() === 'POP';
  const f = parseFilters(params);
  const key = params.toString();
  const { data, error, reload } = useData(() => source.browse(f), [key, profile?.id], `browse:${key}`);
  // the whole catalog, a page at a time: page 1 from useData, further pages appended by "Load more" (focus it with the
  // D-pad, click it, or just scroll near it — the sentinel loads the next page ahead of time)
  const [list, setList] = useState<ListState | null>(() => (back ? listCache.get(params.toString()) ?? null : null));
  const keep = useRef(!!list);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState(false);
  const busy = useRef(false);
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    // Back with the list restored from the cache: page 1 arriving again must not cut it down to 60 titles
    if (keep.current) keep.current = false;
    else if (data) setList({ items: data.items, page: data.page ?? 1, hasMore: !!data.hasMore });
    setMoreError(false);
  }, [data]);
  useEffect(() => {
    if (list) {
      listCache.set(key, list);
      if (listCache.size > 6) listCache.delete(listCache.keys().next().value as string);
    }
  }, [list, key]);
  const loadMore = useCallback(async () => {
    if (!list?.hasMore || loadingMore || busy.current) return;
    const forKey = keyRef.current;
    busy.current = true;
    setLoadingMore(true);
    setMoreError(false);
    try {
      const r = await source.browse({ ...f, page: list.page + 1 });
      if (keyRef.current !== forKey) return;
      setList((l) => {
        if (!l) return l;
        const seen = new Set(l.items.map((t) => t.id));
        return { items: [...l.items, ...r.items.filter((t) => !seen.has(t.id))], page: r.page ?? l.page + 1, hasMore: !!r.hasMore && r.items.length > 0 };
      });
    } catch {
      if (keyRef.current === forKey) setMoreError(true);
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [list, loadingMore, source, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !list?.hasMore || moreError || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [list, loadMore, moreError]);
  const [pick, setPick] = useState(params.get('pick') === 'language');
  useInitialFocus(pick ? null : `FILTER-kind-${params.get('kind') ?? 'all'}`, []);
  // the language list: a row of every language to choose from (Enter on the chip opens it; Back closes it)
  useBackHandler(() => {
    if (!pick) return false;
    setPick(false);
    setFocus('FILTER-language');
  }, pick);
  useEffect(() => {
    if (pick) setTimeout(() => setFocus(`LANG-${params.get('language') ?? ''}`), 0);
  }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const chooseLanguage = (v: string) => {
    const p = new URLSearchParams(params);
    p.delete('pick');
    if (v === LANG.opts[0].v) p.delete('language');
    else p.set('language', v);
    setParams(p, { replace: true });
    setPick(false);
    setTimeout(() => setFocus('FILTER-language'), 0);
  };
  const current = (k: string) => params.get(k) ?? FILTERS.find((x) => x.key === k)!.opts[0].v;
  const cycle = (k: string, dir = 1) => {
    const def = FILTERS.find((x) => x.key === k)!;
    const i = def.opts.findIndex((o) => o.v === current(k));
    const next = def.opts[(i + dir + def.opts.length) % def.opts.length];
    const p = new URLSearchParams(params);
    if (next.v === def.opts[0].v) p.delete(k);
    else p.set(k, next.v);
    setParams(p, { replace: true });
  };
  const active = FILTERS.filter((x) => params.get(x.key)).length;
  const hiddenActive = FILTERS.filter((x) => !primaryKeys.includes(x.key as string) && x.key !== 'kind' && params.get(x.key)).length;
  const [more, setMore] = useState(params.get('pick') === 'language');
  const [q, setQ] = useState('');
  const moreOpen = more || hiddenActive > 0;
  const moreOn = hiddenActive > 0;
  const chip = (x: (typeof FILTERS)[number]) => {
    // a link can carry a value this chip doesn't list: show the default rather than crash the page
    const val = x.opts.find((o) => o.v === current(x.key)) ?? x.opts[0];
    const on = !!params.get(x.key);
    return (
      <Focusable key={x.key} focusKey={`FILTER-${x.key}`} className={`chip filter-chip${on ? ' active' : ''}`} onEnter={() => (x.key === 'language' ? setPick((v) => !v) : cycle(x.key))} label={`${x.label}: ${val.label}. Press to change`} testId={`filter-${x.key}`}>
        <span className="muted">{x.label}</span> {val.label}
        <Icon name="chevronDown" size={14} />
      </Focusable>
    );
  };
  return (
    <div className="page browse-page list-page" data-testid="browse-page">
      <ListHead title="Browse">
        <PageFind value={q} onChange={setQ} placeholder="Search everything" focusKey="BROWSE-find" testId="browse-find" global jumpAfterMs={0} tvOpens="all" />
      </ListHead>
      <PillLane label="Genres" focusKey="CATS">
        {GENRES.filter((g) => g.id !== 'sports').map((g, i) => (
          <GenrePill key={g.id} g={g} focusKey={`CAT-${i}`} />
        ))}
      </PillLane>
      <CollectionsLane />
      <FocusSection focusKey="FILTERS" className="filter-bar" row testId="filter-bar">
        <div className="sg-seg glass-seg" role="group" aria-label="Type">
          {(FILTERS[0].opts).map((o) => (
            <Focusable
              key={o.v}
              focusKey={`FILTER-kind-${o.v}`}
              className={`seg${current('kind') === o.v ? ' on' : ''}`}
              selected={current('kind') === o.v}
              onEnter={() => fadeSwap(() => { const p = new URLSearchParams(params); if (o.v === 'all') p.delete('kind'); else p.set('kind', o.v); setParams(p, { replace: true }); })}
              testId={`filter-kind-${o.v}`}
            >
              {o.label}
            </Focusable>
          ))}
        </div>
        {FILTERS.filter((x) => primaryKeys.includes(x.key as string)).map((x) => chip(x))}
        <Focusable className={`chip${moreOn ? ' active' : ''}`} onEnter={() => setMore(!more)} testId="filter-more" label="More filters">
          <Icon name="filter" size={16} /> Filters{hiddenActive > 0 ? ` · ${hiddenActive}` : ''}
          <Icon name={'chevronDown'} size={14} />
        </Focusable>
        {active > 0 && (
          <Focusable className="chip" onEnter={() => setParams({}, { replace: true })} testId="filter-reset">
            Reset
          </Focusable>
        )}
      </FocusSection>
      {moreOpen && (
        <FocusSection focusKey="FILTERS2" className="filter-bar filter-more" row testId="filter-more-bar">
          {FILTERS.filter((x) => !primaryKeys.includes(x.key as string) && x.key !== 'kind').map((x) => chip(x))}
        </FocusSection>
      )}
      {pick && (
        <FocusSection focusKey="LANGS" className="filter-bar filter-more lang-pick" row testId="language-picker">
          {LANG.opts.map((o) => (
            <Focusable key={o.v} focusKey={`LANG-${o.v}`} className={`chip${current('language') === o.v ? ' active' : ''}`} selected={current('language') === o.v} onEnter={() => chooseLanguage(o.v)} label={`Language: ${o.label}`} testId={`lang-${o.v || 'en'}`}>
              {o.label}
            </Focusable>
          ))}
        </FocusSection>
      )}
      <p className="result-count sr-only" data-testid="result-count" aria-live="polite">
        {list ? `${Math.max(data?.total ?? 0, list.items.length)} titles` : ' '}
      </p>
      {list ? <VirtualGrid items={list.items} focusPrefix="BROWSE" empty="No titles match these filters." storeKey={`browse:${key}`} restore={back} onNearEnd={() => void loadMore()} /> : error ? <ErrorNote error={error} retry={reload} /> : <Spinner />}
      {list?.hasMore && (
        <FocusSection focusKey="BROWSE-more" className="browse-more" row style={{ display: 'flex', justifyContent: 'center', padding: '1.5rem var(--gutter) 3rem' }}>
          <div ref={sentinel} aria-hidden="true" />
          <Focusable className="btn btn-pill" focusKey="BROWSE-more-btn" onEnter={() => void loadMore()} onFocused={() => void loadMore()} testId="browse-load-more" label={moreError ? 'Couldn’t load more titles. Press to try again' : `Load more titles (${list.items.length} shown)`}>
            {loadingMore ? 'Loading…' : moreError ? 'Couldn’t load more — try again' : 'Load more'}
          </Focusable>
        </FocusSection>
      )}
    </div>
  );
}
