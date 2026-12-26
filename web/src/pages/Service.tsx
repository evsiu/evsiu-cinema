import { useMemo } from 'react';
import { usePageState } from '../nav/restore';
import { matchesAll, PageFind } from '../components/PageFind';
// A service page (sidebar → Services): that service's hero, its Top 10, what's new on it and its categories —
// everything still playable here through the NAS (Ready / On demand). Plain-text service name, monogram tile, no logos.
import { useNavigate, useParams } from 'react-router-dom';
import { serviceById } from '../../../shared/catalog/services';
import { useApp, useData } from '../app/context';
import { ErrorNote } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { CatalogSkeleton, CatalogView, useSkeleton } from './Home';
import { pageKeys } from '../data/pages';
import { CatalogActions } from '../components/CatalogActions';

export function ServicePageView() {
  const { id = '' } = useParams();
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.getService(id), [id, profile?.id], pageKeys.service(id));
  const svc = serviceById(id);
  useInitialFocus(data ? (data.hero.length ? 'HERO-svc-play' : 'SVC-empty-0') : null, [id, data === undefined]);
  const skel = useSkeleton(!data && !error);
  const [find, setFind] = usePageState('find', '', true);
  // this page's search narrows its own rows (Enter still opens the full Search when nothing here matches)
  const q = find.trim();
  const shown = useMemo(() => (data && q ? { ...data, rows: data.rows.map((r) => ({ ...r, items: r.items.filter((i) => matchesAll(q, i.title.title)) })).filter((r) => r.items.length) } : data), [data, q]);
  const noMatches = !!q && !!shown && shown.rows.length === 0;
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!data) return <CatalogSkeleton />;
  const header = (
    <header className="svc-header" data-testid="service-header">
      <span className="sb-mono big" aria-hidden="true">
        {svc?.mono}
      </span>
      <h1 className="svc-name">{data.service.label}</h1>
      <span className="svc-sub">Popular on {data.service.label} · plays here</span>
      {!data.rows.length && <PageFind value={find} onChange={setFind} placeholder={`Search ${data.service.label}`} focusKey="SVC-find" testId="service-find" global tvOpens="all" />}
    </header>
  );
  if (!data.rows.length) {
    // Kids: no setup offers and no detours to another service's chart — just say so and offer the way back.
    const kids = !!profile?.isKids;
    return (
      <div className="page service-page empty" data-testid="service-page" data-service={id}>
        {header}
        <p className="svc-unavailable" data-testid="service-unavailable">
          {kids ? `Nothing from ${data.service.label} for this profile right now. Everything here is checked against its age rating, so some services stay empty.` : data.unavailable ?? `Nothing from ${data.service.label} right now.`}
        </p>
        {/* not .kind-actions: that one is pulled up over a hero (negative margin) and covered this text when focused */}
        <FocusSection focusKey="SVC-empty" className="svc-empty-actions" row style={{ display: 'flex', flexWrap: 'wrap', gap: '0.8rem', marginTop: '2rem' }}>
          {kids ? (
            <Focusable className="btn btn-capsule" focusKey="SVC-empty-0" onEnter={() => nav('/')} testId="service-back-home">
              Back to Home
            </Focusable>
          ) : (
            <>
              {source.mode === 'mock' && (
                <Focusable className="btn btn-capsule" focusKey="SVC-empty-0" onEnter={() => nav('/settings/demo')} testId="service-connect-tmdb">
                  Connect TMDB in Settings
                </Focusable>
              )}
              <Focusable className="btn btn-pill" focusKey={source.mode === 'mock' ? undefined : 'SVC-empty-0'} onEnter={() => nav('/service/netflix')}>
                See Netflix’s Top 10
              </Focusable>
            </>
          )}
        </FocusSection>
      </div>
    );
  }
  return (
    <div className="service-page" data-testid="service-page" data-service={id}>
      <CatalogView data={shown ?? data} kicker={`On ${data.service.label}`} heroKey="HERO-svc" testId={`service-${id}`} enter={!skel}>
        {header}
        <CatalogActions
          keyBase="SVC"
          browse={`/browse?service=${encodeURIComponent(id)}`}
          browseLabel={`Browse all of ${data.service.label}`}
          testIds={{ browse: 'service-browse-all', lang: 'service-language' }}
          find={{ value: find, onChange: setFind, placeholder: `Search ${data.service.label}`, testId: 'service-find', global: noMatches }}
        />
      </CatalogView>
    </div>
  );
}
