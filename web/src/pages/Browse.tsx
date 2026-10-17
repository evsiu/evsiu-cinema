import { useSearchParams } from 'react-router-dom';
import { GENRES } from '../../../shared/genres';
import type { BrowseFilters } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { GenreTile, TitleGrid } from '../components/cards';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';

type Opt = { v: string; label: string };
const FILTERS: { key: keyof BrowseFilters | 'is4k'; label: string; opts: Opt[] }[] = [
  { key: 'kind', label: 'Type', opts: [{ v: 'all', label: 'All' }, { v: 'movie', label: 'Movies' }, { v: 'show', label: 'Shows' }] },
  { key: 'genre', label: 'Genre', opts: [{ v: '', label: 'Any' }, ...GENRES.map((g) => ({ v: g.id, label: g.name }))] },
  { key: 'decade', label: 'Decade', opts: [{ v: '', label: 'Any' }, ...[2020, 2010, 2000, 1990, 1980].map((d) => ({ v: String(d), label: `${d}s` }))] },
  { key: 'minScore', label: 'Rating', opts: [{ v: '', label: 'Any' }, { v: '6', label: '6+' }, { v: '7', label: '7+' }, { v: '8', label: '8+' }] },
  { key: 'maxRuntime', label: 'Runtime', opts: [{ v: '', label: 'Any' }, { v: '90', label: 'Under 90 min' }, { v: '120', label: 'Under 2 h' }] },
  { key: 'is4k', label: 'Quality', opts: [{ v: '', label: 'Any' }, { v: '1', label: '4K' }] },
  { key: 'language', label: 'Language', opts: [{ v: '', label: 'Any' }, { v: 'en', label: 'English' }, { v: 'ja', label: 'Japanese' }] },
  { key: 'where', label: 'Where', opts: [{ v: 'all', label: 'Everywhere' }, { v: 'nas', label: 'On your NAS' }, { v: 'ondemand', label: 'On demand' }] },
  { key: 'sort', label: 'Sort', opts: [{ v: 'popular', label: 'Popular' }, { v: 'newest', label: 'Newest' }, { v: 'oldest', label: 'Oldest' }, { v: 'score', label: 'Top rated' }, { v: 'az', label: 'A–Z' }, { v: 'added', label: 'Recently added' }] },
];

export function parseFilters(p: URLSearchParams): BrowseFilters {
  const num = (k: string) => (p.get(k) ? Number(p.get(k)) : undefined);
  return {
    kind: (p.get('kind') as BrowseFilters['kind']) ?? 'all',
    genre: p.get('genre') ?? undefined,
    decade: num('decade'),
    minScore: num('minScore'),
    maxRuntime: num('maxRuntime'),
    is4k: p.get('is4k') === '1' || undefined,
    language: p.get('language') ?? undefined,
    where: (p.get('where') as BrowseFilters['where']) ?? 'all',
    sort: (p.get('sort') as BrowseFilters['sort']) ?? 'popular',
  };
}

export function BrowsePage() {
  const { source, profile } = useApp();
  const [params, setParams] = useSearchParams();
  const f = parseFilters(params);
  const key = params.toString();
  const { data } = useData(() => source.browse(f), [key, profile?.id]);
  useInitialFocus('FILTER-kind', []);
  const current = (k: string) => params.get(k) ?? FILTERS.find((x) => x.key === k)!.opts[0].v;
  const cycle = (k: string, dir = 1) => {
    const def = FILTERS.find((x) => x.key === k)!;
    const i = def.opts.findIndex((o) => o.v === current(k));
    const next = def.opts[(i + dir + def.opts.length) % def.opts.length];
    const p = new URLSearchParams(params);
    if (next.v === def.opts[0].v) p.delete(k);
    else p.set(k, next.v);
    setParams(p, { replace: true });
  };
  const active = FILTERS.filter((x) => params.get(x.key)).length;
  return (
    <div className="page browse-page" data-testid="browse-page">
      <h1 className="page-title">Browse</h1>
      <FocusSection focusKey="CATS" className="row" row>
        <div className="row-head">
          <h2 className="row-title">Categories</h2>
        </div>
        <div className="row-track">
          {GENRES.filter((g) => g.id !== 'sports').map((g, i) => (
            <GenreTile key={g.id} g={g} focusKey={`CAT-${i}`} />
          ))}
        </div>
      </FocusSection>
      <FocusSection focusKey="FILTERS" className="filter-bar" row testId="filter-bar">
        <Icon name="filter" size={20} />
        {FILTERS.map((x) => {
          const val = x.opts.find((o) => o.v === current(x.key))!;
          const on = !!params.get(x.key);
          return (
            <Focusable
              key={x.key}
              focusKey={`FILTER-${x.key}`}
              className={`chip filter-chip${on ? ' active' : ''}`}
              onEnter={() => cycle(x.key)}
              label={`${x.label}: ${val.label}. Press to change`}
              testId={`filter-${x.key}`}
            >
              <span className="muted">{x.label}</span> {val.label}
              <Icon name="chevronDown" size={14} />
            </Focusable>
          );
        })}
        {active > 0 && (
          <Focusable className="chip" onEnter={() => setParams({}, { replace: true })} testId="filter-reset">
            Reset
          </Focusable>
        )}
      </FocusSection>
      <p className="result-count" data-testid="result-count">
        {data ? `${data.total} titles` : ' '}
      </p>
      {data ? <TitleGrid items={data.items} focusPrefix="BROWSE" empty="No titles match these filters." /> : <Spinner />}
    </div>
  );
}
