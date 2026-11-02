import { balanceRows, groupFranchises, organizeRows } from '../../../shared/rows';
import { Fragment, useEffect, useRef } from 'react';
import type { HomeData } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { RowView } from '../components/cards';
import { Hero } from '../components/Hero';
import { focusBackdrop } from '../components/PageBackdrop';
import { ErrorNote } from '../components/ui';
import { useInitialFocus } from '../nav/spatial';
import { pageKeys } from '../data/pages';
import { CollectionLanes, SeasonalAmbient } from '../components/SeasonalRows';
import { BrandShelf } from '../components/Brands';

/** Hero + rows + data attribution: Home, Movies, TV Shows and the service pages share it. */
export function CatalogView({ data, kicker, heroKey = 'HERO', testId, onChanged, children, enter = true, slot, slotAt = 2, tail, shelf }: { data: HomeData; kicker?: string; heroKey?: string; testId: string; onChanged?: () => void; children?: React.ReactNode; enter?: boolean; /** rendered before row `slotAt` (Home's seasonal rows) */ slot?: React.ReactNode; slotAt?: number; /** rendered after the rows (lazy collection rows) */ tail?: React.ReactNode; /** rendered above the first row, under the hero (Home's brand shelf) */ shelf?: React.ReactNode }) {
  useEffect(() => focusBackdrop(undefined, true), []);
  return (
    <div className={`page catalog${enter ? '' : ' after-skeleton'}`} data-testid={testId}>
      <Hero items={data.hero} kicker={kicker} focusKey={heroKey} />
      {children}
      <div className="rows">
        {shelf}
        {groupFranchises(organizeRows(balanceRows(data.rows))).map((r, i) => (
          <Fragment key={r.id}>
            {i === slotAt && slot}
            <RowView row={r} index={i} onChanged={onChanged} />
          </Fragment>
        ))}
        {slotAt >= data.rows.length && slot}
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

export function HomePage() {
  const { source, profile, bump } = useApp();
  const { data, error, reload } = useData(() => source.getHome(), [profile?.id], pageKeys.home());
  useInitialFocus(data ? 'HERO-play' : null, [data === undefined]);
  const skel = useSkeleton(!data && !error);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  return <CatalogView data={data} kicker={profile?.isKids ? 'For Kids' : 'Featured'} testId="home" onChanged={bump} enter={!skel} shelf={<BrandShelf />} slot={<SeasonalAmbient />} tail={<CollectionLanes page="home" pageRows={data.rows} />} />;
}
