import { useState } from 'react';
import '../styles/sports.css';
import { useNavigate } from 'react-router-dom';
import type { TitleKind } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { Icon } from '../components/Icon';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { CatalogSkeleton, CatalogView, useSkeleton } from './Home';
import { pageKeys } from '../data/pages';
import { CollectionLanes } from '../components/SeasonalRows';
import { PageFind } from '../components/PageFind';

/** Movies / TV Shows: the merged catalog for one media type, then your NAS. */
export function KindPage({ kind }: { kind: TitleKind }) {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getKindHome(kind), [kind, profile?.id], pageKeys.kind(kind));
  useInitialFocus(data ? `HERO-${kind}-list` : null, [kind, data === undefined]);
  const [find, setFind] = useState('');
  const skel = useSkeleton(!data && !error);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  const label = kind === 'movie' ? 'Movies' : 'TV Shows';
  return (
    <CatalogView data={data} kicker={label} heroKey={`HERO-${kind}`} testId={`page-${kind}`} enter={!skel} tail={<CollectionLanes page={kind} pageRows={data.rows} />}>
      <FocusSection focusKey={`KIND-${kind}-actions`} className="kind-actions sg-seg glass-seg" row>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}`)} testId="browse-all">
          <Icon name="grid" size={18} /> Browse all {label.toLowerCase()}
        </Focusable>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}&where=nas`)}>
          <span className="avail avail-ready">
            <span className="avail-mark" />
          </span>{' '}
          On your NAS
        </Focusable>
        <Focusable className="seg" onEnter={() => nav(`/browse?kind=${kind}&is4k=1`)}>
          4K
        </Focusable>
        <PageFind value={find} onChange={setFind} placeholder={kind === 'movie' ? 'Search movies' : 'Search TV shows'} focusKey={`KIND-${kind}-find`} testId={`kind-${kind}-find`} scope={kind === 'movie' ? 'movie' : 'show'} />
      </FocusSection>
    </CatalogView>
  );
}
