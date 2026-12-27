// Its own part of the app: only a watch-party link opens it, and the first download has no room for it.
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useApp } from '../app/context';
import { ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection } from '../nav/spatial';
import { PartyEnded } from '../party/PartyEnded';

/**
 * A watch-party link (/party/<ticket>): sign in first if needed, then open the party's play page, which joins the group.
 * The ticket is signed and expires (server/src/security/guest.ts); a guest's own profile is enough to use it.
 */
export function PartyPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { ticket = '' } = useParams();
  const [err, setErr] = useState<Error | null>(null);
  useEffect(() => {
    if (!profile) {
      nav(`/profiles?next=${encodeURIComponent(`/party/${ticket}`)}`, { replace: true });
      return;
    }
    const wt = source.watchTogether();
    if (!wt.openParty) return setErr(new Error('Watch parties aren’t available here.'));
    let on = true;
    void wt
      .openParty(ticket)
      .then(({ groupId, path }) => on && nav(`${path}${path.includes('?') ? '&' : '?'}party=${encodeURIComponent(groupId)}`, { replace: true }))
      .catch((e: Error) => on && setErr(e));
    return () => void (on = false);
  }, [profile?.id, ticket]); // eslint-disable-line react-hooks/exhaustive-deps
  const gone = err as (Error & { status?: number; play?: string }) | null;
  if (gone?.status === 410) return <PartyEnded play={gone.play} />;
  return (
    <div className="profiles-page" data-testid="party-page">
      <h1 className="profiles-title">Watch party</h1>
      {err ? <ErrorNote error={err} /> : <Spinner label="Joining the watch party" />}
      {err && (
        <FocusSection focusKey="PARTY-foot" className="profiles-foot" row>
          <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-home">
            Go home
          </Focusable>
        </FocusSection>
      )}
    </div>
  );
}
