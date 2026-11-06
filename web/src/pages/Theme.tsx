// A theme / holiday landing page: everything in the library plus everything obtainable for the theme, with filters and sort.
import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApp } from '../app/context';
import { Spinner, StateScene } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { FilterBar, NO_FILTERS, ResultsList, ThemeChips, toQuery, usePagedSearch, type Filters } from './SearchMore';
import '../styles/search-more.css';

export default function ThemePage() {
  const { id = '' } = useParams();
  const { source } = useApp();
  const [f, setF] = useState<Filters>(NO_FILTERS);
  const query = useMemo(() => toQuery('', { ...f, kind: f.kind === 'people' ? 'all' : f.kind }, { theme: id }), [f, id]);
  const st = usePagedSearch(source, query, { theme: true, debounce: 0 });
  useInitialFocus('THF-kind-all', []);
  const th = st.pg?.theme;
  return (
    <div className="page theme-page" data-testid="theme-page">
      <div className="sm-head">
        <h1 className="page-title" data-testid="theme-title">{th?.label ?? id.replace(/-/g, ' ')}</h1>
        {th?.blurb && <p className="sm-blurb">{th.blurb}</p>}
      </div>
      <FilterBar f={f} set={setF} page={st.pg} prefix="THF" />
      {st.failed && (
        <FocusSection focusKey="THEME-ERR" className="search-error" row testId="theme-error">
          <p className="empty" role="alert">{st.failed}</p>
          <Focusable className="btn btn-pill" focusKey="THEME-retry" onEnter={st.retry} testId="theme-retry">Retry</Focusable>
        </FocusSection>
      )}
      {st.loading && !st.pg && !st.failed && <Spinner />}
      <ResultsList st={st} prefix="TH" storeKey={`theme:${id}:${JSON.stringify(f)}`} />
      {st.pg && st.items.length === 0 && !st.loading && (
        <div className="search-none" data-testid="theme-none">
          <StateScene kind="search" />
          <h2 className="state-title">Nothing here yet</h2>
          <p className="state-body">Try another filter or theme.</p>
        </div>
      )}
      <ThemeChips title="Related themes" themes={st.pg?.related} focusKey="THEME-REL" testId="theme-related" />
    </div>
  );
}
