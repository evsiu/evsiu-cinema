import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { useCollectionsDate, useSeasonalFilled } from '../components/SeasonalDecor';
import { useBrandArt } from '../components/Brands';
import { browseScoped, scopeOf } from './browseScope';

import '../styles/sports.css';

const primaryKeys = ['where', 'sort'];
/** the filters whose list says how many titles each choice leaves (a handful of choices each) */
const COUNTED = ['decade', 'minScore', 'maxRuntime', 'where'];
type Opt = { v: string; label: string };
export const FILTERS: { key: keyof BrowseFilters; label: string; opts: Opt[] }[] = [
  { key: 'kind', label: 'Type', opts: [{ v: 'all', label: 'All' }, { v: 'movie', label: 'Movies' }, { v: 'show', label: 'Shows' }] },
  { key: 'genre', label: 'Genre', opts: [{ v: '', label: 'Any' }, ...GENRES.map((g) => ({ v: g.id, label: g.name }))] },
  { key: 'decade', label: 'Decade', opts: [{ v: '', label: 'Any' }, ...[2020, 2010, 2000, 1990, 1980].map((d) => ({ v: String(d), label: `${d}s` }))] },
  { key: 'minScore', label: 'Rating', opts: [{ v: '', label: 'Any' }, { v: '6', label: '6+' }, { v: '7', label: '7+' }, { v: '8', label: '8+' }] },
  { key: 'maxRuntime', label: 'Runtime', opts: [{ v: '', label: 'Any' }, { v: '90', label: 'Under 90 min' }, { v: '120', label: 'Under 2 h' }] },
  { key: 'language', label: 'Language', opts: [{ v: '', label: 'English' }, ...[['any', 'Any language'], ['ko', 'Korean'], ['ja', 'Japanese'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['tr', 'Turkish'], ['sv', 'Swedish'], ['da', 'Danish'], ['ru', 'Russian'], ['ar', 'Arabic'], ['th', 'Thai'], ['nl', 'Dutch'], ['pl', 'Polish']].map(([v, label]) => ({ v: v!, label: label! }))] },
  { key: 'where', label: 'Where', opts: [{ v: 'all', label: 'Everywhere' }, { v: 'nas', label: 'Ready' }, { v: 'ondemand', label: 'On demand' }] },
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
/** a scoped list (a tile's or a service's Browse all) is every language by default: English is one choice among the rest */
const LANG_SCOPED: (typeof FILTERS)[number] = { ...LANG, opts: [{ v: '', label: 'All languages' }, { v: 'en', label: 'English' }, ...LANG.opts.filter((o) => o.v && o.v !== 'any')] };
/** the params that say WHAT is listed (kept by Reset; only the filters are cleared) */
const SCOPE_KEYS = ['tile', 'service'];

/** a genre as a glass capsule: the name only (long-press still opens its sub-tiles) */
function GenrePill({ g, focusKey }: { g: Genre; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('genre', { g }, g.name);
  return (
    <Focusable focusKey={focusKey} extraProps={hold} className="chip lane-pill" to={`/genre/${g.id}`} onEnter={() => nav(`/genre/${g.id}`)} label={g.name} testId={`genre-${g.id}`}>
      {g.name}
    </Focusable>
  );
}

export function BrowsePage() {
  const { source, profile } = useApp();
  const [params, setParams] = useSearchParams();
  const back = useNavigationType() === 'POP';
  const f0 = parseFilters(params);
  const key = params.toString();
  // a tile's / a service's "Browse all" (pages/browseScope.ts); the registry of tiles the server added fills from /api/brands
  const { at, override } = useCollectionsDate();
  const filled = useSeasonalFilled();
  const art = useBrandArt();
  const scope = scopeOf(params, { at, kids: !!profile?.isKids, filled });
  const scopeKey = scope ? `${scope.label}|${scope.service ?? ''}|${scope.collections.join(',')}` : '';
  // a tile's list keeps its own order until Sort is changed (franchises oldest first, studios / services newest first)
  const f = scope && !params.get('sort') ? { ...f0, sort: scope.order } : f0;
  const fetchPage = (page: number) => (scope ? browseScoped(source, scope, { ...f, service: undefined }, page, override) : source.browse({ ...f, page }));
  const { data, error, reload } = useData(() => fetchPage(1), [key, profile?.id, scopeKey, !!art], `browse:${key}|${scopeKey}`);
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
      const r = await fetchPage(list.page + 1);
      if (keyRef.current !== forKey) return;
      setList((l) => {
        if (!l) return l;
        // a collection scope answers the whole list so far, in its final order: it replaces what is shown
        if ('replace' in r && r.replace) return { items: r.items, page: r.page ?? l.page + 1, hasMore: !!r.hasMore && r.items.length > l.items.length };
        const seen = new Set(l.items.map((t) => t.id));
        return { items: [...l.items, ...r.items.filter((t) => !seen.has(t.id))], page: r.page ?? l.page + 1, hasMore: !!r.hasMore && r.items.length > 0 };
      });
    } catch {
      if (keyRef.current === forKey) setMoreError(true);
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [list, loadingMore, source, key, scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !list?.hasMore || moreError || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && void loadMore(), { rootMargin: '800px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [list, loadMore, moreError]);
  /** the filter whose list is open */
  const [pick, setPick] = useState<string | null>(params.get('pick') === 'language' ? 'language' : null);
  useInitialFocus(pick ? null : `FILTER-kind-${params.get('kind') ?? 'all'}`, []);
  // every filter's list: a drop-down under its chip that scrolls (Enter on the chip opens it; Back, a tap outside or a pick closes it).
  // The other filters used to step to their next value on every press, under the same down arrow. The language one used to be a row of every language as its own button (Edison, 15 Dec 2026: "shouldn't it be a scroll down list")
  useBackHandler(() => {
    if (!pick) return false;
    setPick(null);
    setFocus(`FILTER-${pick}`);
  }, !!pick);
  useEffect(() => {
    if (pick) setTimeout(() => setFocus(`LANG-${params.get(pick) ?? defOf(pick).opts[0]!.v}`), 0);
  }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps
  const langAnchor = useRef<HTMLDivElement>(null);
  const [langAt, setLangAt] = useState<{ left: number; top: number } | null>(null);
  // the list hangs from the chip itself; it lives outside the filter rows so a phone's sideways-scrolling row can't clip it
  useLayoutEffect(() => {
    if (!pick) return setLangAt(null);
    const place = () => {
      const a = langAnchor.current?.getBoundingClientRect();
      const c = document.querySelector(`[data-testid="filter-${pick}"]`)?.getBoundingClientRect();
      if (!a || !c) return;
      const w = (langAnchor.current?.querySelector('.lang-menu') as HTMLElement | null)?.offsetWidth ?? 0;
      const left = Math.max(0, Math.min(c.left - a.left, a.width - w));
      setLangAt({ left, top: c.bottom - a.top + 6 });
    };
    // on a phone the chip can sit past the edge of its sideways-scrolling row: bring it in first so the list hangs from it
    (document.querySelector(`[data-testid="filter-${pick}"]`) as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [pick]);
  useEffect(() => {
    if (!pick) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (langAnchor.current?.contains(t) || t.closest?.(`[data-testid="filter-${pick}"]`)) return;
      setPick(null);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [pick]);
  const lang = scope ? LANG_SCOPED : LANG;
  const SORT = FILTERS.find((x) => x.key === 'sort')!;
  const sortDef = scope ? { ...SORT, opts: [...SORT.opts.filter((o) => o.v === scope.order), ...SORT.opts.filter((o) => o.v !== scope.order)] } : SORT;
  const defOf = (k: string) => (k === 'language' ? lang : k === 'sort' ? sortDef : FILTERS.find((x) => x.key === k)!);
  const choose = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    p.delete('pick');
    if (v === defOf(k).opts[0]!.v) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
    setPick(null);
    setTimeout(() => setFocus(`FILTER-${k}`), 0);
  };
  const current = (k: string) => params.get(k) ?? defOf(k).opts[0].v;
  // how many titles each choice would leave, beside it: asked when a short list opens (a genre or language list would be 20 questions to the server)
  const [counts, setCounts] = useState<Record<string, string>>({});
  useEffect(() => {
    setCounts({});
    if (!pick || scope || !COUNTED.includes(pick)) return;
    let live = true;
    for (const o of defOf(pick).opts) {
      const p = new URLSearchParams(params);
      p.delete('pick');
      if (o.v) p.set(pick, o.v);
      else p.delete(pick);
      void source.browse({ ...parseFilters(p), page: 1 }).then(
        (r) => {
          const n = Math.max(r.total ?? 0, r.items.length);
          if (live) setCounts((c) => ({ ...c, [o.v]: `${n.toLocaleString('en-US')}${r.hasMore && n <= r.items.length ? '+' : ''}` }));
        },
        () => undefined,
      );
    }
    return () => void (live = false);
  }, [pick]); // eslint-disable-line react-hooks/exhaustive-deps
  // a service's list is paged by the server, which can't limit "In your library" to one service: no Where chip there
  const shownFilter = (x: (typeof FILTERS)[number]) => !(scope?.service && x.key === 'where');
  const active = FILTERS.filter((x) => params.get(x.key) && shownFilter(x)).length;
  const hiddenActive = FILTERS.filter((x) => !primaryKeys.includes(x.key as string) && x.key !== 'kind' && params.get(x.key) && shownFilter(x)).length;
  const [more, setMore] = useState(params.get('pick') === 'language');
  const [q, setQ] = useState('');
  const moreOpen = more || hiddenActive > 0;
  const moreOn = hiddenActive > 0;
  const chip = (x0: (typeof FILTERS)[number]) => {
    const x = x0.key === 'language' || x0.key === 'sort' ? defOf(x0.key) : x0;
    // a link can carry a value this chip doesn't list: show the default rather than crash the page
    const val = x.opts.find((o) => o.v === current(x.key)) ?? x.opts[0];
    const on = !!params.get(x.key);
    return (
      <Focusable key={x.key} focusKey={`FILTER-${x.key}`} className={`chip filter-chip${on ? ' active' : ''}`} onEnter={() => setPick((v) => (v === x.key ? null : x.key))} label={`${x.label}: ${val.label}. Press to change`} testId={`filter-${x.key}`}>
        <span className="muted">{x.label}</span> {val.label}
        <Icon name="chevronDown" size={14} />
      </Focusable>
    );
  };
  return (
    <div className={`page browse-page list-page${scope ? ' browse-scoped' : ''}`} data-testid="browse-page" data-scope={scope ? params.get('tile') ?? params.get('service') ?? '' : undefined}>
      <ListHead title={scope ? <span data-testid="browse-scope-title">{scope.label}</span> : 'Browse'}>
        <PageFind value={q} onChange={setQ} placeholder="Search everything" focusKey="BROWSE-find" testId="browse-find" global jumpAfterMs={0} tvOpens="all" />
      </ListHead>
      {/* the Genres and Collections lanes lead out to the whole catalogue: not on a tile's own list */}
      {!scope && (
        <PillLane label="Genres" focusKey="CATS">
          {GENRES.filter((g) => g.id !== 'sports').map((g, i) => (
            <GenrePill key={g.id} g={g} focusKey={`CAT-${i}`} />
          ))}
        </PillLane>
      )}
      {!scope && <CollectionsLane />}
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
        {FILTERS.filter((x) => primaryKeys.includes(x.key as string) && shownFilter(x)).map((x) => chip(x))}
        <Focusable className={`chip${moreOn ? ' active' : ''}`} onEnter={() => setMore(!more)} testId="filter-more" label="More filters">
          <Icon name="filter" size={16} /> Filters{hiddenActive > 0 ? ` · ${hiddenActive}` : ''}
          <Icon name={'chevronDown'} size={14} />
        </Focusable>
        {active > 0 && (
          <Focusable className="chip" onEnter={() => setParams(Object.fromEntries(SCOPE_KEYS.filter((k) => params.get(k)).map((k) => [k, params.get(k)!])), { replace: true })} testId="filter-reset">
            Reset
          </Focusable>
        )}
      </FocusSection>
      {moreOpen && (
        <FocusSection focusKey="FILTERS2" className="filter-bar filter-more" row testId="filter-more-bar">
          {FILTERS.filter((x) => !primaryKeys.includes(x.key as string) && x.key !== 'kind').map((x) => chip(x))}
        </FocusSection>
      )}
      <div className="lang-anchor" ref={langAnchor}>
        {pick && (
          <FocusSection focusKey="LANGS" className="season-menu glass lang-menu" testId={pick === 'language' ? 'language-picker' : `picker-${pick}`} boundary style={langAt ? { left: langAt.left, top: langAt.top } : { visibility: 'hidden' }}>
            {defOf(pick).opts.map((o) => {
              const on = current(pick) === o.v;
              return (
                <Focusable key={o.v} focusKey={`LANG-${o.v}`} className={`season-opt${on ? ' on' : ''}`} selected={on} onEnter={() => choose(pick, o.v)} label={`${defOf(pick).label}: ${o.label}`} testId={pick === 'language' ? `lang-${o.v || (scope ? 'all' : 'en')}` : `opt-${pick}-${o.v || 'any'}`}>
                  <span>{o.label}</span>
                  <span className="opt-end">
                    {counts[o.v] && <small>{counts[o.v]}</small>}
                    {on ? <Icon name="check" size={16} /> : null}
                  </span>
                </Focusable>
              );
            })}
          </FocusSection>
        )}
      </div>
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
