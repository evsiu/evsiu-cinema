import { useParams } from 'react-router-dom';
import { isOnNas } from '../../../shared/filters';
import { useApp, useData } from '../app/context';
import { PosterCard } from '../components/cards';
import { Art, ErrorNote, Spinner } from '../components/ui';
import { FocusSection, useInitialFocus } from '../nav/spatial';
import { lifeLine } from '../../../shared/facts';
import type { PersonCredit } from '../../../shared/types';

export function PersonPage() {
  const { id } = useParams();
  const { source } = useApp();
  const { data: p, error, reload } = useData(() => source.getPerson(id!), [id], `person:${id}`);
  useInitialFocus(p ? (p.credits.some((c) => isOnNas(c.title)) ? 'P-NAS-0' : 'P-OD-0') : null, [p?.id]);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!p) return <Spinner />;
  const onNas = p.credits.filter((c) => isOnNas(c.title));
  const onDemand = p.credits.filter((c) => !isOnNas(c.title));
  return (
    <div className="page person-page" data-testid="person-page">
      <header className="person-head">
        <span className="person-photo xl">
          <Art image={p.photo} alt={p.name} eager fb="person" />
        </span>
        <div>
          <p className="kicker">{p.knownFor === 'Directing' ? 'Director' : 'Actor'}</p>
          <h1 className="person-name">{p.name}</h1>
          {(lifeLine(p) ?? (p.born ? `Born ${p.born}` : undefined)) && <p className="muted" data-testid="person-life">{lifeLine(p) ?? `Born ${p.born}`}</p>}
          {!!p.alsoKnownAs?.length && <p className="muted person-aka">Also known as {p.alsoKnownAs.join(' · ')}</p>}
          <p className="person-bio">{p.bio}</p>
          {(p.imdbId || p.homepage) && (
            <p className="person-links">
              {p.imdbId && <a href={`https://www.imdb.com/name/${p.imdbId}/`} target="_blank" rel="noopener noreferrer">IMDb</a>}
              {p.homepage && <a href={p.homepage} target="_blank" rel="noopener noreferrer">Website</a>}
            </p>
          )}
          <p className="muted">
            {p.credits.length} titles · {onNas.length} on evsiu · {onDemand.length} on demand
          </p>
        </div>
      </header>
      <CreditRow title="On evsiu" credits={onNas} k="P-NAS" />
      <CreditRow title="On demand" credits={onDemand} k="P-OD" />
    </div>
  );
}

function CreditRow({ title, credits, k }: { title: string; credits: PersonCredit[]; k: string }) {
  if (!credits.length) return null;
  return (
    <FocusSection focusKey={k} className="row" row testId={`credits-${k}`}>
      <div className="row-head">
        <h2 className="row-title">
          {title} <span className="count">{credits.length}</span>
        </h2>
      </div>
      <div className="row-track">
        {credits.map((c, i) => (
          <PosterCard key={c.title.id + c.role} t={c.title} focusKey={`${k}-${i}`} caption={`${c.department === 'Directing' ? 'Director' : c.role} · ${c.title.year}`} />
        ))}
      </div>
    </FocusSection>
  );
}
