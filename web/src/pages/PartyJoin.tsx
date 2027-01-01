import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { decodeInvite, type PartyInvite } from '../../../shared/party';
import { linkCodeOf, partyTicketOf } from '../../../shared/partyLink';
import { openShortLink, partyHub, partyRelay } from '../party/session';
import type { Episode } from '../../../shared/types';
import { everyEpisode, withSpecials } from '../data/specials';
import { useApp } from '../app/context';
import { isTvClient } from '../art/loader';
import { Focusable, FocusSection, setFocus } from '../nav/spatial';
import { PartyEnded } from '../party/PartyEnded';
import { PartyScene, PartyTitleMark, usePartyArt } from '../party/PartyScene';
import '../styles/party.css';

const NOT_A_LINK = 'That isn’t a complete party link. Copy the whole link and paste it again.';

/**
 * A party link of either kind: one on this server (/party/<ticket>), or one from another home (/together/join#evsiu-party-1.…): the code stays in the URL fragment, so no server ever sees
 * it. Shows whose party and which title, checks the title is on this server, then joins and opens the player.
 */
export default function PartyJoinPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const [code, setCode] = useState(() => (loc.hash.length > 1 ? loc.hash.slice(1) : sessionStorage.getItem('party.pending') ?? ''));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  // a short link (pasted, or /together/join#<code>): its invite comes from the relay, sealed under the link's code
  const short = code ? linkCodeOf(code) : null;
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    if (!short) return;
    let alive = true;
    setOpening(true);
    void openShortLink(short).then((long) => {
      if (!alive) return;
      setOpening(false);
      if (long) setCode(long);
      else setEnded({});
    });
    return () => void (alive = false);
  }, [short]);
  // the other kind of link: a party on this very server (/party/<ticket>). The server checks it as soon as it is pasted
  const ticket = code && !short ? partyTicketOf(code) : null;
  const [ended, setEnded] = useState<{ play?: string } | null>(null);
  const [here, setHere] = useState<string | null>(null);
  useEffect(() => {
    setHere(null);
    if (!ticket || !profile) return;
    const wt = source.watchTogether();
    if (!wt.openParty) return setErr('Watch parties aren’t available here.');
    let alive = true;
    setOpening(true);
    wt.openParty(ticket)
      .then(
        ({ groupId, path }) => alive && setHere(`${path}${path.includes('?') ? '&' : '?'}party=${encodeURIComponent(groupId)}`),
        (e: Error & { status?: number; play?: string }) => alive && (e.status === 410 ? setEnded({ play: e.play }) : setErr(e.message || 'That didn’t work. Try again.')),
      )
      .finally(() => alive && setOpening(false));
    return () => void (alive = false);
  }, [ticket, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const inv: PartyInvite | null = code && !short ? decodeInvite(code) : null;
  const art = usePartyArt(inv?.t);
  // handed over by a phone (TV pairing): join straight away
  const qs = new URLSearchParams(loc.search);
  const go = qs.get('go') === '1';
  // scanned from a TV's party screen: this phone is the TV's remote and chat (it plays nothing)
  const asRemote = qs.get('remote') === '1';
  // the party's relay must be the one this server allows (its CSP): otherwise say so, and an admin can switch to it
  const [relay, setRelay] = useState<string | null | undefined>(undefined);
  useEffect(() => void partyRelay().then(setRelay, () => setRelay(null)), []);
  const relayHost = (u: string) => {
    try {
      return new URL(u).host;
    } catch {
      return '';
    }
  };
  const relayOff = !!inv && relay !== undefined && (!relay || relayHost(relay) !== relayHost(inv.r));
  // is this party already yours? In it on this page already ('tab'), in it in another tab of this browser ('other'), or
  // started by this same profile on another screen ('own': this screen can only be its chat and remote, never a second
  // you in the party). A TV handed the party by its phone (go=1) is the screen it was meant for: never asked
  const [mine, setMine] = useState<'tab' | 'other' | 'own' | null | undefined>(undefined);
  const room = inv?.i ?? '';
  useEffect(() => {
    if (!room || !inv || !profile) return setMine(null);
    let alive = true;
    void (async () => {
      if (partyHub.current.invite?.i === room && partyHub.current.status !== 'off') return alive && setMine('tab');
      if (await partyHub.otherTabIn(room)) return alive && setMine('other');
      if (!go && (await partyHub.isOwn(inv, profile.id))) return alive && setMine('own');
      if (alive) setMine(null);
    })();
    return () => void (alive = false);
  }, [room, profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [switching, setSwitching] = useState(false);
  const api = source as unknown as { setupSave?: (v: Record<string, string | null>) => Promise<unknown>; setupRestart?: () => Promise<unknown>; setupView?: () => Promise<unknown> };
  const useTheirRelay = async () => {
    if (!inv || !api.setupSave || !api.setupRestart || !api.setupView) return;
    setSwitching(true);
    setErr('');
    try {
      sessionStorage.setItem('party.pending', code);
      await api.setupSave({ PARTY_RELAY_URL: inv.r });
      await api.setupRestart();
      // the server comes back by itself; this page reloads (same link) once it answers again
      const t0 = Date.now();
      const wait = () => setTimeout(() => void api.setupView!().then(() => location.reload(), () => (Date.now() - t0 < 120_000 ? wait() : setSwitching(false))), 3000);
      wait();
    } catch (e) {
      setSwitching(false);
      setErr((e as Error).message);
    }
  };
  useEffect(() => {
    if (go && inv && profile && mine !== undefined) void join();
  }, [go, profile?.id, mine === undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (profile) return;
    if (code) sessionStorage.setItem('party.pending', code);
    nav(`/profiles?next=${encodeURIComponent(`/together/join${asRemote ? '?remote=1' : ''}`)}`, { replace: true });
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const join = async (remote = false) => {
    if (!inv || !profile) return;
    setBusy(true);
    setErr('');
    try {
      if (remote) {
        await partyHub.join(inv, profile.name, { remote: true });
        sessionStorage.removeItem('party.pending');
        nav('/together/remote', { replace: true });
        return;
      }
      let t;
      try {
        t = await source.getTitle(inv.t.kind, inv.t.id);
      } catch {
        throw new Error(`${inv.t.name} isn’t on your server. Find it in Search, load it, then open this link again.`);
      }
      let path = `/play/${encodeURIComponent(t.id)}`;
      if (inv.t.kind === 'show' && inv.t.season !== undefined) {
        const at = (e: Episode) => e.season === inv.t.season && e.number === inv.t.episode;
        const ep = everyEpisode(await withSpecials(source, t, at)).find(at);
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
  const submit = () => {
    if (here) {
      sessionStorage.removeItem('party.pending');
      return nav(here, { replace: true });
    }
    if (!opening) setErr(code ? NOT_A_LINK : 'Paste the party link you were sent.');
  };
  if (ended) return <PartyEnded play={ended.play} onRetype={() => (setEnded(null), setCode(''), sessionStorage.removeItem('party.pending'), setTimeout(() => setFocus('PARTY-code'), 0))} />;
  const what = inv ? (inv.t.kind === 'show' && inv.t.season !== undefined ? `${inv.t.name}, S${inv.t.season} E${inv.t.episode}` : inv.t.name) : '';
  return (
    <PartyScene art={art} className="party-join" testId="party-join">
      {inv ? (
        <>
          <p className="party-eyebrow" data-testid="party-join-what">
            {`${inv.h}’s watch party`}
            <span className="party-sr">{`: ${what}`}</span>
          </p>
          <PartyTitleMark t={inv.t} art={art} />
        </>
      ) : (
        <form className="party-join-form" onSubmit={(e) => (e.preventDefault(), submit())}>
          <p className="party-eyebrow">Join a watch party</p>
          <p className="party-lead">{opening ? 'Checking the party link…' : here ? 'The party is on. Join when you’re ready.' : short || err ? '' : code && !ticket ? NOT_A_LINK : 'Paste the party link you were sent.'}</p>
          <Focusable as="div" focusKey="PARTY-code" onEnter={() => (document.querySelector('.party-join-form input') as HTMLElement | null)?.focus()} className="party-code-box" label="Party link" testId="party-join-box">
            <input value={code} onChange={(e) => (setErr(''), setCode(e.target.value.trim()))} aria-label="Party link" placeholder="https://party…/Ab3dE9xYz12Q" data-testid="party-join-code" />
          </Focusable>
        </form>
      )}
      {relayOff && (
        <p className="party-lead" data-testid="party-join-relay">
          {relay ? `This party uses a different relay (${relayHost(inv!.r)}) than your server. ` : 'Your server isn’t set up for watch parties yet. '}
          {profile?.isAdmin && api.setupSave ? 'You can switch your server to it; it restarts in a few seconds.' : 'Ask whoever runs your server to switch it to this party’s relay.'}
        </p>
      )}
      {inv && mine === 'tab' && (
        <p className="party-lead" data-testid="party-join-mine">
          You’re already in this party.
        </p>
      )}
      {inv && mine === 'other' && (
        <p className="party-lead" data-testid="party-join-mine">
          This party is open in another tab. Move it here to carry on in this one.
        </p>
      )}
      {inv && mine === 'own' && (
        <p className="party-lead" data-testid="party-join-mine">
          {asRemote ? 'Your party: this screen becomes its remote and chat.' : 'This is your own party, playing on another screen. This one can be its chat and remote.'}
        </p>
      )}
      {err && <p className="party-error" data-testid="party-join-error">{err}</p>}
      <FocusSection focusKey="PARTY-join" className="party-actions" row>
        {!inv && (
          <Focusable className="btn btn-pill" focusKey="PARTY-join-submit" onEnter={submit} testId="party-join-submit">
            {opening ? 'Checking…' : 'Join'}
          </Focusable>
        )}
        {inv && relayOff && profile?.isAdmin && api.setupSave && (
          <Focusable className="btn btn-pill" onEnter={() => void useTheirRelay()} testId="party-join-userelay">
            {switching ? 'Restarting…' : 'Use this relay'}
          </Focusable>
        )}
        {/* already in it here: back to it, as whatever this page was (screen or remote) */}
        {inv && !relayOff && mine === 'tab' && (
          <Focusable className="btn btn-pill" onEnter={() => void join(partyHub.current.remote)} testId="party-join-back">
            Back to the party
          </Focusable>
        )}
        {inv && !relayOff && mine === 'other' && (
          <Focusable className="btn btn-pill" onEnter={() => (partyHub.takeFromOtherTab(inv.i), setMine(null))} testId="party-join-move">
            Move it here
          </Focusable>
        )}
        {/* your own party from another screen: chat and remote only */}
        {inv && !relayOff && mine === 'own' && (
          <Focusable className="btn btn-pill" onEnter={() => void join(true)} testId="party-join-go">
            {busy ? 'Joining…' : 'Chat and remote'}
          </Focusable>
        )}
        {/* a TV plays it; a phone or computer either plays it too, or is the chat and remote for a TV in the room */}
        {inv && !relayOff && mine === null && (
          <Focusable className="btn btn-pill" onEnter={() => void join(asRemote)} testId="party-join-go">
            {busy ? 'Joining…' : asRemote ? 'Chat and remote' : 'Watch here'}
          </Focusable>
        )}
        {inv && !relayOff && mine === null && !isTvClient() && (
          <Focusable className="btn btn-pill" onEnter={() => void join(!asRemote)} testId="party-join-other">
            {asRemote ? 'Watch here' : 'Just chat'}
          </Focusable>
        )}
        <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-join-home">
          Not now
        </Focusable>
      </FocusSection>
    </PartyScene>
  );
}
