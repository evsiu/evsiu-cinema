// The watch party pages' one look (join, the TV's lobby and code screen, sending to a TV): the film's own backdrop behind,
// darkened, and one clear Liquid Glass card in front with the title's logo (or its name), like the rest of the app.
import { useEffect, useState, type ReactNode } from 'react';
import type { PartyTitle } from '../../../shared/party';
import type { ImageRef } from '../../../shared/types';
import { useApp } from '../app/context';
import { Art } from '../components/art';

export interface PartyArt {
  backdrop?: ImageRef;
  logo?: ImageRef;
}

/** the title's backdrop and logo on this server (nothing when it isn't here: the scene is plain then) */
export function usePartyArt(t: Pick<PartyTitle, 'kind' | 'id'> | null | undefined): PartyArt {
  const { source } = useApp();
  const [art, setArt] = useState<PartyArt>({});
  const key = t ? `${t.kind}:${t.id}` : '';
  useEffect(() => {
    if (!t) return;
    let alive = true;
    source
      .getTitle(t.kind, t.id)
      .then((d) => alive && setArt({ backdrop: d.backdrop, logo: d.logo }))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return art;
}

export function PartyScene({ art, className = '', testId, children }: { art?: PartyArt; className?: string; testId?: string; children: ReactNode }) {
  return (
    <div className={`party-scene ${className}`} data-testid={testId}>
      <div className="party-scene-art" aria-hidden="true">
        {art?.backdrop && <Art image={art.backdrop} eager fb="backdrop" />}
      </div>
      <div className="party-card">{children}</div>
    </div>
  );
}

/** the title: its logo where it has one, else its name; the episode under it */
export function PartyTitleMark({ t, art, small }: { t: PartyTitle; art?: PartyArt; small?: boolean }) {
  const ep = t.kind === 'show' && t.season !== undefined && t.episode !== undefined ? `Season ${t.season}, Episode ${t.episode}` : '';
  return (
    <div className={`party-mark${small ? ' small' : ''}`}>
      {art?.logo ? (
        <h2 className="party-mark-logo">
          <Art image={art.logo} alt={t.name} eager w={600} fb="text" />
        </h2>
      ) : (
        <h2 className="party-mark-name">{t.name}</h2>
      )}
      {ep && <p className="party-mark-ep">{ep}</p>}
    </div>
  );
}
