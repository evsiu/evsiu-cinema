// The Collections hub (/collections): every collection the profile may see, grouped (In Season, Genres, Moods,
// Occasions, Acclaim, Eras, Franchises, Studios), searchable; and one collection's page (/collections/:id) with up to
// 40 titles. A strip of the groups also sits on Browse.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Row } from '../../../shared/types';
import { franchiseKey, groupFranchises } from '../../../shared/rows';
import { collectionById, COLLECTIONS, GROUPS, hubGroups, inWindow, type CollectionDef } from '../../../shared/catalog/collections';
import { useApp } from '../app/context';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { useSubtiles } from './useSubtiles';
import { TitleGrid } from './cards';
import { Art } from './art';
import { CollectionCover, hueOf } from './CollectionCover';
import { FindBand } from './FindBand';
import { matchesAll } from './PageFind';
import { EmptyState, Spinner } from './ui';
import { CollectionGlyph, SeasonalBackdrop, SeasonOrnament, useCollectionsDate, useSeasonalOn } from './SeasonalDecor';

/** hub tile: the collection's generative cover, its glyph and title set on the cover; the first of a shelf is a wide spotlight */
function CollectionTile({ def, focusKey, feature }: { def: CollectionDef; focusKey: string; feature?: boolean }) {
  const nav = useNavigate();
  const hold = useSubtiles('collection', { def }, def.title);
  return (
    <Focusable as="div" focusKey={focusKey} extraProps={hold} className={`collection-tile${feature ? ' feature' : ''}${def.theme ? ` season-${def.theme}` : ''}`} style={{ '--ch': hueOf(def) } as React.CSSProperties} onEnter={() => nav(`/collections/${def.id}`)} label={`${def.title}. ${def.subtitle}`} testId={`collection-tile-${def.id}`}>
      <CollectionCover def={def} size={feature ? 'lead' : 'card'}>
        <span className="cc-glyph"><CollectionGlyph def={def} /></span>
        <span className="tile-text">
          <span className="tile-title">{def.title}</span>
          <span className="tile-sub">{def.subtitle}</span>
        </span>
      </CollectionCover>
    </Focusable>
  );
}

/** the "Collections" shelf's group tile */
function GroupTile({ group, def, n, focusKey }: { group: { id: string; title: string }; def: CollectionDef; n: number; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('collectionGroup', { id: group.id, title: group.title }, group.title);
  return (
    <Focusable as="div" focusKey={focusKey} extraProps={hold} className="collection-tile group-tile" onEnter={() => nav(`/collections?group=${group.id}`)} label={`${group.title}: ${n} collections`} testId={`collections-group-${group.id}`}>
      <CollectionGlyph def={def} />
      <span className="tile-text">
        <span className="tile-title">{group.title}</span>
        <span className="tile-sub">{n} collections</span>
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
      <header className="hub-head">
        <h1 className="page-title">Collections</h1>
        <p className="hub-lede">Hand-built shelves — moods, eras, franchises and studios — every one filled from the full catalog.</p>
      </header>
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
      {groups.map(({ group, items }, gi) => (
        <FocusSection key={group.id} focusKey={`HUB-${group.id}`} className="hub-group" testId={`hub-group-${group.id}`} row={!only && !q}>
          <div className="hub-chapter">
            <span className="hub-num" aria-hidden="true">{String(gi + 1).padStart(2, '0')}</span>
            <div>
              <h2 className="row-title">{group.title}</h2>
              <span className="row-note">{group.blurb} · {items.length}</span>
            </div>
          </div>
          <div className={only || q ? 'hub-grid' : 'hub-shelf'}>
            {items.map((c, i) => (
              <CollectionTile key={c.id} def={c} focusKey={`HUB-${group.id}-${i}`} feature={i === 0 && items.length > 3 && !q} />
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
  const [state, setState] = useState<{ row: Row | null; loading: boolean; error?: string; hasMore?: boolean; more?: boolean }>({ row: null, loading: true });
  const [attempt, setAttempt] = useState(0);
  const [find, setFind] = useState('');
  // the whole collection, not a sample: the first read is PAGE titles; "Show more" asks for PAGE more until the list runs out (the server says hasMore)
  const PAGE = 120;
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [def?.id, override, profile?.id]);
  useEffect(() => {
    let live = true;
    // a bigger read keeps the titles already on screen (and the focus on them) until the longer list arrives
    setState((st) => (limit > PAGE && st.row ? { ...st, more: true } : { row: null, loading: true }));
    if (!def || !source.getCuratedCollection) return setState({ row: null, loading: false });
    source
      .getCuratedCollection(def.id, { limit, date: override })
      .then((r) => live && setState({ row: r.row, loading: false, hasMore: !!r.hasMore }))
      .catch((e: Error) => live && setState((st) => (limit > PAGE && st.row ? { ...st, more: false, hasMore: false } : { row: null, loading: false, error: e.message || 'no answer' })));
    return () => {
      live = false;
    };
  }, [def, source, override, profile?.id, attempt, limit]);
  useInitialFocus(state.row ? 'CURATED-find' : null, [state.row === null]);
  type View = 'curated' | 'series' | 'decades' | 'new' | 'top';
  // each kind of collection opens in the view that suits it: eras by decade, franchises as series, acclaim best-first
  const PERSONA: Record<string, { view: View; tag: string }> = {
    genres: { view: 'curated', tag: 'Genre' }, moods: { view: 'curated', tag: 'Mood' }, occasions: { view: 'curated', tag: 'Tonight' },
    acclaim: { view: 'top', tag: 'Acclaim' }, eras: { view: 'decades', tag: 'Era' }, franchises: { view: 'series', tag: 'Universe' },
    studios: { view: 'curated', tag: 'Studio' }, seasonal: { view: 'curated', tag: 'In season' },
  };
  const persona = PERSONA[def?.group ?? 'genres'] ?? PERSONA.genres!;
  const [kindF, setKindF] = useState<'all' | 'movie' | 'show'>('all');
  const [view, setView] = useState<View | null>(null);
  const cur: View = view ?? persona.view;
  const all = useMemo(() => state.row?.items.map((i) => i.title) ?? [], [state.row]);
  const nMovies = all.filter((t) => t.kind === 'movie').length;
  const nShows = all.length - nMovies;
  const years = all.map((t) => t.year).filter((y) => y > 1900);
  const flat = useMemo(() => {
    let xs = all.filter((t) => (kindF === 'all' || t.kind === kindF) && matchesAll(find, `${t.title} ${t.year || ''}`));
    if (cur === 'new') xs = xs.slice().sort((a, b) => (b.year || 0) - (a.year || 0));
    else if (cur === 'top') xs = xs.slice().sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    else if (!find) xs = groupFranchises([{ id: 'collection', title: '', layout: 'poster', items: xs.map((title) => ({ title })) }])[0]!.items.map((i) => i.title);
    return xs;
  }, [all, kindF, cur, find]);
  /** sections for the Series and Decades views: [label, note, titles] */
  const sections = useMemo(() => {
    if (cur === 'decades') {
      const by = new Map<number, typeof flat>();
      for (const t of flat) { const d = Math.floor((t.year || 0) / 10) * 10; (by.get(d) ?? by.set(d, []).get(d)!).push(t); }
      return [...by.entries()].sort((a, b) => b[0] - a[0]).map(([d, ts]) => [d ? `${d}s` : 'Undated', `${ts.length} title${ts.length === 1 ? '' : 's'}`, ts.slice().sort((a, b) => (a.year || 0) - (b.year || 0))] as const);
    }
    if (cur === 'series') {
      const groups = new Map<string, typeof flat>();
      const solo: typeof flat = [];
      for (const t of flat) { const k = franchiseKey(t); if (k) (groups.get(k) ?? groups.set(k, []).get(k)!).push(t); else solo.push(t); }
      const out: (readonly [string, string, typeof flat])[] = [];
      for (const [, ts] of groups) {
        if (ts.length < 2) { solo.push(...ts); continue; }
        const sorted = ts.slice().sort((a, b) => (a.year || 0) - (b.year || 0));
        const name = ts[0]!.collection?.replace(/\s+(collection|saga|trilogy|franchise)$/i, '') ?? ts[0]!.title.split(/\s*[:–—]\s+|\s+-\s+/)[0]!.replace(/\s+(part\s+)?(\d+|ii|iii|iv|v|vi|vii|viii|ix|x)$/i, '');
        out.push([name, `${sorted.length} ${sorted[0]!.kind === 'movie' ? 'films' : 'seasons & shows'} · ${sorted[0]!.year}–${sorted[sorted.length - 1]!.year}`, sorted] as const);
      }
      out.sort((a, b) => b[2].length - a[2].length);
      if (solo.length) out.push([out.length ? 'More to watch' : 'All titles', `${solo.length} title${solo.length === 1 ? '' : 's'}`, solo] as const);
      return out;
    }
    return null;
  }, [cur, flat]);
  const shown = flat;
  if (!def) return <div className="page"><p className="muted">Unknown collection.</p></div>;
  const out = def.window && !inWindow(def.window, at);
  const kidsHidden = !!profile?.isKids && !def.kids;
  const siblings = COLLECTIONS.filter((c) => c.group === def.group && c.id !== def.id && (!c.window || inWindow(c.window, at)) && (!profile?.isKids || c.kids)).slice(0, 8);
  const mosaic = all.filter((t) => t.poster).slice(0, 5);
  return (
    <div className={`page curated-page${def.theme ? ` season-${def.theme}` : ''}`} data-testid="curated-page" data-group={def.group} style={{ '--ch': hueOf(def) } as React.CSSProperties}>
      {def.theme && decor && <SeasonalBackdrop theme={def.theme} />}
      <header className="curated-head">
        <div className="cp-wash" aria-hidden="true">
          {mosaic.map((t) => <Art key={t.id} image={t.backdrop?.kind === 'url' ? t.backdrop : t.poster} className="cp-wash-img" w={400} />)}
        </div>
        <div className="cp-copy">
          <p className="kicker"><span className="cp-tag">{persona.tag}</span></p>
          <div className="cp-titlerow">
            <h1 className="page-title">{def.title}</h1>
          </div>
          <p className="cp-sub">{def.subtitle}</p>
          {state.row && (
            <p className="cp-stats" data-testid="curated-stats">
              <span>{all.length}{state.hasMore ? '+' : ''} titles</span>
              {nMovies > 0 && nShows > 0 && <span>{nMovies} movies · {nShows} shows</span>}
              {years.length > 1 && <span>{Math.min(...years)}–{Math.max(...years)}</span>}
            </p>
          )}
        </div>
        <div className="cp-fan" aria-hidden="true">
          <CollectionCover def={def} size="banner">
            <span className="cc-glyph">{def.theme && decor ? <SeasonOrnament theme={def.theme} size={44} /> : <CollectionGlyph def={def} />}</span>
          </CollectionCover>
          {mosaic.slice(0, 3).map((t, i) => <Art key={t.id} image={t.poster} className={`cp-fan-card f${i + 1}`} w={240} />)}
        </div>
      </header>
      {state.loading ? (
        <Spinner />
      ) : state.error ? (
        <EmptyState title="This collection didn’t load" body={`Your server didn’t answer (${state.error}).`} primary={{ label: 'Try again', onEnter: () => setAttempt((x) => x + 1), testId: 'curated-retry' }} scene="error" />
      ) : state.row ? (
        <>
          <FocusSection focusKey="CURATED-bar" className="cp-bar" row>
            <FindBand value={find} onChange={setFind} placeholder={`Search ${def.title}`} focusKey="CURATED-find" testId="curated-find" />
            {nMovies > 0 && nShows > 0 && (
              <span className="cp-seg" role="group" aria-label="Show">
                {([['all', 'All'], ['movie', 'Movies'], ['show', 'Shows']] as const).map(([id, label]) => (
                  <Focusable key={id} focusKey={`CURATED-kind-${id}`} className={`chip sm${kindF === id ? ' on' : ''}`} selected={kindF === id} onEnter={() => setKindF(id)} testId={`curated-kind-${id}`}>{label}</Focusable>
                ))}
              </span>
            )}
            <span className="cp-seg" role="group" aria-label="View">
              {([['curated', 'Curated'], ['series', 'Series'], ['decades', 'Decades'], ['new', 'Newest'], ['top', 'Top rated']] as const).map(([id, label]) => (
                <Focusable key={id} focusKey={`CURATED-sort-${id}`} className={`chip sm${cur === id ? ' on' : ''}`} selected={cur === id} onEnter={() => setView(id)} testId={`curated-sort-${id}`}>{label}</Focusable>
              ))}
            </span>
          </FocusSection>
          {sections ? (
            sections.length ? sections.map(([label, note, ts], i) => (
              <section key={label} className="cp-section" data-testid="curated-section">
                <div className="cp-sec-head"><span className="cp-sec-no" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span><h2 className="row-title">{label}</h2><span className="row-note">{note}</span></div>
                <TitleGrid items={ts} focusPrefix={`CURATED-s${i}`} />
              </section>
            )) : <TitleGrid items={[]} focusPrefix="CURATED" empty="Nothing in this collection matches." />
          ) : (
            <TitleGrid items={shown} focusPrefix="CURATED" empty="Nothing in this collection matches." />
          )}
          {state.hasMore && !find && (
            <FocusSection focusKey="CURATED-showmore" className="cp-showmore" row>
              <Focusable className="btn btn-pill" focusKey="CURATED-showmore-btn" onEnter={() => !state.more && setLimit((l) => l + PAGE)} testId="curated-show-more">
                {state.more ? 'Loading more…' : 'Show more'}
              </Focusable>
            </FocusSection>
          )}
          {siblings.length > 0 && !find && (
            <FocusSection focusKey="CURATED-more" className="cp-more" testId="curated-more">
              <div className="row-head"><h2 className="row-title">More in {GROUPS.find((g) => g.id === def.group)?.title}</h2></div>
              <div className="hub-grid">{siblings.map((c, i) => <CollectionTile key={c.id} def={c} focusKey={`CURATED-more-${i}`} />)}</div>
            </FocusSection>
          )}
        </>
      ) : (
        <p className="muted curated-empty" data-testid="curated-empty">
          {kidsHidden ? 'This collection isn’t available on a Kids profile.' : out ? `${def.title} returns in season.` : 'This collection is still filling up — check back soon.'}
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
          <GroupTile key={group.id} group={group} def={items[0]} n={items.length} focusKey={`COLLS-${i}`} />
        ))}
      </div>
    </FocusSection>
  );
}
