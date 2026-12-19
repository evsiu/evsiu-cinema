import { useMemo } from 'react';
import '../styles/sports.css';
import type { HomeData, Row, TitleKind } from '../../../shared/types';
import { SEARCH_DEBOUNCE_MS } from '../data/typeahead';
import { ResultsList, usePagedSearch } from './SearchMore';
import { useApp, useData } from '../app/context';
import { ErrorNote } from '../components/ui';
import { useInitialFocus } from '../nav/spatial';
import { CatalogActions } from '../components/CatalogActions';
import { CatalogSkeleton, CatalogView, useSkeleton } from './Home';
import { pageKeys } from '../data/pages';
import { CollectionLanes } from '../components/SeasonalRows';
import { matchesAll } from '../components/PageFind';
import { usePageState } from '../nav/restore';

/** Movies / TV Shows: the merged catalog for one media type, then your NAS. */
export function KindPage({ kind }: { kind: TitleKind }) {
  const { source, profile } = useApp();
  const { data, error, reload } = useData(() => source.getKindHome(kind), [kind, profile?.id], pageKeys.kind(kind));
  // no hero (an empty catalog draws none): the page's first control
  useInitialFocus(data ? (data.hero.length ? `HERO-${kind}-play` : `KIND-${kind}-browse`) : null, [kind, data === undefined]);
  const [find, setFind] = usePageState('find', '', true);
  const skel = useSkeleton(!data && !error);
  // this page's own search covers ALL of this category (every movie / every show, not only the rows on screen) and nothing else — the
  // big Search page is the way to look across everything. Same engine, ranking and paging as that page, limited to this kind: the
  // best match first (it used to be left out: the old answer carried it apart from the lists, 15 of 15 live searches missed it on
  // 15 Dec 2026) and every match a page at a time (it stopped at 120 films and shows together).
  const q = find.trim();
  const st = usePagedSearch(source, q ? { q, kind } : null, { debounce: SEARCH_DEBOUNCE_MS });
  const shown = useMemo<HomeData | undefined>(() => {
    if (!data || !q) return data;
    // until the search answers the rows already on this page that match are shown; then the full list below takes their place
    if (st.pg) return { ...data, rows: [] };
    const local: Row[] = data.rows.map((r) => ({ ...r, items: r.items.filter((i) => matchesAll(q, i.title.title)) })).filter((r) => r.items.length);
    return { ...data, rows: local };
  }, [data, q, st.pg]);
  const noMatches = !!q && !!st.pg && st.items.length === 0;
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  const label = kind === 'movie' ? 'Movies' : 'TV Shows';
  return (
    <CatalogView data={shown ?? data} kicker={label} heroKey={`HERO-${kind}`} testId={`page-${kind}`} enter={!skel} tail={q ? (st.pg ? <ResultsList st={st} prefix={`KIND-${kind}-SR`} storeKey={`kind-${kind}:${q}`} emptyText={`No ${kind === 'movie' ? 'movies' : 'TV shows'} for “${q}”`} /> : undefined) : <CollectionLanes page={kind} pageRows={data.rows} />}>
      <CatalogActions
        keyBase={`KIND-${kind}`}
        browse={`/browse?kind=${kind}`}
        browseLabel={`Browse all ${kind === 'movie' ? 'movies' : 'TV shows'}`}
        browseText={`Browse all ${kind === 'movie' ? 'movies' : 'TV shows'}`}
        testIds={{ browse: 'browse-all', lang: `kind-${kind}-language` }}
        find={{ value: find, onChange: setFind, placeholder: kind === 'movie' ? 'Search movies' : 'Search TV shows', testId: `kind-${kind}-find`, tvOpens: kind, scope: noMatches ? kind : undefined }}
      />
    </CatalogView>
  );
}
