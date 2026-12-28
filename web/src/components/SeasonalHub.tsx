// The Collections hub (/collections): every collection the profile may see, grouped (In Season, Genres, Moods,
// Occasions, Acclaim, Eras, Franchises, Studios), searchable; and one collection's page (/collections/:id) with up to
// 40 titles. A strip of the groups also sits on Browse.
import { registerAhead } from '../data/pages';
import React, { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { Row } from '../../../shared/types';
import { franchiseKey, groupFranchises } from '../../../shared/rows';
import { collectionById, COLLECTIONS, GROUPS, hubGroups, inWindow, type CollectionDef } from '../../../shared/catalog/collections';
import { useApp } from '../app/context';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { fadeSwap } from '../nav/pageFade';
import { useSubtiles } from './useSubtiles';
import { TitleGrid } from './cards';
import { arrivingAtTop, keepForBack, keptForBack, usePageState, usePageStateOf } from '../nav/restore';
import { MoreOnScroll } from './MoreOnScroll';
import { Art } from './art';
import { CollectionCover, hueOf } from './CollectionCover';
import { ListHead, PillLane } from './ListHead';
import { Icon } from './Icon';
import { matchesAll, PageFind } from './PageFind';
import { EmptyState, Spinner } from './ui';
import { CollectionGlyph, SeasonalBackdrop, useCollectionsDate, useSeasonalOn } from './SeasonalDecor';

/** hub tile: the collection's generative cover, its glyph and title set on the cover; the first of a shelf is a wide spotlight */
function CollectionTile({ def, focusKey, feature }: { def: CollectionDef; focusKey: string; feature?: boolean }) {
  const nav = useNavigate();
  const hold = useSubtiles('collection', { def }, def.title);
  return (
    <Focusable as="div" focusKey={focusKey} extraProps={hold} className={`collection-tile${feature ? ' feature' : ''}${def.theme ? ` season-${def.theme}` : ''}`} style={{ '--ch': hueOf(def) } as React.CSSProperties} to={`/collections/${def.id}`} onEnter={() => nav(`/collections/${def.id}`)} label={`${def.title}. ${def.subtitle}`} testId={`collection-tile-${def.id}`}>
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

export function CollectionsHubPage() {
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = usePageState('find', '', true);
  const inputRef = useRef<HTMLInputElement>(null);
  const only = params.get('group');
  const groups = useMemo(() => hubGroups(at, { kids: !!profile?.isKids, query: q }).filter((g) => !only || g.group.id === only), [at, profile?.isKids, q, only]);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  // some 145 drawn covers at once held a TV for 0.6 to 0.8 s (27 Dec 2026): the page opens with what the screen can show, then the shelves are
  // finished one at a time. Coming Back builds it whole, so the place that was left is there.
  const [built, setBuilt] = useState(() => (only || q || !arrivingAtTop() ? Infinity : 0));
  useEffect(() => {
    if (built >= groups.length) return;
    const t = setTimeout(() => startTransition(() => setBuilt((n) => n + 1)), built ? 0 : 350); // 350: the page's own fade first
    return () => clearTimeout(t);
  }, [built, groups.length]);
  const whole = !!only || !!q;
  const shelves = whole ? groups : groups.slice(0, Math.max(built, Math.ceil(window.innerHeight / 250)));
  const across = Math.ceil(window.innerWidth / 100);
  useInitialFocus(groups[0]?.items[0] ? `HUB-${groups[0].group.id}-0` : 'HUB-search', [only]);
  return (
    <div className="page collections-hub list-page" data-testid="collections-hub">
      <ListHead title="Collections">
        <FocusSection focusKey="HUB-top" className="hub-top" row>
          {only && (
            <Focusable className="chip" focusKey="HUB-all" onEnter={() => setParams({}, { replace: true })} testId="collections-show-all">
              All groups
            </Focusable>
          )}
          <Focusable as="div" focusKey="HUB-search" className="search-box hub-search page-find glass" label="Search collections" onEnter={() => inputRef.current?.focus()}>
            <Icon name="search" size={18} />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Find a collection"
              aria-label="Search collections"
              data-testid="collections-search"
              autoComplete="off"
              spellCheck={false}
            />
          </Focusable>
        </FocusSection>
      </ListHead>
      <p className="result-count sr-only" data-testid="collections-count" aria-live="polite">
        {total} collection{total === 1 ? '' : 's'}
      </p>
      {shelves.map(({ group, items }, n) => (
        <FocusSection key={group.id} focusKey={`HUB-${group.id}`} className="hub-group" testId={`hub-group-${group.id}`} row={!only && !q}>
          <div className="hub-chapter">
            <h2 className="row-title">{group.title}</h2>
          </div>
          <div className={only || q ? 'hub-grid' : 'hub-shelf'}>
            {(whole || n < built ? items : items.slice(0, across)).map((c, i) => (
              <CollectionTile key={c.id} def={c} focusKey={`HUB-${group.id}-${i}`} feature={i === 0 && items.length > 3 && !q} />
            ))}
          </div>
        </FocusSection>
      ))}
      {!total && <p className="muted hub-empty">No collection matches “{q}”.</p>}
    </div>
  );
}

/** titles a collection's page asks for at a time */
const PAGE = 120;
registerAhead('/collections/', (source, id) => void source.getCuratedCollection?.(decodeURIComponent(id), { limit: PAGE, date: undefined }));
export function CuratedCollectionPage() {
  const { id = '' } = useParams();
  const { source, profile } = useApp();
  const { at, override } = useCollectionsDate();
  const decor = useSeasonalOn();
  const def = collectionById(id);
  // a failed load (server unreachable, 5xx) is not "not enough titles": it says so and offers Try again
  const [state, setState] = useState<{ row: Row | null; loading: boolean; error?: string; hasMore?: boolean; more?: boolean }>(() => keptForBack<{ row: Row; loading: false; hasMore: boolean }>(`curated:${id}`) ?? { row: null, loading: true });
  // Back from a title: the list that was left is on screen at once, and stays while the server is asked again
  const back = useRef(!!state.row);
  const [attempt, setAttempt] = useState(0);
  const [find, setFind] = usePageState('find', '', true);
  // the whole collection, not a sample: the first read is PAGE titles; nearing the end asks for PAGE more until the list runs out (the server says hasMore)
  const [limit, setLimit] = usePageState('limit', PAGE, true);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else setLimit(PAGE);
  }, [def?.id, override, profile?.id]);
  useEffect(() => {
    let live = true;
    // a bigger read keeps the titles already on screen (and the focus on them) until the longer list arrives
    const had = back.current;
    back.current = false;
    setState((st) => ((had || limit > PAGE) && st.row ? { ...st, more: true } : { row: null, loading: true }));
    if (!def || !source.getCuratedCollection) return setState({ row: null, loading: false });
    source
      .getCuratedCollection(def.id, { limit, date: override })
      .then((r) => {
        if (!live) return;
        if (r.row) keepForBack(`curated:${id}`, { row: r.row, loading: false, hasMore: !!r.hasMore });
        setState({ row: r.row, loading: false, hasMore: !!r.hasMore });
      })
      .catch((e: Error) => live && setState((st) => ((had || limit > PAGE) && st.row ? { ...st, more: false, hasMore: false } : { row: null, loading: false, error: e.message || 'no answer' })));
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
  const [kindF, setKindF] = usePageStateOf<'all' | 'movie' | 'show'>('kind', 'all', true);
  const [view, setView] = usePageStateOf<View | null>('view', null, true);
  const cur: View = view ?? persona.view;
  const all = useMemo(() => state.row?.items.map((i) => i.title) ?? [], [state.row]);
  const nMovies = all.filter((t) => t.kind === 'movie').length;
  const nShows = all.length - nMovies;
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
    <div className={`page curated-page list-page${def.theme ? ` season-${def.theme}` : ''}`} data-testid="curated-page" data-group={def.group} style={{ '--ch': hueOf(def) } as React.CSSProperties}>
      {def.theme && decor && <SeasonalBackdrop theme={def.theme} />}
      <header className="curated-head">
        <div className="cp-wash" aria-hidden="true">
          {mosaic.map((t) => <Art key={t.id} image={t.backdrop?.kind === 'url' ? t.backdrop : t.poster} className="cp-wash-img" w={400} />)}
        </div>
        <div className="cp-copy">
          <div className="cp-titlerow">
            <h1 className="page-title">{def.title}</h1>
          </div>
          <p className="cp-sub">{def.subtitle}</p>
        </div>
        <div className="cp-fan" aria-hidden="true">
          <CollectionCover def={def} size="banner">
            <span className="cc-glyph"><CollectionGlyph def={def} /></span>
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
            <PageFind value={find} onChange={setFind} placeholder={`Search ${def.title}`} focusKey="CURATED-find" testId="curated-find" />
            {nMovies > 0 && nShows > 0 && (
              <span className="cp-seg sg-seg glass-seg" role="group" aria-label="Show">
                {([['all', 'All'], ['movie', 'Movies'], ['show', 'Shows']] as const).map(([id, label]) => (
                  <Focusable key={id} focusKey={`CURATED-kind-${id}`} className={`seg${kindF === id ? ' on' : ''}`} selected={kindF === id} onEnter={() => fadeSwap(() => setKindF(id))} testId={`curated-kind-${id}`}>{label}</Focusable>
                ))}
              </span>
            )}
            <span className="cp-seg sg-seg glass-seg" role="group" aria-label="View">
              {([['curated', 'Curated'], ['series', 'Series'], ['decades', 'Decades'], ['new', 'Newest'], ['top', 'Top rated']] as const).map(([id, label]) => (
                <Focusable key={id} focusKey={`CURATED-sort-${id}`} className={`seg${cur === id ? ' on' : ''}`} selected={cur === id} onEnter={() => fadeSwap(() => setView(id))} testId={`curated-sort-${id}`}>{label}</Focusable>
              ))}
            </span>
          </FocusSection>
          {sections ? (
            sections.length ? sections.map(([label, note, ts], i) => (
              <section key={label} className="cp-section" data-testid="curated-section">
                <div className="cp-sec-head"><h2 className="row-title">{label}</h2><span className="row-note">{note}</span></div>
                <TitleGrid items={ts} focusPrefix={`CURATED-s${i}`} />
              </section>
            )) : <TitleGrid items={[]} focusPrefix="CURATED" empty="Nothing in this collection matches." />
          ) : (
            <TitleGrid items={shown} focusPrefix="CURATED" empty="Nothing in this collection matches." />
          )}
          {state.hasMore && !find && !state.more && <MoreOnScroll key={limit} testId="curated-more-sentinel" onNear={() => setLimit((l) => l + PAGE)} />}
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

/** a group as a glass capsule (Browse's Collections lane): the name only, long-press still opens its sub-tiles */
function GroupPill({ group, focusKey }: { group: { id: string; title: string }; focusKey: string }) {
  const nav = useNavigate();
  const hold = useSubtiles('collectionGroup', { id: group.id, title: group.title }, group.title);
  return (
    <Focusable focusKey={focusKey} extraProps={hold} className="chip lane-pill" onEnter={() => nav(`/collections?group=${group.id}`)} label={`${group.title} collections`} testId={`collections-group-${group.id}`}>
      {group.title}
    </Focusable>
  );
}

/** Browse: every collection group as one lane of capsules, led by the whole hub */
export function CollectionsLane() {
  const nav = useNavigate();
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const groups = hubGroups(at, { kids: !!profile?.isKids });
  return (
    <PillLane label="Collections" focusKey="COLLS" testId="collections-strip">
      <Focusable focusKey="COLLS-all" className="chip lane-pill" onEnter={() => nav('/collections')} label="All collections" testId="collections-all">
        All collections
      </Focusable>
      {groups.map(({ group }, i) => (
        <GroupPill key={group.id} group={group} focusKey={`COLLS-${i}`} />
      ))}
    </PillLane>
  );
}
