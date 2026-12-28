import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, type RefObject, type SetStateAction } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { LiveChannel, TitleSummary, HomeData } from '../../../shared/types';
import { proc } from '../art/procedural';
import { useApp } from '../app/context';
import { loadPage, pageKeys, peekPage } from '../data/pages';
import { PosterCard, titlePath } from '../components/cards';
import { tileDwell, tilePointerLeave } from '../components/Preview';
import { Icon } from '../components/Icon';
import { LineBeam, StatusOrb } from '../fx/Libs';
import { Art, AvailabilityMark, Spinner, StateScene } from '../components/ui';
import { isUnreleased } from '../../../shared/release-gate';
import { SEARCH_DEBOUNCE_MS, typeaheadNow, warmTypeahead } from '../data/typeahead';
import { usePageStateOf } from '../nav/restore';
import { FilterBar, NO_FILTERS, ResultsList, ThemeChips, ThemeShelves, toQuery, useFilters, usePagedSearch } from './SearchMore';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { GridKeyboard } from '../components/GridKeyboard';
import { isTvLayout } from '../app/layout';
import { noteTyping } from '../art/loader';
import '../styles/search.css';
import { labelOfDepartment, matchesSearchRole, personKicker, SEARCH_ROLES, type RoleLabel, type SearchRole } from '../../../shared/people';
import '../styles/people.css';
import { fadeSwap } from '../nav/pageFade';

// real people and plain phrases the parser understands (the mock catalogue's made-up names showed on the live app)
const SUGGESTIONS = ['90s sci-fi', 'short comedies', 'movies with Tom Hanks', 'directed by Christopher Nolan', '4K thrillers', 'westerns'];

type SpeechRec = { lang: string; interimResults: boolean; onresult: (e: { results: { 0: { transcript: string } }[] }) => void; onend: () => void; start: () => void };

/** The search box and the TV keyboard. They own what is typed, so a key press redraws only them (the box and the grid,
 * a few ms); the page (suggestions, channel matches, results) takes each new query as a transition that React can
 * interrupt for the next press. On the Fire TV stick a press used to redraw the whole page at once: 60-134 ms per letter.
 * A query the page sets itself (a chip, voice, "Did you mean", Clear) flows back in through `q`. */
const SearchField = memo(function SearchField({ q, onQ, onEnter, placeholder, busy, inputRef, voice, listening }: {
  q: string;
  onQ: (q: string) => void;
  onEnter: () => void;
  placeholder: string;
  busy: boolean;
  inputRef: RefObject<HTMLInputElement>;
  voice?: () => void;
  listening: boolean;
}) {
  const [text, setText] = useState(q);
  const cur = useRef(q);
  // values this field sent that the page may still commit on the way to the latest (transitions can land a letter behind)
  const sent = useRef(new Set<string>());
  // TV keyboard: pinyin / romaji still being composed (not searched yet), shown after the query in the field
  const [composing, setComposing] = useState('');
  useEffect(() => {
    if (q === cur.current) sent.current.clear();
    else if (!sent.current.has(q)) (cur.current = q, setText(q)); // set by the page itself
  }, [q]);
  const set = useCallback(
    (v: SetStateAction<string>) => {
      const n = typeof v === 'function' ? v(cur.current) : v;
      if (n === cur.current) return;
      cur.current = n;
      sent.current.add(n);
      noteTyping();
      setText(n);
      startTransition(() => onQ(n));
    },
    [onQ],
  );
  const tv = isTvLayout();
  const field = (
      <>
        <Icon name="search" size={26} />
        <input
          ref={inputRef}
          value={text + composing}
          readOnly={!!composing}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onEnter()}
          placeholder={placeholder}
          aria-label="Search"
          data-testid="search-input"
          autoComplete="off"
          spellCheck={false}
        />
        {busy && text && <StatusOrb />}
        {text && (
          <button className="clear" aria-label="Clear search" onClick={() => set('')}>
            <Icon name="close" size={18} />
          </button>
        )}
      </>
  );
  // on a computer or phone the field itself holds the ring, so Down goes from it to the suggestions and results; the letter grid is the TV's
  // (it used to be there too, unseen, and took the arrow keys and Enter)
  if (!tv) return (
    <LineBeam>
      <Focusable as="div" focusKey="S-FIELD" className="search-box glass" onEnter={() => inputRef.current?.focus()} label="Search">
        {field}
      </Focusable>
    </LineBeam>
  );
  return (
    <>
      <LineBeam><label className="search-box glass">{field}</label></LineBeam>
      <GridKeyboard setQ={set} voice={voice} listening={listening} onCompose={setComposing} />
    </>
  );
});

/** what the charts on Home hold, for the empty Search page */
function popularOf(h: HomeData | undefined): TitleSummary[] {
  const seen = new Set<string>();
  const out: TitleSummary[] = [];
  for (const r of h?.rows ?? []) {
    if (!/top|popular|trending/i.test(`${r.id} ${r.title}`)) continue;
    for (const it of r.items) if (!seen.has(it.title.id) && out.length < 12) (seen.add(it.title.id), out.push(it.title));
  }
  return out;
}

export default function SearchPage() {
  const { source } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  // ?in=movie|show|live: opened from a page's own search field: only that kind of result
  const scopeParam = params.get('in');
  const scope = scopeParam === 'movie' || scopeParam === 'show' || scopeParam === 'live' || scopeParam === 'people' ? scopeParam : null;
  // ?in=people&role=director: only people, only those who are (mostly) directors
  const roleParam = params.get('role');
  const roleF: SearchRole | undefined = SEARCH_ROLES.find((r) => r.key === roleParam)?.key;
  // round 8: an empty search screen shows what's popular (the TV app's "Top Searches"), not a blank field
  const [popular, setPopular] = useState<TitleSummary[]>(() => popularOf(peekPage<HomeData>(pageKeys.home())?.data));
  // the popular row sits under the theme shelves: it waits for them, or it drew first and was then pushed off the screen
  // when the shelves arrived (the Search page's one layout jump, worst on a phone)
  const [shelvesReady, setShelvesReady] = useState(false);
  useEffect(() => {
    let alive = true;
    loadPage(pageKeys.home(), () => source.getHome())
      .then((h) => alive && setPopular(popularOf(h)))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [source]);
  const [filters, setFilters] = useFilters();
  const [recent, setRecent] = useState(source.recentSearches());
  const [listening, setListening] = useState(false);
  const topRef = useRef<HTMLDivElement>(null);
  // arriving from a page's own search field mid-word (Browse, Sports, a page with nothing that matched): the field here takes
  // the next key, caret after the words already typed, so typing just carries on (web / phone; TV uses the grid keyboard)
  const inputRef = useRef<HTMLInputElement>(null);
  const loc = useLocation();
  useEffect(() => {
    const el = inputRef.current;
    if (!el || isTvLayout() || !(loc.state as { typing?: boolean } | null)?.typing) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [indexReady, setIndexReady] = useState(() => typeaheadNow('a') !== null);
  // live channels are searchable too: the guide is read once (cached by the data layer) and matched by name / number / category
  const [guide, setGuide] = useState<LiveChannel[] | null>(null);
  useEffect(() => {
    if (!q.trim() || guide) return;
    let on = true;
    void source.getLiveGuide({ hours: 0 }).then((g) => on && setGuide(g)).catch(() => on && setGuide([]));
    return () => {
      on = false;
    };
  }, [q, guide]); // eslint-disable-line react-hooks/exhaustive-deps
  const chanHits = useMemo(() => {
    if (scope === 'movie' || scope === 'show' || scope === 'people') return [];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length || !guide) return [];
    const rank = (c: LiveChannel) => {
      const n = c.name.toLowerCase();
      const first = n.startsWith(words[0]!) ? 0 : n.split(/[^a-z0-9]+/).some((t) => t === words[0]) ? 1 : 2;
      return first * 2 + (c.favorite ? 0 : 1);
    };
    return guide
      .filter((c) => words.every((w) => `${c.name} ${c.number} ${c.group ?? ''}`.toLowerCase().includes(w)))
      .sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length)
      .slice(0, 30);
  }, [q, guide]);
  useInitialFocus(isTvLayout() ? 'KEY-a' : 'S-FIELD', []);
  useEffect(() => {
    if (!indexReady) void warmTypeahead(source).then(() => setIndexReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // instant, synchronous suggestions from the local index (same frame as the keypress)
  const suggestions = useMemo(() => (q.trim().length >= 1 && indexReady ? typeaheadNow(q, 6) ?? [] : []), [q, indexReady]);
  const openEntry = (e: { id: string; kind: string }) => {
    remember();
    if (e.kind === 'person') nav(`/person/${encodeURIComponent(e.id)}`);
    else if (e.kind === 'genre') nav(`/genre/${encodeURIComponent(e.id)}`);
    else nav(titlePath({ id: e.id, kind: e.kind as 'movie' | 'show' }));
  };

  const query = q.trim();
  // the address follows the words once typing pauses (or at once when a result is opened): every address change re-renders
  // the whole app under the router, which on the Fire TV stick cost a long task per letter
  const syncUrl = () =>
    params.get('q') !== (query || null) && setParams({ ...(query ? { q: query } : {}), ...(scope ? { in: scope } : {}), ...(scope === 'people' && roleF ? { role: roleF } : {}) }, { replace: true, state: loc.state });
  const syncRef = useRef(syncUrl);
  syncRef.current = syncUrl;
  useEffect(() => {
    const t = setTimeout(() => {
      // a result opened in the same moment the pause ended: the page has already left Search, and this render's (stale) params would
      // replace the title page with /search?q=... (a tap on a result was undone, 11 Dec 2026: phone e2e top-hit tap)
      const here = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname;
      if (here.startsWith('/search')) syncRef.current();
    }, 700);
    return () => clearTimeout(t);
  }, [query]);
  // one paged call: titles (library first, then what can be got), people, top hit, categories and theme chips; a new query aborts the old one
  // "Search instead for ...": the words exactly as typed, for this query only (a new query gets spelling help again)
  const [exactQ, setExactQ] = usePageStateOf<string | null>('exact', null, true);
  const exact = !!query && exactQ === query;
  const sq = useMemo(() => {
    if (!query) return null;
    const kind = scope === 'movie' || scope === 'show' ? scope : filters.kind === 'movie' || filters.kind === 'show' ? filters.kind : 'all';
    return toQuery(query, { ...filters, kind }, exact ? { exact: true } : {});
  }, [query, scope, filters, exact]);
  const st = usePagedSearch(source, sq, { debounce: SEARCH_DEBOUNCE_MS });
  const pg = st.pg;
  const loading = st.loading;
  const failed = st.failed;
  const peopleOnly = filters.kind === 'people' || scope === 'people';
  const res = pg && {
    top: scope ? undefined : pg.top,
    people: scope === 'people' ? [...(pg.top?.type === 'person' ? [pg.top.person] : []), ...(pg.people ?? []).filter((x) => !(pg.top?.type === 'person' && pg.top.person.id === x.id))] : scope ? [] : pg.people ?? [],
    genres: scope ? [] : pg.genres ?? [],
    places: scope ? undefined : pg.places,
    interpretation: pg.interpretation,
    corrected: pg.corrected,
  };

  const remember = () => {
    syncUrl();
    if (q.trim().length > 1) {
      source.addRecentSearch(q);
      setRecent(source.recentSearches());
    }
  };
  const rememberLatest = useRef(remember);
  rememberLatest.current = remember;
  const rememberRef = useCallback(() => rememberLatest.current(), []);
  const SR = (window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRec }).webkitSpeechRecognition;
  const voice = useCallback(() => {
    if (!SR) return;
    const r = new SR();
    r.lang = 'en-US';
    r.interimResults = true;
    r.onresult = (e) => setQ(Array.from(e.results).map((x) => x[0].transcript).join(' '));
    r.onend = () => setListening(false);
    setListening(true);
    r.start();
  }, [SR]);

  const empty = chanHits.length === 0 && scope !== 'people' && res && !res.top && !res.people.length && !st.items.length && !res.genres.length && !res.places?.length;
  const labelsOf = (pe: { roles?: string[]; knownFor?: string }): RoleLabel[] => (pe.roles?.length ? (pe.roles as RoleLabel[]) : [labelOfDepartment(pe.knownFor)]);
  const peopleShown = (res?.people ?? []).filter((pe) => !roleF || matchesSearchRole(labelsOf(pe), roleF));
  const setScopeTo = (next: 'people' | null, role?: SearchRole) => setParams({ ...(q.trim() ? { q: q.trim() } : {}), ...(next ? { in: next } : {}), ...(next && role ? { role } : {}) }, { replace: true, state: loc.state });
  const tv = isTvLayout();
  const typeBlock = suggestions.length > 0 && (
    <FocusSection focusKey="S-TYPE" className={tv ? 'typeahead' : 'typeahead ta-pop'} testId="typeahead">
      {suggestions.map((e, i) => (
        <Focusable key={e.id} focusKey={`S-TYPE-${i}`} className="typeahead-item" onEnter={() => openEntry(e)} testId={`ta-${e.id}`}>
          <Icon name={e.kind === 'person' ? 'people' : e.kind === 'show' ? 'shows' : 'movies'} size={18} />
          <span className="ta-label">{e.label}</span>
          {e.sub && <span className="ta-sub">{e.sub}</span>}
          {e.ready && <span className="ta-ready">Ready</span>}
        </Focusable>
      ))}
    </FocusSection>
  );
  const topTitle = res?.top?.type === 'title' ? res.top.title : null;
  // desktop / phone: the suggestions float over the page only while the field is in use, so the results under them never jump
  // (they used to push the whole page down by six lines on every letter). A press inside the pop-over keeps the field focused.
  const [fieldOn, setFieldOn] = useState(false);
  const popOpen = !tv && fieldOn && !!typeBlock;
  // (data-ta-q on the page root: the suggestions are inside the field's pop-over on desktop / phone and in the results on TV; the
  // speed benches wait for `[data-ta-q="..."] .typeahead-item`, committed in the same render)
  // one quiet line of chips under the field: what you searched, or (nothing searched yet) a few things to try
  const explore = res && (res.places?.length || res.genres.length || (pg && !scope && !peopleOnly && pg.themes?.length));
  return (
    <div className="page search-page" data-testid="search-page" data-ta-q={suggestions.length ? q : undefined}>
      <div
        className={`search-top${popOpen ? ' ta-open' : ''}`}
        onFocus={(e) => (e.target as HTMLElement).tagName === 'INPUT' && setFieldOn(true)}
        onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setFieldOn(false)}
        onKeyDown={(e) => e.key === 'Escape' && setFieldOn(false)}
      >
        <SearchField
          q={q}
          onQ={setQ}
          onEnter={rememberRef}
          placeholder={scope === 'movie' ? 'Search movies' : scope === 'show' ? 'Search TV shows' : scope === 'live' ? 'Search live channels' : scope === 'people' ? 'Search actors, directors, writers, composers' : isTvLayout() ? 'Search' : 'Shows, Movies, People, “90s sci-fi”'}
          busy={loading}
          inputRef={inputRef}
          voice={SR ? voice : undefined}
          listening={listening}
        />
        {popOpen && (
          <div className="ta-pop-wrap" onMouseDown={(e) => e.preventDefault()} onClick={() => setFieldOn(false)}>
            {typeBlock}
          </div>
        )}
      </div>
      <div className="search-layout" data-nav-lane="">
        {!q && (
          <FocusSection focusKey="RECENT" className="search-recent" row testId="search-recent">
            <div className="search-chips-group">
              <div className="chips">
                {recent.length > 0
                  ? recent.map((r, i) => (
                      <Focusable key={r} className="chip" focusKey={`S-recent-${i}`} onEnter={() => setQ(r)} testId={`recent-${r}`} label={`Recent search: ${r}`}>
                        <Icon name="clock" size={15} /> {r}
                      </Focusable>
                    ))
                  : SUGGESTIONS.map((s, i) => (
                      <Focusable key={s} className="chip" focusKey={`S-try-${i}`} onEnter={() => setQ(s)} label={`Try ${s}`}>
                        {s}
                      </Focusable>
                    ))}
                {recent.length > 0 && (
                  <Focusable as="button" className="link sr-clear" focusKey="S-recent-clear" onEnter={() => (source.clearRecentSearches(), setRecent([]))} testId="recent-clear" label="Clear recent searches">
                    Clear
                  </Focusable>
                )}
              </div>
            </div>
          </FocusSection>
        )}
        {!q && <ThemeShelves onSettled={() => setShelvesReady(true)} />}
        {!q && shelvesReady && popular.length > 0 && (
          <FocusSection focusKey="S-POPULAR" className="search-popular row" row testId="search-popular">
            <h2 className="row-title">Popular right now</h2>
            <div className="row-track">
              {popular.map((t, i) => (
                <PosterCard key={t.id} t={t} focusKey={`S-POPULAR-${i}`} />
              ))}
            </div>
          </FocusSection>
        )}
        <section className="search-results" aria-live="polite" onClickCapture={remember}>
          {tv && typeBlock}
          {loading && !res && (!suggestions.length || !tv) && <Spinner />}
          {query && scope !== 'people' && (pg || filters !== NO_FILTERS) && <FilterBar f={filters} set={setFilters} page={pg} />}
          {res?.interpretation && (
            <p className="interpretation" data-testid="interpretation">
              <span className="muted">Showing</span> {res.interpretation}
            </p>
          )}
          {res?.corrected && (
            <FocusSection focusKey="S-CORR" className="sm-corr" row testId="search-corrected">
              <p className="interpretation">
                <span className="muted">Showing results for</span> “{res.corrected}”
              </p>
              <Focusable className="link" focusKey="S-CORR-btn" onEnter={() => setExactQ(query)} testId="search-instead-btn">
                Search for “{query}” instead
              </Focusable>
            </FocusSection>
          )}
          {!res?.corrected && pg?.didYouMean && (
            <FocusSection focusKey="S-DYM" className="result-group sm-dym" row testId="did-you-mean">
              <p className="empty">Did you mean <Focusable className="chip" focusKey="S-DYM-btn" onEnter={() => setQ(pg.didYouMean!)} testId="did-you-mean-btn">{pg.didYouMean}</Focusable> ?</p>
            </FocusSection>
          )}
          {failed && !loading && (
            <FocusSection focusKey="S-ERR" className="search-error" row testId="search-error">
              <p className="empty" role="alert">
                Search isn’t answering right now ({failed}).
              </p>
              <Focusable className="btn btn-pill" focusKey="S-ERR-retry" onEnter={st.retry} testId="search-retry">
                Retry
              </Focusable>
            </FocusSection>
          )}
          {empty && (
            <div className="search-none" data-testid="search-none">
              <StateScene kind="search" />
              <h2 className="state-title">No matches for “{q}”</h2>
              <p className="state-body">Try a person, a genre or a decade.</p>
            </div>
          )}
          {res?.top && (
            <FocusSection focusKey="S-TOP" className="top-hit" row>
              <h2 className="row-title">Top Results</h2>
              {res.top.type === 'title' && (
                <Focusable
                  as="div"
                  className="card top-hit-card"
                  onEnter={() => (remember(), nav(titlePath(res.top!.type === 'title' ? res.top!.title : (null as never))))}
                  onFocused={() => topTitle && tileDwell(topRef.current?.parentElement ?? null, topTitle, true)}
                  onPointerMove={() => topTitle && tileDwell(topRef.current?.parentElement ?? null, topTitle)}
                  onPointerLeave={tilePointerLeave}
                  testId="top-hit"
                >
                  <div className="card-art land">
                    <Art image={res.top.title.backdrop} />
                    <div className="land-scrim" />
                  </div>
                  <div className="top-hit-meta" ref={topRef}>
                    <span className="top-hit-title">{res.top.title.title}</span>
                    <span className="card-caption">
                      {[res.top.title.kind === 'movie' ? 'Movie' : 'Series', res.top.title.year || '', res.top.title.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ')}
                    </span>
                    <AvailabilityMark a={res.top.title.availability} long={isUnreleased(res.top.title)} unreleased={res.top.title.unreleased} />
                  </div>
                </Focusable>
              )}
              {res.top.type === 'person' && (
                <Focusable as="div" className="card top-hit-card person-hit" onEnter={() => (remember(), nav(`/person/${encodeURIComponent(res.top!.type === 'person' ? res.top!.person.id : '')}`))} testId="top-hit">
                  <span className="person-photo big">
                    <Art image={res.top.person.photo} alt={res.top.person.name} fb="person" />
                  </span>
                  <div className="top-hit-meta">
                    <span className="top-hit-title">{res.top.person.name}</span>
                    <span className="card-caption">{personKicker(res.top.person)}{res.top.person.credits.length ? ` · ${res.top.person.credits.length} titles` : ''}</span>
                    {!!res.top.person.knownForTitles?.length && <span className="card-caption psn-kf-line">Known for {res.top.person.knownForTitles.join(', ')}</span>}
                  </div>
                </Focusable>
              )}
              {res.top.type === 'genre' && (
                <Focusable as="div" className="card top-hit-card" onEnter={() => nav(`/genre/${res.top!.type === 'genre' ? res.top!.genre.id : ''}`)} testId="top-hit">
                  <div className="top-hit-meta">
                    <span className="top-hit-title">{res.top.genre.name}</span>
                    <span className="card-caption">Genre</span>
                  </div>
                </Focusable>
              )}
            </FocusSection>
          )}
          {chanHits.length > 0 && (
            <FocusSection focusKey="S-CHANNELS" className="result-group" row testId="search-channels">
              <h2 className="row-title">Live channels</h2>
              <div className="row-track flat">
                {chanHits.map((c, i) => (
                  <Focusable key={c.id} as="div" focusKey={`S-CHANNELS-${i}`} className="card channel-hit" onEnter={() => (remember(), nav(`/play/${encodeURIComponent(c.id)}?channel=1`))} testId={`result-channel-${c.id}`} label={`${c.name}, live channel ${c.number}`}>
                    <span className="channel-hit-logo">
                      <Art image={c.logo ?? proc(c.logoSeed, c.name, 'logo')} w={160} />
                    </span>
                    <span className="card-title">{c.name}</span>
                    <span className="card-caption">{c.group ?? 'Live'} · {c.number}{c.favorite ? ' · ★' : ''}</span>
                  </Focusable>
                ))}
              </div>
            </FocusSection>
          )}
          {res && (res.people.length > 0 || res.top?.type === 'person' || scope === 'people') && (scope === 'people' || scope === null) && (
            <FocusSection focusKey="S-FILTER" className="search-filter psn-bar" row testId="search-filter" ariaLabel="Filter results">
              <Focusable className={`chip${scope !== 'people' ? ' active' : ''}`} focusKey="S-FILTER-all" onEnter={() => fadeSwap(() => setScopeTo(null))} selected={scope !== 'people'} testId="search-filter-all">Everything</Focusable>
              <Focusable className={`chip${scope === 'people' && !roleF ? ' active' : ''}`} focusKey="S-FILTER-people" onEnter={() => fadeSwap(() => setScopeTo('people'))} selected={scope === 'people' && !roleF} testId="search-filter-people">People <span className="muted psn-n">{scope === 'people' ? res.people.length : res.people.length + (res.top?.type === 'person' ? 1 : 0)}</span></Focusable>
              {scope === 'people' &&
                SEARCH_ROLES.map((r) => {
                  const n = res.people.filter((pe) => matchesSearchRole(labelsOf(pe), r.key)).length;
                  return n || roleF === r.key ? (
                    <Focusable key={r.key} className={`chip${roleF === r.key ? ' active' : ''}`} focusKey={`S-FILTER-${r.key}`} onEnter={() => fadeSwap(() => setScopeTo('people', roleF === r.key ? undefined : r.key))} selected={roleF === r.key} testId={`search-role-${r.key}`}>
                      {r.name} <span className="muted psn-n">{n}</span>
                    </Focusable>
                  ) : null;
                })}
            </FocusSection>
          )}
          {res && scope === 'people' && peopleShown.length === 0 && <p className="empty" data-testid="search-people-none">No {roleF ? SEARCH_ROLES.find((r) => r.key === roleF)!.name.toLowerCase() : 'people'} match “{q}”.</p>}
          {res && peopleShown.length > 0 && (
            <FocusSection focusKey="S-PEOPLE" className="result-group" row>
              <h2 className="row-title">{scope === 'people' ? 'People' : 'Cast & Crew'} <span className="count">{peopleShown.length}</span></h2>
              <div className="row-track flat">
                {peopleShown.map((p, i) => (
                  <Focusable key={p.id} as="div" focusKey={`S-PEOPLE-${i}`} className="card person-card psn-search-card" to={`/person/${encodeURIComponent(p.id)}`} onEnter={() => (remember(), nav(`/person/${encodeURIComponent(p.id)}`))} testId={`result-person-${p.id}`}>
                    <span className="person-photo">
                      <Art image={p.photo} alt={p.name} fb="person" />
                    </span>
                    <span className="card-title">{p.name}</span>
                    <span className="card-caption psn-kicker-line">{personKicker(p)}</span>
                    {!!p.knownForTitles?.length && <span className="card-caption psn-kf-line">{p.knownForTitles.slice(0, 2).join(', ')}</span>}
                  </Focusable>
                ))}
              </div>
            </FocusSection>
          )}
          {res && explore ? (
            <FocusSection focusKey="S-EXPLORE" className="result-group sr-explore" row testId="search-explore">
              <div className="chips">
                {(res.places ?? []).map((pl) => (
                  <Focusable key={`${pl.kind}:${pl.id}`} focusKey={`S-PLACE-${pl.kind}-${pl.id}`} className="chip" testId="search-place" onEnter={() => (remember(), nav(`/${pl.kind === 'collection' ? 'collections' : pl.kind}/${encodeURIComponent(pl.id)}`))}>
                    {pl.title}
                  </Focusable>
                ))}
                {pg && !scope && !peopleOnly &&
                  (pg.themes ?? []).map((t) => (
                    <Focusable key={t.id} focusKey={`S-THEMES-${t.id}`} className={`chip sm-theme${t.inSeason ? ' season' : ''}`} to={`/theme/${t.id}`} onEnter={() => (remember(), nav(`/theme/${t.id}`))} testId={`theme-chip-${t.id}`} label={`Theme: ${t.label}`}>
                      {t.label}
                    </Focusable>
                  ))}
                {res.genres.map((g) => (
                  <Focusable key={g.id} focusKey={`S-GENRE-${g.id}`} className="chip" to={`/genre/${g.id}`} onEnter={() => nav(`/genre/${g.id}`)} label={`Category: ${g.name}`}>
                    {g.name}
                  </Focusable>
                ))}
              </div>
            </FocusSection>
          ) : null}
          {pg && !peopleOnly && <ResultsList st={st} prefix="SR" storeKey={`search:${query}:${JSON.stringify(filters)}`} />}
          {pg && (empty || pg.total < 3) && !scope && <ThemeChips title="Related themes" themes={pg.related} focusKey="S-REL" testId="search-related" />}
        </section>
      </div>
    </div>
  );
}
