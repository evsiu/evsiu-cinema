import { useEffect } from 'react';
import type { HomeData } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { RowView } from '../components/cards';
import { Hero } from '../components/Hero';
import { focusBackdrop } from '../components/PageBackdrop';
import { ErrorNote, Spinner } from '../components/ui';
import { useInitialFocus } from '../nav/spatial';

/** Hero + rows + data attribution: Home, Movies, TV Shows and the service pages share it. */
export function CatalogView({ data, kicker, heroKey = 'HERO', testId, onChanged, children }: { data: HomeData; kicker?: string; heroKey?: string; testId: string; onChanged?: () => void; children?: React.ReactNode }) {
  useEffect(() => focusBackdrop(undefined, true), []);
  return (
    <div className="page catalog" data-testid={testId}>
      <Hero items={data.hero} kicker={kicker} focusKey={heroKey} />
      {children}
      <div className="rows">
        {data.rows.map((r, i) => (
          <RowView key={r.id} row={r} index={i} onChanged={onChanged} />
        ))}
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

export function HomePage() {
  const { source, profile, bump } = useApp();
  const { data, error, reload } = useData(() => source.getHome(), [profile?.id]);
  useInitialFocus(data ? 'HERO-play' : null, [data === undefined]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <Spinner />;
  return <CatalogView data={data} kicker={profile?.isKids ? 'For Kids' : 'Featured'} testId="home" onChanged={bump} />;
}
