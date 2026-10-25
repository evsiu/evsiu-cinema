// A brand page (/brand/:id, and /brand/season for the seasonal tile): the Apple TV frame — hero, rows, glass capsules —
// dressed per brand (wash, motif, lettering; web/src/styles/brands.css). A service's own page rows come first, then its
// collections; the season page lists everything in season now (or says when the next one starts).
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { brandById, seasonTile, type BrandDef, type SeasonTile } from '../../../shared/catalog/brands';
import type { BrandArt, HomeData, Row, TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { BrandMark, styleOf, useBrandArt } from '../components/Brands';
import { focusBackdrop } from '../components/PageBackdrop';
import { SeasonOrnament, SeasonalBackdrop, useCollectionsDate, useSeasonalOn } from '../components/SeasonalDecor';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, setFocus, useInitialFocus } from '../nav/spatial';
import { CatalogSkeleton, CatalogView } from './Home';

interface BrandPageData {
  home: HomeData;
  /** the page says why it has no rows (Kids, a service that isn't in the region, a season that hasn't started) */
  note?: string;
}

const MIN_ROW = 4;

/** hero candidates: the first titles with a backdrop, spread across the rows so one franchise doesn't fill all six */
function heroFrom(rows: Row[]): TitleSummary[] {
  const out: TitleSummary[] = [];
  const seen = new Set<string>();
  for (let depth = 0; depth < 3 && out.length < 6; depth++) {
    for (const r of rows) {
      const t = r.items[depth]?.title;
      if (t && t.backdrop && !seen.has(t.id)) {
        seen.add(t.id);
        out.push(t);
        if (out.length >= 6) break;
      }
    }
  }
  return out;
}

async function loadCollections(source: ReturnType<typeof useApp>['source'], ids: string[], date: string | undefined): Promise<Row[]> {
  if (!source.getCuratedCollection) return [];
  const res = await Promise.all(ids.map((id) => source.getCuratedCollection!(id, { limit: 30, date }).then((r) => r.row, () => null)));
  return res.filter((r): r is Row => !!r && r.items.length >= MIN_ROW);
}

function useBrandPage(id: string, tile: SeasonTile, brand: BrandDef | undefined) {
  const { source, profile } = useApp();
  const { override } = useCollectionsDate();
  const [state, setState] = useState<{ data?: BrandPageData; error?: Error }>({});
  const [attempt, setAttempt] = useState(0);
  const cols = id === 'season' ? tile.collections : brand?.collections ?? [];
  const live = id !== 'season' || tile.live;
  useEffect(() => {
    let alive = true;
    setState({});
    (async () => {
      const rows: Row[] = [];
      let hero: TitleSummary[] = [];
      let note: string | undefined;
      if (brand?.service) {
        const svc = await source.getService(brand.service);
        rows.push(...svc.rows);
        hero = svc.hero;
        if (!svc.rows.length) note = profile?.isKids ? `Nothing from ${brand.label} for this profile right now.` : svc.unavailable;
      }
      if (live) rows.push(...(await loadCollections(source, cols, override)));
      else note = `${tile.label} returns ${tile.inDays === 1 ? 'tomorrow' : `in ${tile.inDays} days`}. The collections open the day it starts.`;
      if (!hero.length) hero = heroFrom(rows);
      if (!rows.length && !note) note = profile?.isKids ? 'Nothing here for this profile right now.' : 'Not enough titles to show here right now.';
      if (alive) setState({ data: { home: { hero, rows }, note } });
    })().catch((e: Error) => alive && setState({ error: e }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, source, profile?.id, override, attempt, cols.join(','), live]);
  return { ...state, reload: () => setAttempt((x) => x + 1) };
}

function Stage({ brand, tile, art, rows }: { brand?: BrandDef; tile: SeasonTile; art: BrandArt | null; rows: Row[] }) {
  const decor = useSeasonalOn();
  const frame = art?.seasons[tile.theme]?.find((s) => s.film === tile.art.film) ?? art?.seasons[tile.theme]?.[0];
  const chips = rows.slice(0, 8);
  const go = (r: Row) => setFocus(`ROW-${r.id}-0`);
  if (!brand) {
    return (
      <header className="brand-stage season-stage" data-testid="brand-stage">
        <span className="bs-motif bp-motif" aria-hidden="true" />
        <span className="bs-badge">
          {decor && <SeasonOrnament theme={tile.theme} size={44} />}
          <span className="bs-word brand-lt-jost">{tile.label}</span>
        </span>
        <p className="bs-tag">{tile.live ? 'In season now — only while it lasts' : tile.line}</p>
        {frame && <p className="bs-credit">{frame.film} ({frame.year})</p>}
        <BrandChips rows={chips} go={go} />
      </header>
    );
  }
  return (
    <header className={`brand-stage align-${brand.look.align}`} data-testid="brand-stage">
      <span className="bs-motif bp-motif" aria-hidden="true" />
      <span className="bs-badge">
        <BrandMark brand={brand} image={art?.logos[brand.id]} className="bs-mark" />
      </span>
      <p className="bs-tag">{brand.tagline}</p>
      <BrandChips rows={chips} go={go} />
    </header>
  );
}

function BrandChips({ rows, go }: { rows: Row[]; go: (r: Row) => void }) {
  if (rows.length < 2) return null;
  return (
    <FocusSection focusKey="BRAND-chips" className="bs-chips" row testId="brand-chips">
      {rows.map((r, i) => (
        <Focusable key={r.id} className="chip" focusKey={`BRAND-chip-${i}`} onEnter={() => go(r)} testId={`brand-chip-${r.id}`}>
          {r.title}
        </Focusable>
      ))}
    </FocusSection>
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
  const tile = useMemo(() => seasonTile(at, { kids }), [at, kids]);
  const brand = id === 'season' ? undefined : brandById(id);
  const known = id === 'season' || !!brand;
  const blocked = !!brand && kids && !brand.kids;
  const { data, error, reload } = useBrandPage(known && !blocked ? id : '', tile, brand);
  useEffect(() => focusBackdrop(undefined, true), []);
  useInitialFocus(data ? (data.home.hero.length ? 'HERO-brand-play' : data.home.rows.length ? 'BRAND-chip-0' : 'BRAND-back') : null, [id, data === undefined]);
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
  const rootClass = `brand-page${brand ? ` brand-${brand.id} bm-${brand.look.motif} lt-${brand.look.lettering}` : ` season-page season-${tile.theme}`}`;
  return (
    <div className={rootClass} style={brand ? styleOf(brand) : undefined} data-testid="brand-page" data-brand={id} data-motif={brand?.look.motif ?? 'season'}>
      {!brand && decor && <SeasonalBackdrop theme={tile.theme} />}
      <span className="bp-wash" aria-hidden="true" />
      <span className="bp-motif" aria-hidden="true" />
      {data.home.rows.length ? (
        <CatalogView data={data.home} kicker={brand ? `On ${brand.label}` : tile.label} heroKey="HERO-brand" testId={`brand-${id}`} enter>
          <Stage brand={brand} tile={tile} art={art} rows={data.home.rows} />
        </CatalogView>
      ) : (
        <div className="page" data-testid={`brand-${id}`}>
          <Stage brand={brand} tile={tile} art={art} rows={[]} />
          <p className="svc-unavailable" data-testid="brand-note">{data.note}</p>
          <FocusSection focusKey="BRAND-empty" className="svc-empty-actions" row>
            <Focusable className="btn btn-capsule" focusKey="BRAND-back" onEnter={() => nav(brand ? '/' : '/collections')} testId="brand-back-home">
              {brand ? 'Back to Home' : 'Browse collections'}
            </Focusable>
          </FocusSection>
        </div>
      )}
    </div>
  );
}

