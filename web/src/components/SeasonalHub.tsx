// The Collections hub (/collections): every collection the profile may see, grouped (In Season, Genres, Moods,
// Occasions, Acclaim, Eras, Franchises, Studios), searchable; and one collection's page (/collections/:id) with up to
// 40 titles. A strip of the groups also sits on Browse.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Row } from '../../../shared/types';
import { collectionById, GROUPS, hubGroups, inWindow, type CollectionDef } from '../../../shared/catalog/collections';
import { useApp } from '../app/context';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { TitleGrid } from './cards';
import { FindBand } from './FindBand';
import { matchesAll } from './PageFind';
import { EmptyState, Spinner } from './ui';
import { CollectionGlyph, SeasonalBackdrop, SeasonOrnament, useCollectionsDate, useSeasonalOn } from './SeasonalDecor';

function CollectionTile({ def, focusKey }: { def: CollectionDef; focusKey: string }) {
  const nav = useNavigate();
  return (
    <Focusable as="div" focusKey={focusKey} className={`collection-tile${def.theme ? ` season-${def.theme}` : ''}`} onEnter={() => nav(`/collections/${def.id}`)} label={`${def.title}. ${def.subtitle}`} testId={`collection-tile-${def.id}`}>
      <CollectionGlyph def={def} />
      <span className="tile-text">
        <span className="tile-title">{def.title}</span>
        <span className="tile-sub">{def.subtitle}</span>
      </span>
    </Focusable>
  );
}

export function CollectionsHubPage() {
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const only = params.get('group');
  const groups = useMemo(() => hubGroups(at, { kids: !!profile?.isKids, query: q }).filter((g) => !only || g.group.id === only), [at, profile?.isKids, q, only]);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  useInitialFocus(groups[0]?.items[0] ? `HUB-${groups[0].group.id}-0` : 'HUB-search', [only]);
  return (
    <div className="page collections-hub" data-testid="collections-hub">
      <h1 className="page-title">Collections</h1>
      <FocusSection focusKey="HUB-top" className="hub-top" row>
        <Focusable as="div" focusKey="HUB-search" className="search-box hub-search" label="Search collections" onEnter={() => inputRef.current?.focus()}>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a collection — “heist”, “80s”, “Pixar”"
            aria-label="Search collections"
            data-testid="collections-search"
            autoComplete="off"
            spellCheck={false}
          />
        </Focusable>
        {only && (
          <Focusable className="chip" focusKey="HUB-all" onEnter={() => setParams({}, { replace: true })} testId="collections-show-all">
            Show every group
          </Focusable>
        )}
      </FocusSection>
      <p className="result-count" data-testid="collections-count">
        {total} collection{total === 1 ? '' : 's'}
      </p>
      {groups.map(({ group, items }) => (
        <FocusSection key={group.id} focusKey={`HUB-${group.id}`} className="hub-group" testId={`hub-group-${group.id}`}>
          <div className="row-head">
            <h2 className="row-title">{group.title}</h2>
            <span className="row-note">{group.blurb}</span>
          </div>
          <div className="hub-grid">
            {items.map((c, i) => (
              <CollectionTile key={c.id} def={c} focusKey={`HUB-${group.id}-${i}`} />
            ))}
          </div>
        </FocusSection>
      ))}
      {!total && <p className="muted hub-empty">No collection matches “{q}”.</p>}
    </div>
  );
}

export function CuratedCollectionPage() {
  const { id = '' } = useParams();
  const { source, profile } = useApp();
  const { at, override } = useCollectionsDate();
  const decor = useSeasonalOn();
  const def = collectionById(id);
  // a failed load (server unreachable, 5xx) is not "not enough titles": it says so and offers Try again
  const [state, setState] = useState<{ row: Row | null; loading: boolean; error?: string }>({ row: null, loading: true });
  const [attempt, setAttempt] = useState(0);
  const [find, setFind] = useState('');
  useEffect(() => {
    let live = true;
    setState({ row: null, loading: true });
    if (!def || !source.getCuratedCollection) return setState({ row: null, loading: false });
    source
      .getCuratedCollection(def.id, { limit: 40, date: override })
      .then((r) => live && setState({ row: r.row, loading: false }))
      .catch((e: Error) => live && setState({ row: null, loading: false, error: e.message || 'no answer' }));
    return () => {
      live = false;
    };
  }, [def, source, override, profile?.id, attempt]);
  useInitialFocus(state.row ? 'CURATED-0' : null, [state.row === null]);
  if (!def) return <div className="page"><p className="muted">Unknown collection.</p></div>;
  const out = def.window && !inWindow(def.window, at);
  const kidsHidden = !!profile?.isKids && !def.kids;
  return (
    <div className={`page curated-page${def.theme ? ` season-${def.theme}` : ''}`} data-testid="curated-page">
      {def.theme && decor && <SeasonalBackdrop theme={def.theme} />}
      <header className="curated-head">
        {def.theme && decor ? <SeasonOrnament theme={def.theme} size={48} /> : <CollectionGlyph def={def} />}
        <div>
          <p className="kicker">{GROUPS.find((g) => g.id === def.group)?.title}</p>
          <h1 className="page-title">{def.title}</h1>
          <p className="muted">{def.subtitle}</p>
        </div>
      </header>
      {state.loading ? (
        <Spinner />
      ) : state.error ? (
        <EmptyState title="This collection didn’t load" body={`Your server didn’t answer (${state.error}).`} primary={{ label: 'Try again', onEnter: () => setAttempt((x) => x + 1), testId: 'curated-retry' }} testId="curated-error" />
      ) : state.row ? (
        <>
          <FindBand value={find} onChange={setFind} placeholder={`Search ${def.title}`} focusKey="CURATED-find" testId="curated-find" />
          <TitleGrid items={state.row.items.map((i) => i.title).filter((t) => matchesAll(find, `${t.title} ${t.year || ''}`))} focusPrefix="CURATED" />
        </>
      ) : (
        <p className="muted curated-empty" data-testid="curated-empty">
          {kidsHidden ? 'This collection isn’t available on a Kids profile.' : out ? `${def.title} returns in season.` : 'Not enough titles to show here right now.'}
        </p>
      )}
    </div>
  );
}

/** Browse: one tile per group, into the hub */
export function CollectionsStrip() {
  const nav = useNavigate();
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const groups = hubGroups(at, { kids: !!profile?.isKids });
  return (
    <FocusSection focusKey="COLLS" className="row collections-strip" row testId="collections-strip">
      <div className="row-head">
        <h2 className="row-title">
          <button className="row-title-link" onClick={() => nav('/collections')}>
            Collections<span className="row-chev" aria-hidden="true">›</span>
          </button>
        </h2>
        <span className="row-note">{groups.reduce((n, g) => n + g.items.length, 0)} curated rows — moods, eras, franchises, studios</span>
      </div>
      <div className="row-track">
        {groups.map(({ group, items }, i) => (
          <Focusable as="div" key={group.id} focusKey={`COLLS-${i}`} className="collection-tile group-tile" onEnter={() => nav(`/collections?group=${group.id}`)} label={`${group.title}: ${items.length} collections`} testId={`collections-group-${group.id}`}>
            <CollectionGlyph def={items[0]} />
            <span className="tile-text">
              <span className="tile-title">{group.title}</span>
              <span className="tile-sub">{items.length} collections</span>
            </span>
          </Focusable>
        ))}
      </div>
    </FocusSection>
  );
}
