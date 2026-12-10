// Watch party on a TV without typing on the remote (server/src/party/pairing.ts):
//   /together/tv       the TV shows a 6-letter code and a QR code; when a phone sends a party to it, it joins
//   /together/pair     the phone: pick the TV (or type / scan its code) and send the party it's in, or a pasted link
//   /together/remote   the phone as the TV's remote and chat keyboard (a party member that plays nothing)
import { API } from '../../../shared/api';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { decodeInvite } from '../../../shared/party';
import { useApp } from '../app/context';
import { Focusable, FocusSection } from '../nav/spatial';
import { PartyChat, usePartyView } from '../party/PartyChat';
import { partyHub } from '../party/session';
import '../styles/party.css';

const POLL_MS = 2000;
const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

export function TvPartyPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const tg = source.watchTogether();
  const [code, setCode] = useState<string | null>(null);
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!profile) {
      nav('/profiles?next=/together/tv', { replace: true });
      return;
    }
    if (!tg.tv) return setErr('This server can’t pair TVs yet.');
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expires = 0;
    const open = async () => {
      try {
        const r = await tg.tv!<{ code: string; expiresAt: number }>(API.partyTv, { name: `${profile.name} · TV` });
        if (!alive) return;
        expires = r.expiresAt;
        setCode(r.code);
        setErr('');
        setQr(await QRCode.toDataURL(`${location.origin}/together/pair?c=${r.code}`, { margin: 1, width: 360 }));
        poll(r.code);
      } catch (e) {
        if (!alive) return;
        setErr((e as Error).message);
        timer = setTimeout(() => void open(), 10_000);
      }
    };
    const poll = (c: string) => {
      timer = setTimeout(async () => {
        if (!alive) return;
        if (Date.now() > expires - 5000) return void open();
        try {
          const r = await tg.tv!<{ invite: string | null }>(`${API.partyTv}/${encodeURIComponent(c)}`);
          if (!alive) return;
          if (r.invite) {
            sessionStorage.setItem('party.pending', r.invite);
            nav('/together/join?go=1', { replace: true });
            return;
          }
        } catch {
          return void open();
        }
        poll(c);
      }, POLL_MS);
    };
    void open();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="profiles-page party-tv" data-testid="party-tv">
      <h1 className="profiles-title">Join a party on this TV</h1>
      {code ? (
        <div className="party-tv-pair">
          {qr && <img className="party-tv-qr" src={qr} alt="" width={240} height={240} />}
          <div>
            <p className="party-tv-code" data-testid="party-tv-code">
              {code}
            </p>
            <p className="profiles-empty">Scan this with your phone, or open evsiu Media on it and choose Watch on TV. Your phone then works as the remote and chat.</p>
          </div>
        </div>
      ) : (
        !err && <p className="profiles-empty">Getting a code…</p>
      )}
      {err && <p className="pin-error">{err}</p>}
      <FocusSection focusKey="PARTY-tv" className="profiles-foot" row>
        <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-tv-back">
          Not now
        </Focusable>
      </FocusSection>
    </div>
  );
}

export function PartyPairPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const tg = source.watchTogether();
  const view = usePartyView();
  const [code, setCode] = useState(() => (new URLSearchParams(loc.search).get('c') ?? '').toUpperCase());
  const [link, setLink] = useState('');
  const [tvs, setTvs] = useState<{ code: string; name: string }[]>([]);
  const [err, setErr] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    if (!profile) nav(`/profiles?next=${encodeURIComponent(`/together/pair${/^[A-Z]{6}$/.test(code) ? `?c=${code}` : ''}`)}`, { replace: true });
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!profile || !tg.tv || sent) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const l = (await tg.tv!<{ tvs: { code: string; name: string; ageSec: number }[] }>(API.partyTvs)).tvs;
        if (alive) setTvs(l);
      } catch {
        /* keep the last list */
      }
      if (alive) timer = setTimeout(() => void load(), 3000);
    };
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [profile?.id, sent]); // eslint-disable-line react-hooks/exhaustive-deps
  // the party this phone is in (as a viewer) goes by default; otherwise a pasted link
  const invite = view.code && !view.remote ? view.code : link.trim().replace(/^.*#/, '');
  const inv = invite ? decodeInvite(invite) : null;
  const send = async (to: string) => {
    setErr('');
    if (!inv) return setErr('Paste a party link first, or start a party on another screen.');
    try {
      await tg.tv!(`${API.partyTv}/${encodeURIComponent(to)}`, { invite });
      setSent(invite);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const beRemote = async () => {
    const i = sent ? decodeInvite(sent) : null;
    if (!i || !profile) return;
    try {
      await partyHub.join(i, profile.name, { remote: true });
      nav('/together/remote', { replace: true });
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  if (sent)
    return (
      <div className="profiles-page" data-testid="party-pair">
        <h1 className="profiles-title">Sent to the TV</h1>
        <p className="profiles-empty" data-testid="party-pair-sent">
          The TV is joining {inv?.t.name ?? 'the party'}. Use this phone as its remote and chat?
        </p>
        {err && <p className="pin-error">{err}</p>}
        <div className="profiles-foot">
          <button type="button" className="btn btn-pill" onClick={() => void beRemote()} data-testid="party-pair-remote">
            Use as remote
          </button>
          <button type="button" className="btn btn-pill" onClick={() => nav('/')}>
            Done
          </button>
        </div>
      </div>
    );
  return (
    <div className="profiles-page" data-testid="party-pair">
      <h1 className="profiles-title">Watch on TV</h1>
      {view.code && !view.remote ? (
        <p className="profiles-empty">Sends the party you’re in: {view.invite?.t.name}.</p>
      ) : (
        <form className="party-join-form" onSubmit={(e) => e.preventDefault()}>
          <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="Party link" placeholder="Paste the party link" data-testid="party-pair-link" />
        </form>
      )}
      {tvs.length > 0 && (
        <div className="profiles-foot party-pair-tvs">
          {tvs.map((t) => (
            <button key={t.code} type="button" className="btn btn-pill" onClick={() => void send(t.code)} data-testid="party-pair-tv">
              {t.name}
            </button>
          ))}
        </div>
      )}
      <form
        className="party-join-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(code);
        }}
      >
        <p className="profiles-empty">{tvs.length ? 'Or enter the code the TV shows' : 'Enter the code the TV shows (Join a party on the TV)'}</p>
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6))} aria-label="TV code" placeholder="ABCDEF" autoCapitalize="characters" data-testid="party-pair-code" />
        <button type="submit" className="btn btn-pill" disabled={code.length !== 6} data-testid="party-pair-send">
          Send to TV
        </button>
      </form>
      {err && (
        <p className="pin-error" data-testid="party-pair-error">
          {err}
        </p>
      )}
    </div>
  );
}

export function PartyRemotePage() {
  const nav = useNavigate();
  const view = usePartyView();
  const [, tick] = useState(0);
  const [chat, setChat] = useState(true);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => {
    timer.current = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer.current);
  }, []);
  if (view.status === 'off' || !view.invite)
    return (
      <div className="profiles-page" data-testid="party-remote">
        <h1 className="profiles-title">Remote</h1>
        <p className="profiles-empty">You’re not in a party. Send one to a TV first.</p>
        <div className="profiles-foot">
          <button type="button" className="btn btn-pill" onClick={() => nav('/together/pair')}>
            Watch on TV
          </button>
        </div>
      </div>
    );
  const { pos, playing } = partyHub.position();
  const t = view.invite.t;
  const status = view.status === 'live' ? `Party · ${view.members.length}${view.waiting.length ? ` · waiting for ${view.waiting.join(', ')}` : ''}` : 'Reconnecting…';
  return (
    <div className="profiles-page party-remote" data-testid="party-remote">
      <h1 className="profiles-title">{t.kind === 'show' && t.season !== undefined ? `${t.name} · S${t.season} E${t.episode}` : t.name}</h1>
      <p className="profiles-empty" data-testid="party-remote-status">
        {status}
      </p>
      <p className="party-remote-time" data-testid="party-remote-time">
        {clock(pos)}
      </p>
      <div className="party-remote-pad">
        <button type="button" className="btn btn-pill" onClick={() => partyHub.remoteControl('back')} aria-label="Back 10 seconds" data-testid="party-remote-back">
          −10
        </button>
        <button type="button" className="btn btn-pill party-remote-play" onClick={() => partyHub.remoteControl(playing ? 'pause' : 'play')} data-testid="party-remote-play">
          {playing ? 'Pause' : 'Play'}
        </button>
        <button type="button" className="btn btn-pill" onClick={() => partyHub.remoteControl('fwd')} aria-label="Forward 10 seconds" data-testid="party-remote-fwd">
          +10
        </button>
      </div>
      <div className="profiles-foot">
        <button type="button" className="btn btn-pill" onClick={() => setChat((c) => !c)}>
          {chat ? 'Hide chat' : 'Chat'}
        </button>
        <button type="button" className="btn btn-pill" onClick={() => (partyHub.leave(), nav('/'))} data-testid="party-remote-leave">
          Leave
        </button>
      </div>
      <PartyChat open={chat} onClose={() => setChat(false)} canType />
    </div>
  );
}

/** the three pages are one route chunk (App.tsx): which one, from the path */
export function PartyTvPages() {
  const p = useLocation().pathname;
  return p === '/together/tv' ? <TvPartyPage /> : p === '/together/remote' ? <PartyRemotePage /> : <PartyPairPage />;
}
