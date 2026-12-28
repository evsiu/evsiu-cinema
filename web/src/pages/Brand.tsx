// A brand page (/brand/:id, and /brand/season for the seasonal tile): the Apple TV frame — hero, rows, glass capsules —
// dressed per brand (wash, motif, lettering; web/src/styles/brands.css). A service's own page rows come first, then its
// collections; the season page lists everything in season now (or says when the next one starts).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { facetRows, poolOf } from '../../../shared/catalog/facets';
import { parseTileId } from '../../../shared/catalog/tile-scout';
import { brandById, seasonTileById, type BrandDef, type SeasonTile } from '../../../shared/catalog/brands';
import type { BrandArt, HomeData, Row, TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { BrandFamily, BrandMark, styleOf, useBrandArt } from '../components/Brands';
import { focusBackdrop } from '../components/PageBackdrop';
import { SeasonalBackdrop, useCollectionsDate, useSeasonalFilled, useSeasonalOn } from '../components/SeasonalDecor';
import { SeasonScene } from '../components/SeasonSceneLazy';
import { narrowRows } from '../components/FindBand';
import { CatalogActions } from '../components/CatalogActions';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { registerAhead } from '../data/pages';
import { CatalogSkeleton, CatalogView } from './Home';
import { keepForBack, keptForBack, usePageState } from '../nav/restore';
import { arrivingRows, readRow } from './tileRows';

interface BrandPageData {
  home: HomeData;
  /** the page says why it has no rows (Kids, a service that isn't in the region, a season that hasn't started) */
  note?: string;
}

/** how long a brand page waits for its service's own page before it opens without it */
const SERVICE_MS = 3000;

/** hero candidates: the first titles with a backdrop, spread across the rows so one franchise doesn't fill all six */
function heroFrom(rows: Row[]): TitleSummary[] {
  const cand: TitleSummary[] = [];
  const seen = new Set<string>();
  for (let depth = 0; depth < 5; depth++) {
    for (const r of rows) {
      const t = r.items[depth]?.title;
      if (t && t.backdrop && !seen.has(t.id)) {
        seen.add(t.id);
        cand.push(t);
      }
    }
  }
  // titles with their lettering first (in the same spread order), then the rest: a slide with the typed name is the fallback, not the rule
  return [...cand.filter((t) => t.logo), ...cand.filter((t) => !t.logo)].slice(0, 6);
}

/** one read per collection, each answering with its row (or nothing: too short, or no answer after a few tries) */
function collectionReads(source: ReturnType<typeof useApp>['source'], ids: string[], date: string | undefined) {
  if (!source.getCuratedCollection) return [];
  return ids.map((id) => readRow(() => source.getCuratedCollection!(id, { limit: 100, date })));
}

/** a tile's page younger than this is not asked for again when somebody comes back to it */
const REFRESH_MS = 10 * 60_000;

const isSeasonId = (id: string): boolean => id === 'season' || id.startsWith('season-');

// the same reads as the page's own (useBrandPage below), started when the tile is rested on or pressed
registerAhead('/brand/', (source, id) => {
  if (keptForBack(`brand:${id}`)) return;
  const brand = isSeasonId(id) ? undefined : brandById(id);
  const cols = isSeasonId(id) ? seasonTileById(id, new Date(), { kids: !!source.currentProfile()?.isKids })?.collections : brand?.collections;
  if (brand?.service) void source.getService(brand.service);
  for (const c of cols ?? []) void source.getCuratedCollection?.(c, { limit: 100, date: undefined });
  if (brand) void source.getTileSeries?.(id);
});

function useBrandPage(id: string, tile: SeasonTile | undefined, brand: BrandDef | undefined) {
  const { source, profile } = useApp();
  const { override } = useCollectionsDate();
  // Back from a title: the rows that were left are there at once. The page used to be put together again from the start, which on a slow
  // server took longer than the place was waited for: Back landed on the banner (26 Dec 2026)
  const [was] = useState(() => (id ? keptForBack<{ data: BrandPageData; at: number }>(`brand:${id}`) : undefined));
  const [state, setState] = useState<{ data?: BrandPageData; error?: Error }>(() => (was ? { data: was.data } : {}));
  const back = useRef(was);
  const [attempt, setAttempt] = useState(0);
  const seasonPage = isSeasonId(id);
  const cols = seasonPage ? tile?.collections ?? [] : brand?.collections ?? [];
  const live = !seasonPage || !!tile?.live;
  useEffect(() => {
    let alive = true;
    const had = back.current;
    if (id) back.current = undefined;
    if (had && Date.now() - had.at < REFRESH_MS) return;
    if (!had) setState({});
    (async () => {
      const lead: Row[] = [];
      let service: Row[] = [];
      // the tile's own lists, then its film series (Iron Man, The Avengers …), each in release order (TMDB's own collections)
      const reads = live ? collectionReads(source, cols, override) : [];
      const own = reads.map((p) => p.then((r) => r.rows));
      const series = live && !seasonPage && brand && source.getTileSeries ? source.getTileSeries(brand.id).then((r) => r.rows.filter((x) => x.items.length >= 2), () => [] as Row[]) : null;
      let hero: TitleSummary[] = [];
      let note: string | undefined;
      // the service's own page comes first and makes the banner; one that takes long is not waited for: the tile's own lists open the page
      // and the service's rows join below them (24 Dec 2026: with no answer from it the page stayed grey for good)
      const asked = brand?.service ? source.getService(brand.service) : null;
      const take = (svc: Awaited<NonNullable<typeof asked>>) => {
        service = svc.rows;
        if (!svc.rows.length) note = profile?.isKids ? `Nothing from ${brand!.label} for this profile right now.` : svc.unavailable;
        // Apple TV style: no Top 10 / Popular / genre shelves on a brand page, just the brand's own collections
        return svc.rows.filter((r) => r.layout !== 'top10' && !/top ?10|popular|genre/i.test(`${r.id} ${r.title}`));
      };
      let late = false;
      if (asked) {
        const svc = await Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), SERVICE_MS))]);
        if (svc) {
          lead.push(...take(svc));
          hero = svc.hero;
        } else late = true;
      }
      // everything at once when it is quick; a slow list never holds the page: what is here shows, the rest joins underneath it
      const rows = await arrivingRows({
        lead, own, series,
        show: (now) => {
          if (!alive || had) return; // (what was left is still up: only a finished answer replaces it)
          if (!hero.length) hero = heroFrom(now);
          setState({ data: { home: { hero, rows: now } } });
          if (id) keepForBack(`brand:${id}`, { data: { home: { hero, rows: now } }, at: 0 }); // (left before it was finished: finished on the way back)
        },
      });
      if (late && asked && rows.length) {
        if (alive && !had) setState({ data: { home: { hero: hero.length ? hero : (hero = heroFrom(rows)), rows: [...rows] } } });
        rows.push(...await asked.then(take, () => []));
      } else if (late && asked) {
        const svc = await asked; // nothing else to show: the service is the page after all
        rows.push(...take(svc));
        hero = svc.hero;
      }
      if (!rows.length) rows.push(...service);
      // an old link to a holiday that is not in season (its card is only up while its collections are open)
      if (seasonPage && !tile) note = 'This holiday isn’t in season right now.';
      // depth: re-cut everything the page has into shelves (kind, rating, newest, genres, decades…)
      if (rows.length) rows.push(...facetRows(poolOf(rows), rows));
      if (!hero.length) hero = heroFrom(rows);
      if (!rows.length && !note) {
        // "not enough titles" only when every list really answered so
        const unread = (await Promise.all(reads)).some((r) => r.unfinished);
        if (profile?.isKids && !unread) note = 'Nothing here for this profile right now.';
        else if (brand || unread) note = `We couldn't load ${brand ? `${brand.label}'s` : 'these'} titles just now. Try again in a moment.`;
        else note = 'Not enough titles to show here right now.';
      }
      // (a finished answer with fewer rows than what is up means a list did not answer this time)
      if (!alive || (had && rows.length < had.data.home.rows.length)) return;
      const data = { home: { hero, rows }, note };
      if (id && rows.length) keepForBack(`brand:${id}`, { data, at: Date.now() });
      setState({ data });
    })().catch((e: Error) => alive && !had && setState({ error: e }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, source, profile?.id, override, attempt, cols.join(','), live]);
  return { ...state, reload: () => setAttempt((x) => x + 1) };
}

/**
 * The page's badge (brand mark, or the holiday badge + "In season now") sits over the top of the hero. A tall title logo or a long
 * synopsis used to push the hero's copy up under it, so the badge covered the logo (friend's notes, 11 Dec 2026). This measures where
 * the badge ends into --stage-clear; styles/brands.css turns that into the hero's top padding, so the hero keeps its height and only
 * grows when its copy needs the room. Re-measured when the badge or the window changes size.
 */
function useStageClearance(root: RefObject<HTMLDivElement | null>, key: unknown) {
  useLayoutEffect(() => {
    const el = root.current;
    const stage = el?.querySelector<HTMLElement>('.brand-stage');
    const hero = el?.querySelector<HTMLElement>('.hero');
    if (!el || !stage || !hero) return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(document.documentElement).fontSize || '16') * 1.4;
      const clear = Math.max(0, Math.ceil(stage.getBoundingClientRect().bottom - hero.getBoundingClientRect().top + gap));
      el.style.setProperty('--stage-clear', `${clear}px`);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      addEventListener('resize', measure);
      return () => removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(stage);
    ro.observe(document.documentElement);
    return () => ro.disconnect();
  }, [root, key]);
}

function Stage({ brand, tile, art }: { brand?: BrandDef; tile?: SeasonTile; art: BrandArt | null }) {
  if (!brand && tile) {
    return (
      <header className="brand-stage season-stage" data-testid="brand-stage">
          <span className="bs-badge">
          <SeasonScene theme={tile.theme} className="bs-scene" />
          <span className="bs-word brand-lt-jost">{tile.label}</span>
        </span>
        <p className="bs-tag">{tile.kind === 'season' ? `${tile.label} picks — everything for the season` : tile.live ? 'In season now — only while it lasts' : tile.line}</p>
      </header>
    );
  }
  if (!brand) return null;
  return (
    <header className={`brand-stage align-${brand.look.align}`} data-testid="brand-stage">
      <span className="bs-badge">
        <BrandMark brand={brand} image={art?.logos[brand.id]} className="bs-mark" />
      </span>
      <p className="bs-tag">{brand.tagline}</p>
    </header>
  );
}

export function BrandPageView() {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const decor = useSeasonalOn();
  const art = useBrandArt();
  const kids = !!profile?.isKids;
  const filled = useSeasonalFilled();
  const tile = useMemo(() => (isSeasonId(id) ? seasonTileById(id, at, { kids, only: filled }) : undefined), [id, at, kids, filled]);
  const brand = isSeasonId(id) ? undefined : brandById(id);
  // a tile the server added on its own is known once /api/brands has answered: until then the page waits instead of saying "Unknown"
  const waiting = !isSeasonId(id) && !brand && !art && !!parseTileId(id);
  const known = isSeasonId(id) ? !!tile : !!brand || waiting;
  const blocked = !!brand && kids && !brand.kids;
  const { data, error, reload } = useBrandPage(known && !blocked && !waiting ? id : '', tile, brand);
  const [find, setFind] = usePageState('find', '', true);
  const rootRef = useRef<HTMLDivElement>(null);
  useStageClearance(rootRef, data);
  useEffect(() => focusBackdrop(undefined, true), []);
  useInitialFocus(data ? (data.home.hero.length ? 'HERO-brand-play' : data.home.rows.length ? 'BRAND-back' : 'BRAND-back') : null, [id, data === undefined]);
  if (!known || blocked) {
    return (
      <div className="page brand-page" data-testid="brand-page" data-brand={id}>
        <p className="muted" data-testid="brand-unavailable">{blocked ? 'This one isn’t available on a Kids profile.' : 'Unknown brand.'}</p>
        <FocusSection focusKey="BRAND-empty" className="svc-empty-actions" row>
          <Focusable className="btn btn-capsule" focusKey="BRAND-back" onEnter={() => nav('/')} testId="brand-back-home">Back to Home</Focusable>
        </FocusSection>
      </div>
    );
  }
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  const name = brand ? brand.label : tile?.label ?? '';
  const rootClass = `brand-page${brand ? ` brand-${brand.id} bm-${brand.look.motif} lt-${brand.look.lettering}` : ` season-page season-${tile?.theme}`}`;
  return (
    <div ref={rootRef} className={rootClass} style={brand ? styleOf(brand) : undefined} data-testid="brand-page" data-brand={id} data-motif={brand?.look.motif ?? 'season'}>
      {!brand && decor && tile && <SeasonalBackdrop theme={tile.theme} />}
      {data.home.rows.length ? (
        <CatalogView data={narrowRows(data.home, find)} shelf={brand && !find.trim() ? <BrandFamily brand={brand} /> : undefined} kicker={brand ? `On ${brand.label}` : tile?.label} heroKey="HERO-brand" testId={`brand-${id}`} enter>
          <Stage brand={brand} tile={tile} art={art} />
          <CatalogActions
            keyBase="BRAND"
            browse={`/browse?tile=${encodeURIComponent(id)}`}
            browseLabel={`Browse all of ${name}`}
            testIds={{ browse: 'brand-browse-all', lang: 'brand-language' }}
            find={{ value: find, onChange: setFind, placeholder: `Search ${name}`, testId: 'brand-find', global: !!find.trim() && !narrowRows(data.home, find).rows.length }}
          />
        </CatalogView>
      ) : (
        <div className="page brand-empty" data-testid={`brand-${id}`}>
          <Stage brand={brand} tile={tile} art={art} />
          <p className="svc-unavailable" data-testid="brand-note">{data.note}</p>
          <FocusSection focusKey="BRAND-empty" className="svc-empty-actions" row>
            {brand && !kids && <Focusable className="btn btn-capsule" focusKey="BRAND-retry" onEnter={reload} testId="brand-retry">Try again</Focusable>}
            <Focusable className="btn btn-capsule" focusKey="BRAND-back" onEnter={() => nav(brand ? '/' : '/collections')} testId="brand-back-home">
              {brand ? 'Back to Home' : 'Browse collections'}
            </Focusable>
          </FocusSection>
        </div>
      )}
    </div>
  );
}

