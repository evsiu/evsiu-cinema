// Collection rows on Home / Movies / Shows. They are NOT part of the page snapshot (Home stays as fast as before):
// each row is fetched when it comes within ~1.5 screens of the viewport (GET /api/collections/:id — built on demand
// and cached by the BFF), deduped against everything already on the page (a title in at most 2 rows) and hidden
// below 4 titles. Seasonal collections sit near the top of Home with their ornament, accent and a hub tile; the
// daily rotation (stable per profile and day, America/Phoenix) follows the page's own rows.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Row, TitleKind } from '../../../shared/types';
import { capForPage, rotation, seasonalNow, seasonPriority, themeNow, type CollectionDef } from '../../../shared/catalog/collections';
import { useApp } from '../app/context';
import { RowView, SkeletonTrack } from './cards';
import { Focusable, FocusSection } from '../nav/spatial';
import { SeasonalBackdrop, SeasonOrnament, useCollectionsDate, useSeasonalFilled, useSeasonalOn } from './SeasonalDecor';

const HOME_ROTATION = 6;
const KIND_ROTATION = 20;

/**
 * Per page data: title id → rows it is already in, and each lazy row's capped result — so a row that mounts again
 * (scrolling back, revisiting the page from the cache) gets the same answer instead of being counted twice.
 */
interface PageUses {
  uses: Map<string, number>;
  capped: Map<string, { for: Row; row: Row | null }>;
}
const usesByPage = new WeakMap<Row[], PageUses>();
function usesFor(rows: Row[]): PageUses {
  let m = usesByPage.get(rows);
  if (!m) {
    const uses = new Map<string, number>();
    for (const r of rows) for (const id of new Set(r.items.map((i) => i.title.id))) uses.set(id, (uses.get(id) ?? 0) + 1);
    m = { uses, capped: new Map() };
    usesByPage.set(rows, m);
  }
  return m;
}

function capRow(pageRows: Row[], row: Row): Row | null {
  const page = usesFor(pageRows);
  const hit = page.capped.get(row.id);
  if (hit && hit.for === row) return hit.row;
  const items = capForPage(row.items, page.uses, row.id);
  const out = items ? { ...row, items } : null;
  page.capped.set(row.id, { for: row, row: out });
  return out;
}

/** one fetch per (collection, kind, day, profile) per session; a failed or partial answer is retried next time */
const fetched = new Map<string, Promise<Row | null>>();

function useCollectionRow(def: CollectionDef, kind: TitleKind | undefined, active: boolean): { row: Row | null; done: boolean } {
  const { source, profile } = useApp();
  const { override } = useCollectionsDate();
  const [state, setState] = useState<{ row: Row | null; done: boolean }>({ row: null, done: false });
  useEffect(() => {
    if (!active || !source.getCuratedCollection) return;
    let live = true;
    const key = `${def.id}|${kind ?? ''}|${override ?? ''}|${profile?.id ?? ''}`;
    let p = fetched.get(key);
    if (!p) {
      p = source.getCuratedCollection(def.id, { kind, date: override }).then(
        (r) => {
          if (r.partial || !r.row) fetched.delete(key);
          return r.row;
        },
        () => {
          fetched.delete(key);
          return null;
        },
      );
      fetched.set(key, p);
      // a row is good for 30 minutes (the BFF rebuilds it on that clock): after that the next mount asks again
      setTimeout(() => fetched.get(key) === p && fetched.delete(key), 30 * 60_000);
    }
    void p.then((row) => live && setState({ row, done: true }));
    return () => {
      live = false;
    };
  }, [def.id, kind, active, override, profile?.id, source]);
  return state;
}

/** a lazy collection row: a 1-px sentinel until it nears the viewport, then the row (or nothing) */
function CollectionLane({ def, kind, pageRows, index, eager = false }: { def: CollectionDef; kind?: TitleKind; pageRows: Row[]; index: number; eager?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(eager);
  const decor = useSeasonalOn();
  const { source } = useApp();
  useEffect(() => {
    if (near) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return setNear(true);
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '150% 0px 150% 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  const { row, done } = useCollectionRow(def, kind, near);
  const shown = row ? capRow(pageRows, row) : null;
  const theme = def.theme;
  // round 10: while the lane loads (it is near the viewport), skeleton cards under a skeleton title; a lane that
  // comes back with no titles (or fewer than 4 after dedupe) renders nothing at all — no ornament, no header
  // ...and never for more than a few seconds: a slow or stuck lane must not leave empty card shapes at the bottom of the page
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!near || done) return;
    const t = setTimeout(() => setLate(true), 6000);
    return () => clearTimeout(t);
  }, [near, done]);
  const loading = near && !done && !late && !!source.getCuratedCollection;
  return (
    <div ref={ref} className={`collection-lane${theme ? ` seasonal-row season-${theme}` : ''}${theme && decor ? ' decorated' : ''}`} data-collection={def.id} data-testid={`lane-${def.id}`}>
      {shown && shown.items.length > 0 && (
        <>
          {theme && decor && <SeasonOrnament theme={theme} className="row-ornament" />}
          <RowView row={shown} index={index} />
        </>
      )}
      {loading && (
        <section className="row row-poster row-placeholder lane-loading" aria-busy="true" aria-label={def.title} data-testid={`lane-loading-${def.id}`}>
          <div className="row-head">
            <span className="skeleton sk-rowtitle" />
          </div>
          <SkeletonTrack layout="poster" />
        </section>
      )}
    </div>
  );
}

/** Home: the faint seasonal backdrop only — the season itself is the first tile of the brand shelf (and its page) */
export function SeasonalAmbient() {
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const decor = useSeasonalOn();
  const theme = themeNow(at, { kids: !!profile?.isKids });
  if (!decor || !theme) return null;
  return (
    <section className={`seasonal-section season-${theme} decorated`} data-testid="seasonal-section" data-season={theme}>
      <SeasonalBackdrop theme={theme} />
    </section>
  );
}

/** the rotating collections after a page's own rows: Home ~6 a day, Movies / Shows ~20 (their kind only) */
export function CollectionLanes({ page, pageRows }: { page: 'home' | TitleKind; pageRows: Row[] }) {
  const { profile } = useApp();
  const { at } = useCollectionsDate();
  const nav = useNavigate();
  const kids = !!profile?.isKids;
  const kind = page === 'home' ? undefined : page === 'movie' ? 'movie' : 'tv';
  const picks = rotation(at, { kids, kind, profileId: profile?.id, count: page === 'home' ? HOME_ROTATION : KIND_ROTATION });
  // Movies / Shows also carry the seasonal rows (their kind), after the page rows
  // (a busy week has many occasions live at once: the six that lead — holiday weeks before long seasons — are shown, the rest are in the Seasonal hub)
  const filled = useSeasonalFilled();
  const seasonal = page === 'home' ? [] : [...seasonalNow(at, { kids, kind })].filter((d) => !filled || filled.has(d.id)).sort((a, b) => seasonPriority(b) - seasonPriority(a)).slice(0, 6);
  const all = [...seasonal, ...picks.filter((c) => !seasonal.includes(c))];
  return (
    <div className="collection-lanes" data-testid={`collection-lanes-${page}`}>
      {all.map((c, i) => (
        <CollectionLane key={c.id} def={c} kind={page === 'home' ? undefined : page} pageRows={pageRows} index={pageRows.length + i} />
      ))}
      <FocusSection focusKey={`COLL-more-${page}`} className="collections-more" row>
        <Focusable className="btn btn-pill" focusKey={`COLL-more-${page}-btn`} onEnter={() => nav('/collections')} testId="collections-more">
          All collections ›
        </Focusable>
      </FocusSection>
    </div>
  );
}

