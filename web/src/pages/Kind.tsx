import { useEffect, useMemo, useState } from 'react';
import '../styles/sports.css';
import { useNavigate } from 'react-router-dom';
import type { HomeData, Row, TitleKind, TitleSummary } from '../../../shared/types';
import { cachedSearch, SEARCH_DEBOUNCE_MS } from '../data/typeahead';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { CatalogSkeleton, CatalogView, useSkeleton } from './Home';
import { pageKeys } from '../data/pages';
import { CollectionLanes } from '../components/SeasonalRows';
import { matchesAll, PageFind } from '../components/PageFind';

/** Movies / TV Shows: the merged catalog for one media type, then your NAS. */
export function KindPage({ kind }: { kind: TitleKind }) {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getKindHome(kind), [kind, profile?.id], pageKeys.kind(kind));
  useInitialFocus(data ? `HERO-${kind}-list` : null, [kind, data === undefined]);
  const [find, setFind] = useState('');
  const skel = useSkeleton(!data && !error);
  // this page's own search covers ALL of this category (every movie / every show, not only the rows on screen) and nothing else — the
  // big Search page is the way to look across everything. Same engine and ranking as that page, limited to this kind.
  const q = find.trim();
  const [hits, setHits] = useState<TitleSummary[] | null>(null);
  useEffect(() => {
    setHits(null);
    if (!q) return;
    let on = true;
    const t = setTimeout(() => {
      cachedSearch(source, q).then(
        (r) => on && setHits(kind === 'movie' ? r.movies : r.shows),
        () => undefined, // the rows on this page that match stay shown
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [q, kind, source]);
  const shown = useMemo<HomeData | undefined>(() => {
    if (!data || !q) return data;
    const label = kind === 'movie' ? 'movies' : 'TV shows';
    // until the search answers (or if it fails) the rows already on this page that match are shown
    const local: Row[] = data.rows.map((r) => ({ ...r, items: r.items.filter((i) => matchesAll(q, i.title.title)) })).filter((r) => r.items.length);
    if (hits === null) return { ...data, rows: local };
    const found: Row = { id: 'find', title: `${hits.length ? hits.length : 'No'} ${label} for “${q}”`, layout: 'poster', items: hits.map((title) => ({ title })) };
    return { ...data, rows: hits.length ? [found] : [] };
  }, [data, q, hits, kind]);
  const noMatches = !!q && hits !== null && hits.length === 0;
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  const label = kind === 'movie' ? 'Movies' : 'TV Shows';
  return (
    <CatalogView data={shown ?? data} kicker={label} heroKey={`HERO-${kind}`} testId={`page-${kind}`} enter={!skel} tail={q ? undefined : <CollectionLanes page={kind} pageRows={data.rows} />}>
      <FocusSection focusKey={`KIND-${kind}-actions`} className="kind-actions sg-seg glass-seg" row>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}`)} testId="browse-all">
          <Icon name="grid" size={18} /> Browse all {label.toLowerCase()}
        </Focusable>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}&where=nas`)}>
          <span className="avail avail-ready">
            <span className="avail-mark" />
          </span>{' '}
          On your NAS
        </Focusable>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}&is4k=1`)}>
          4K
        </Focusable>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}&language=any`)} testId={`kind-${kind}-language`} label="Filter by language">
          <Icon name="filter" size={18} /> Language
        </Focusable>
        <PageFind value={find} onChange={setFind} placeholder={kind === 'movie' ? 'Search movies' : 'Search TV shows'} focusKey={`KIND-${kind}-find`} testId={`kind-${kind}-find`} scope={noMatches ? (kind === 'movie' ? 'movie' : 'show') : undefined} />
        {noMatches && <span className="muted kind-nomatch" role="status">Nothing here matches — press Enter to search all {label.toLowerCase()}</span>}
      </FocusSection>
    </CatalogView>
  );
}
