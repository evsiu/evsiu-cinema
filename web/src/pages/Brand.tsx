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
import { SeasonOrnament, SeasonalBackdrop, useCollectionsDate, useSeasonalFilled, useSeasonalOn } from '../components/SeasonalDecor';
import { SeasonScene } from '../components/SeasonSceneLazy';
import { FindBand, narrowRows } from '../components/FindBand';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { CatalogSkeleton, CatalogView } from './Home';
import { usePageState } from '../nav/restore';

interface BrandPageData {
  home: HomeData;
  /** the page says why it has no rows (Kids, a service that isn't in the region, a season that hasn't started) */
  note?: string;
}

const MIN_ROW = 4;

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

async function loadCollections(source: ReturnType<typeof useApp>['source'], ids: string[], date: string | undefined): Promise<Row[]> {
  if (!source.getCuratedCollection) return [];
  const res = await Promise.all(ids.map((id) => source.getCuratedCollection!(id, { limit: 100, date }).then((r) => r.row, () => null)));
  return res.filter((r): r is Row => !!r && r.items.length >= MIN_ROW);
}

const isSeasonId = (id: string): boolean => id === 'season' || id.startsWith('season-');

function useBrandPage(id: string, tile: SeasonTile | undefined, brand: BrandDef | undefined) {
  const { source, profile } = useApp();
  const { override } = useCollectionsDate();
  const [state, setState] = useState<{ data?: BrandPageData; error?: Error }>({});
  const [attempt, setAttempt] = useState(0);
  const seasonPage = isSeasonId(id);
  const cols = seasonPage ? tile?.collections ?? [] : brand?.collections ?? [];
  const live = !seasonPage || !!tile?.live;
  useEffect(() => {
    let alive = true;
    setState({});
    (async () => {
      const rows: Row[] = [];
      let hero: TitleSummary[] = [];
      let note: string | undefined;
      if (brand?.service) {
        const svc = await source.getService(brand.service);
        // Apple TV style: no Top 10 / Popular / genre shelves on a brand page, just the brand's own collections
        const plain = svc.rows.filter((r) => r.layout !== 'top10' && !/top ?10|popular|genre/i.test(`${r.id} ${r.title}`));
        rows.push(...plain);
        hero = svc.hero;
        if (!svc.rows.length) note = profile?.isKids ? `Nothing from ${brand.label} for this profile right now.` : svc.unavailable;
      }
      if (live) rows.push(...(await loadCollections(source, cols, override)));
      if (!rows.length && brand?.service) rows.push(...(await source.getService(brand.service)).rows);
      // only the seasonal page says "returns in N days" (it is the one page that is closed between seasons)
      if (seasonPage && !live && tile?.inDays !== undefined) note = `${tile.label} returns ${tile.inDays === 1 ? 'tomorrow' : `in ${tile.inDays} days`}. The collections open the day it starts.`;
      // depth: re-cut everything the page has into shelves (kind, rating, newest, genres, decades…)
      if (rows.length) rows.push(...facetRows(poolOf(rows), rows));
      if (!hero.length) hero = heroFrom(rows);
      if (!rows.length && !note) note = profile?.isKids ? 'Nothing here for this profile right now.' : brand ? `We couldn't load ${brand.label}'s titles just now. Try again in a moment.` : 'Not enough titles to show here right now.';
      if (alive) setState({ data: { home: { hero, rows }, note } });
    })().catch((e: Error) => alive && setState({ error: e }));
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
  const decor = useSeasonalOn();
  if (!brand && tile) {
    return (
      <header className="brand-stage season-stage" data-testid="brand-stage">
          <span className="bs-badge">
          <SeasonScene theme={tile.theme} className="bs-scene" />
          {decor && <SeasonOrnament theme={tile.theme} size={44} />}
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
  const rootClass = `brand-page${brand ? ` brand-${brand.id} bm-${brand.look.motif} lt-${brand.look.lettering}` : ` season-page season-${tile?.theme}`}`;
  return (
    <div ref={rootRef} className={rootClass} style={brand ? styleOf(brand) : undefined} data-testid="brand-page" data-brand={id} data-motif={brand?.look.motif ?? 'season'}>
      {!brand && decor && tile && <SeasonalBackdrop theme={tile.theme} />}
      {data.home.rows.length ? (
        <CatalogView data={narrowRows(data.home, find)} shelf={brand && !find.trim() ? <BrandFamily brand={brand} /> : undefined} kicker={brand ? `On ${brand.label}` : tile?.label} heroKey="HERO-brand" testId={`brand-${id}`} enter>
          <Stage brand={brand} tile={tile} art={art} />
          <FindBand value={find} onChange={setFind} placeholder={`Search ${brand ? brand.label : tile?.label ?? ''}`} focusKey="BRAND-find" testId="brand-find" global={!!find.trim() && !narrowRows(data.home, find).rows.length} />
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

