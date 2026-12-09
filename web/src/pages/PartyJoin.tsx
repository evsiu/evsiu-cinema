import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { decodeInvite, type PartyInvite } from '../../../shared/party';
import { partyHub } from '../party/session';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import '../styles/party.css';

/**
 * A party from another home (/together/join#evsiu-party-1.…): the code stays in the URL fragment, so no server ever sees
 * it. Shows whose party and which title, checks the title is on this server, then joins and opens the player.
 */
export default function PartyJoinPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const [code, setCode] = useState(() => (loc.hash.length > 1 ? loc.hash.slice(1) : sessionStorage.getItem('party.pending') ?? ''));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const inv: PartyInvite | null = code ? decodeInvite(code) : null;
  // handed over by a phone (TV pairing): join straight away
  const go = new URLSearchParams(loc.search).get('go') === '1';
  useEffect(() => {
    if (go && inv && profile) void join();
  }, [go, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (profile) return;
    if (code) sessionStorage.setItem('party.pending', code);
    nav('/profiles?next=/together/join', { replace: true });
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const join = async () => {
    if (!inv || !profile) return;
    setBusy(true);
    setErr('');
    try {
      let t;
      try {
        t = await source.getTitle(inv.t.kind, inv.t.id);
      } catch {
        throw new Error(`${inv.t.name} isn’t on your server. Find it in Search, load it, then open this link again.`);
      }
      let path = `/play/${encodeURIComponent(t.id)}`;
      if (inv.t.kind === 'show' && inv.t.season !== undefined) {
        const ep = t.seasons?.find((x) => x.number === inv.t.season)?.episodes.find((x) => x.number === inv.t.episode);
        if (!ep) throw new Error(`That episode isn’t on your server yet.`);
        path += `?episode=${encodeURIComponent(ep.id)}`;
      }
      await partyHub.join(inv, profile.name);
      sessionStorage.removeItem('party.pending');
      nav(path, { replace: true });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const what = inv ? (inv.t.kind === 'show' && inv.t.season !== undefined ? `${inv.t.name}, S${inv.t.season} E${inv.t.episode}` : inv.t.name) : '';
  return (
    <div className="profiles-page" data-testid="party-join">
      <h1 className="profiles-title">Watch party</h1>
      {inv ? (
        <p className="profiles-empty" data-testid="party-join-what">
          {inv.h}’s party: {what}. You each play it from your own server; only play, pause, seek and chat are shared.
        </p>
      ) : (
        <form className="party-join-form" onSubmit={(e) => e.preventDefault()}>
          <p className="profiles-empty">{code ? 'This party link has expired or isn’t complete. Ask for a new one.' : 'Paste the party link you were sent.'}</p>
          <input value={code} onChange={(e) => setCode(e.target.value.trim())} aria-label="Party link" placeholder="https://…/together/join#evsiu-party-1…" data-testid="party-join-code" />
        </form>
      )}
      {err && <p className="pin-error" data-testid="party-join-error">{err}</p>}
      <FocusSection focusKey="PARTY-join" className="profiles-foot" row>
        {inv && (
          <Focusable className="btn btn-pill" onEnter={() => void join()} testId="party-join-go">
            {busy ? 'Joining…' : 'Join'}
          </Focusable>
        )}
        <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-join-home">
          Not now
        </Focusable>
      </FocusSection>
    </div>
  );
}
