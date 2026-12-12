// Watch party on a TV without typing on the remote (server/src/party/pairing.ts):
//   /together/tv       the TV shows a 6-letter code and a QR code; when a phone sends a party to it, it joins
//   /together/pair     the phone: pick the TV (or type / scan its code) and send the party it's in, or a pasted link
//   /together/remote   the phone as the TV's remote and chat keyboard (a party member that plays nothing)
//   /together/host     a TV's Watch party button (title page): the party starts here, phones scan to join, then Start watching
import { API } from '../../../shared/api';
import QRCode from 'qrcode';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { decodeInvite, type PartyTitle } from '../../../shared/party';
import type { TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { usePartyView } from '../party/PartyChat';
import { ChatLineView, Composer } from '../party/ChatBits';
import { panelKey } from '../party/keys';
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
  const invite = view.code ? view.code : link.trim().replace(/^.*#/, '');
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
  const inParty = !!view.code && !view.remote;
  // no party on this phone: start one here for the TV (the phone is its remote and chat), then pick the TV
  const startFor = async (pt: PartyTitle) => {
    if (!profile) return;
    setErr('');
    try {
      await partyHub.host(pt, profile.name, { remote: true, profileId: profile.id });
      const c = partyHub.current.code;
      if (code.length === 6 && c) {
        await tg.tv!(`${API.partyTv}/${encodeURIComponent(code)}`, { invite: c });
        nav('/together/remote', { replace: true });
      }
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const remoteParty = view.code && view.remote ? view.code : null;
  if (!inParty && !remoteParty && !link)
    return (
      <div className="profiles-page party-start-here" data-testid="party-pair">
        <h1 className="profiles-title">Start a party on the TV</h1>
        <p className="profiles-empty">Pick what to watch. The TV plays it; this phone is the remote and chat.</p>
        <PickTitle onPick={(pt) => void startFor(pt)} />
        {err && (
          <p className="pin-error" data-testid="party-pair-error">
            {err}
          </p>
        )}
        <form className="party-join-form" onSubmit={(e) => e.preventDefault()}>
          <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="Party link" placeholder="Or paste a party link" data-testid="party-pair-link" />
        </form>
      </div>
    );
  return (
    <div className="profiles-page" data-testid="party-pair">
      <h1 className="profiles-title">Watch on TV</h1>
      {remoteParty ? (
        <p className="profiles-empty">Sends your party: {view.invite?.t.name}.</p>
      ) : inParty ? (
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
  const [copied, setCopied] = useState(false);
  // friends in other homes: the phone's share sheet (or the clipboard) carries the party link
  const invite = async () => {
    if (!view.code) return;
    const url = `${location.origin}/together/join#${view.code}`;
    try {
      if (typeof navigator.share === 'function') return void (await navigator.share({ title: 'Watch party', url }));
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* dismissed */
    }
  };
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => {
    timer.current = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer.current);
  }, []);
  // lines that came in while the chat was hidden show as a count on its button
  useEffect(() => {
    partyHub.chatOpen = chat;
    if (chat) partyHub.markRead();
    return () => void (partyHub.chatOpen = false);
  }, [chat]);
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
  // a remote with no screen left in the party (the TV closed its player or left) has nothing to drive: say so
  const screens = view.members.filter((m) => !m.remote).length;
  const status = view.status !== 'live' ? 'Reconnecting…' : !screens ? 'No screen is playing the party right now' : `Party · ${view.members.length}${view.waiting.length ? ` · waiting for ${view.waiting.join(', ')}` : ''}`;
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
        <button type="button" className="btn btn-pill" onClick={() => setChat((c) => !c)} data-testid="party-remote-chat-toggle">
          {chat ? 'Hide chat' : view.unread ? `Chat · ${view.unread} new` : 'Chat'}
        </button>
        <button type="button" className="btn btn-pill" onClick={() => void invite()} data-testid="party-remote-invite">
          {copied ? 'Copied' : 'Invite'}
        </button>
        <button type="button" className="btn btn-pill" onClick={() => void partyHub.end().then(() => nav('/'))} data-testid="party-remote-leave">
          {view.host ? 'End party' : 'Leave'}
        </button>
      </div>
      {chat && (
        <div className="party-remote-chat" data-testid="party-chat" onKeyDown={panelKey}>
          <div className="party-panel-list">
            {view.lines.map((l) => (
              <ChatLineView key={l.id} l={l} />
            ))}
          </div>
          <Composer />
        </div>
      )}
    </div>
  );
}

/**
 * A TV's watch party lobby: the TV hosts, shows one QR code (phones in the room scan it to be the remote and chat; anyone
 * can share the link from there), lists who's in, and Start watching opens the player. The QR shows here, not over the
 * picture: on Fire TV the picture is the native player, and nothing covers it.
 */
export function PartyHostPage() {
  const { profile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const view = usePartyView();
  const [qr, setQr] = useState('');
  const [err, setErr] = useState('');
  const q = new URLSearchParams(loc.search);
  const play = q.get('play') ?? '';
  const title: PartyTitle | null = (() => {
    const id = q.get('id');
    const kind = q.get('k');
    const name = q.get('n');
    if (!id || !name || (kind !== 'movie' && kind !== 'show') || !play.startsWith('/play/')) return null;
    const s = Number(q.get('s'));
    const e = Number(q.get('e'));
    return { kind, id, name, ...(q.get('s') && q.get('e') && s >= 0 && e > 0 ? { season: s, episode: e } : {}) };
  })();
  useInitialFocus('PARTY-host', [!!view.code]);
  useEffect(() => {
    if (!profile) return void nav('/profiles', { replace: true });
    if (!title) return setErr('That title can’t start a party.');
    const cur = partyHub.current;
    const same = cur.status !== 'off' && !cur.remote && cur.invite?.t.id === title.id && cur.invite.t.season === title.season && cur.invite.t.episode === title.episode;
    if (same) return;
    if (cur.status !== 'off') partyHub.leave();
    partyHub.host(title, profile.name, { profileId: profile.id }).catch((e: Error) => setErr(e.message));
  }, [profile?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!view.code) return;
    let alive = true;
    QRCode.toDataURL(`${location.origin}/together/join?remote=1#${view.code}`, { margin: 1, width: 360, errorCorrectionLevel: 'L' }).then((u) => alive && setQr(u), () => undefined);
    return () => void (alive = false);
  }, [view.code]);
  const cancel = () => {
    void partyHub.end();
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === 'number' && idx > 0) nav(-1);
    else nav('/', { replace: true });
  };
  // everyone but this TV (its own entry is the first one with its name)
  const others = view.members.map((m) => m.name);
  const self = others.indexOf(profile?.name ?? '');
  if (self >= 0) others.splice(self, 1);
  return (
    <div className="profiles-page party-tv party-host" data-testid="party-host">
      <h1 className="profiles-title">Watch party</h1>
      {title && <p className="profiles-empty party-host-what">{title.kind === 'show' && title.season !== undefined ? `${title.name} · S${title.season} E${title.episode}` : title.name}</p>}
      {view.code ? (
        <div className="party-tv-pair">
          {qr ? <img className="party-tv-qr" src={qr} alt="" width={240} height={240} data-testid="party-host-qr" /> : <div className="party-tv-qr" />}
          <div>
            <p className="profiles-empty">Scan with your phone to join. It becomes the remote and chat.</p>
            <p className="party-host-members" data-testid="party-host-members">
              {others.length ? `With ${others.join(', ')}` : 'Just you so far'}
            </p>
          </div>
        </div>
      ) : (
        !err && <p className="profiles-empty">Starting the party…</p>
      )}
      {err && <p className="pin-error" data-testid="party-host-error">{err}</p>}
      <FocusSection focusKey="PARTY-host" className="profiles-foot" row>
        {view.code && (
          <Focusable className="btn btn-pill" focusKey="PARTY-host-start" onEnter={() => nav(play, { replace: true })} testId="party-host-start">
            Start watching
          </Focusable>
        )}
        <Focusable className="btn btn-pill" onEnter={cancel} testId="party-host-cancel">
          Cancel
        </Focusable>
      </FocusSection>
    </div>
  );
}

/** the party pages are one route chunk (App.tsx): which one, from the path */
export function PartyTvPages() {
  const p = useLocation().pathname;
  return p === '/together/tv' ? <TvPartyPage /> : p === '/together/remote' ? <PartyRemotePage /> : p === '/together/host' ? <PartyHostPage /> : <PartyPairPage />;
}

/** the phone's title picker for a TV party: Continue Watching, or search (only titles this server can play) */
function PickTitle({ onPick }: { onPick: (t: PartyTitle) => void }) {
  const { source } = useApp();
  const [q, setQ] = useState('');
  const [cw, setCw] = useState<{ t: TitleSummary; ep?: { id: string; season: number; number: number } }[]>([]);
  const [hits, setHits] = useState<TitleSummary[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void source
      .getHome()
      .then((h) => {
        const row = h.rows.find((r) => r.removable) ?? null;
        if (alive && row) setCw(row.items.slice(0, 8).map((i) => ({ t: i.title, ...(i.episode ? { ep: { id: i.episode.id, season: i.episode.season, number: i.episode.number } } : {}) })));
      })
      .catch(() => undefined);
    return () => void (alive = false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) return setHits([]);
    let alive = true;
    const t = setTimeout(() => {
      void source
        .search(term)
        .then((r) => {
          const all = [...(r.top?.type === 'title' ? [r.top.title] : []), ...r.movies, ...r.shows];
          if (alive) setHits(all.filter((x, i) => !x.unreleased && all.findIndex((y) => y.id === x.id) === i).slice(0, 10));
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = async (t: TitleSummary, ep?: { season: number; number: number }) => {
    if (busy) return;
    setBusy(true);
    try {
      if (t.kind === 'show' && !ep) {
        const d = await source.getTitle('show', t.id);
        const all = d.seasons?.flatMap((s) => s.episodes) ?? [];
        const e = all.find((x) => x.id === d.nextEpisodeId) ?? all.find((x) => x.season > 0) ?? all[0];
        if (e) ep = { season: e.season, number: e.number };
      }
      onPick({ kind: t.kind === 'show' ? 'show' : 'movie', id: t.id, name: t.title, ...(ep ? { season: ep.season, episode: ep.number } : {}) });
    } finally {
      setBusy(false);
    }
  };
  const list = q.trim().length >= 2 ? hits.map((t) => ({ t, ep: undefined as undefined | { season: number; number: number } })) : cw;
  return (
    <div className="party-pick">
      <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" placeholder="Search movies and shows" data-testid="party-pick-search" autoComplete="off" />
      {!q.trim() && cw.length > 0 && <h4>Continue watching</h4>}
      <div className="party-pick-list">
        {list.map(({ t, ep }) => (
          <button key={`${t.id}-${ep ? `${ep.season}x${ep.number}` : ''}`} type="button" className="party-pick-row" onClick={() => void pick(t, ep)} disabled={busy} data-testid="party-pick-title">
            <span>{t.title}</span>
            {ep && <em>{`S${ep.season} E${ep.number}`}</em>}
          </button>
        ))}
      </div>
    </div>
  );
}
