import { withoutRemoved } from '../data/removed';
import { balanceRows, groupFranchises, organizeRows, rowsForDay } from '../../../shared/rows';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { HomeData } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { RowView } from '../components/cards';
import { Hero } from '../components/Hero';
import { focusBackdrop } from '../components/PageBackdrop';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { pageKeys } from '../data/pages';
import { CollectionLanes, SeasonalAmbient } from '../components/SeasonalRows';
import { useCollectionsDate } from '../components/SeasonalDecor';
import { BrandShelf } from '../components/Brands';
import { isLite, markPainted, report } from '../app/diag';
import { fastMode, setFast } from '../app/fast';
import { resolveRowsAhead } from '../data/resolve';

/** Hero + rows + data attribution: Home, Movies, TV Shows and the service pages share it. */
export function CatalogView({ data, kicker, heroKey = 'HERO', testId, onChanged, children, enter = true, slot, slotAt = 2, tail, shelf }: { data: HomeData; kicker?: string; heroKey?: string; testId: string; onChanged?: () => void; children?: React.ReactNode; enter?: boolean; /** rendered before row `slotAt` (Home's seasonal rows) */ slot?: React.ReactNode; slotAt?: number; /** rendered after the rows (lazy collection rows) */ tail?: React.ReactNode; /** rendered above the first row, under the hero (Home's brand shelf) */ shelf?: React.ReactNode }) {
  useEffect(() => focusBackdrop(undefined, true), []);
  // season rows come for the days around the server's; this viewer sees the ones in season on their own calendar day
  const { override: day } = useCollectionsDate();
  const rows = rowsForDay(data.rows, day);
  return (
    <div className={`page catalog${enter ? '' : ' after-skeleton'}`} data-testid={testId}>
      <Hero items={data.hero} kicker={kicker} focusKey={heroKey} />
      {children}
      <div className="rows">
        {shelf}
        {groupFranchises(organizeRows(balanceRows(withoutRemoved(rows)))).map((r, i) => (
          <Fragment key={r.id}>
            {i === slotAt && slot}
            <RowView row={r} index={i} onChanged={onChanged} underHero={data.hero.length > 0} />
          </Fragment>
        ))}
        {slotAt >= rows.length && slot}
        {tail}
      </div>
      {data.attribution?.length ? (
        <footer className="attribution" data-testid="attribution">
          {data.attribution.map((a) => (
            <p key={a}>{a}</p>
          ))}
        </footer>
      ) : null}
    </div>
  );
}

/**
 * Round 9: what a catalog page shows on its very first visit while the rows load (later visits render from the page
 * cache at once): the hero's dark field + scrims and two rows of poster-shaped blocks at their final sizes and places,
 * in place of a spinner on an empty page. The page then fades in over it (no second page-push).
 */
export function CatalogSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="page catalog catalog-skeleton" aria-busy="true" aria-label="Loading" data-testid="catalog-skeleton">
      <section className="hero" aria-hidden="true">
        <div className="hero-art">
          <div className="scrim-left" />
          <div className="scrim-bottom" />
        </div>
        <div className="hero-content">
          <span className="skeleton sk-title" />
          <span className="skeleton sk-line" />
          <div className="hero-actions">
            <span className="btn btn-capsule skeleton-btn" />
          </div>
        </div>
      </section>
      <div className="rows" aria-hidden="true">
        {Array.from({ length: rows }, (_, i) => (
          <section key={i} className="row row-poster">
            <div className="row-head">
              <span className="skeleton sk-rowtitle" />
            </div>
            <div className="row-track">
              {Array.from({ length: 9 }, (_, j) => (
                <div key={j} className="card poster-card">
                  <div className="card-art poster skeleton" />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/** true once this page instance has shown its skeleton: the content then fades in instead of pushing in again */
export function useSkeleton(showing: boolean): boolean {
  const shown = useRef(false);
  if (showing) shown.current = true;
  return shown.current;
}

/** mounts its content after first paint, in stages (rAF, then idle), behind a fixed-height box so nothing shifts; never omits it */
function Staged({ stage, h, id, children }: { stage: number; h: string; id?: string; children: ReactNode }) {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let t = 0, r1 = 0, r2 = 0;
    const go = () => setOn(true);
    r1 = requestAnimationFrame(() => { r2 = requestAnimationFrame(() => { t = window.setTimeout(go, stage * 120); }); });
    return () => { cancelAnimationFrame(r1); cancelAnimationFrame(r2); clearTimeout(t); };
  }, [stage]);
  return on ? <>{children}</> : <div id={id} aria-hidden="true" style={{ minHeight: h }} />;
}

/** the "taking longer than usual" state: its two actions are D-pad targets (they were plain buttons, so on a Fire Stick, the device most likely to
 * get here, a remote could not press them) and the first takes focus when they appear */
function SlowActions({ reload }: { reload: () => void }) {
  useInitialFocus('HOME-slow-retry', []);
  return (
    <div className="boot-slow" role="status" data-testid="home-slow">
      <p>Taking longer than usual…</p>
      <FocusSection focusKey="HOME-slow" row style={{ display: 'contents' }}>
        <Focusable className="btn btn-capsule" focusKey="HOME-slow-retry" onEnter={reload} testId="home-slow-retry">Try again</Focusable>
        {!fastMode() && <Focusable className="btn btn-capsule" focusKey="HOME-slow-fast" onEnter={() => { setFast(true); location.reload(); }} testId="home-slow-fast">Turn on Fast mode</Focusable>}
      </FocusSection>
    </div>
  );
}

export function HomePage() {
  const { source, profile, bump } = useApp();
  const { data, error, reload } = useData(() => source.getHome(), [profile?.id], pageKeys.home());
  useInitialFocus(data ? 'HERO-play' : null, [data === undefined]);
  const skel = useSkeleton(!data && !error);
  const [slow, setSlow] = useState(false);
  const lite = isLite();
  // a launch is "painted" once the real page has had two frames; if the data is there but the page is not, say so
  useEffect(() => {
    if (!data) return;
    let a = 0, b = 0;
    a = requestAnimationFrame(() => { b = requestAnimationFrame(() => markPainted('home')); });
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, [!!data]); // eslint-disable-line react-hooks/exhaustive-deps
  // resolve-ahead: the first Up Next / Continue / My List cards that are not on the NAS get their release found and verified now (nothing is fetched)
  useEffect(() => {
    if (!data) return;
    const id = setTimeout(() => resolveRowsAhead(source, data.rows), 1500);
    return () => clearTimeout(id);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  // still a skeleton after 15 s: tell the server why (data in hand or not) and offer the lighter page
  useEffect(() => {
    if (data || error) { setSlow(false); return; }
    const id = setTimeout(() => { setSlow(true); report('boot:home-slow', { lite, fast: fastMode() }); }, 15_000);
    return () => clearTimeout(id);
  }, [!!data, !!error]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) {
    return (
      <>
        <CatalogSkeleton />
        {slow && <SlowActions reload={reload} />}
      </>
    );
  }
  return <CatalogView data={data} kicker={profile?.isKids ? 'For Kids' : 'Featured'} testId="home" onChanged={bump} enter={!skel} shelf={<Staged stage={0} h="9rem" id="brand-shelf-stage"><BrandShelf /></Staged>} slot={<Staged stage={1} h="0"><SeasonalAmbient /></Staged>} tail={<Staged stage={2} h="24rem" id="lanes-stage"><CollectionLanes page="home" pageRows={data.rows} /></Staged>} />;
}
