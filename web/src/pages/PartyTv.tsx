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
import { comingEpisode } from '../../../shared/release-gate';
import type { TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { usePartyView } from '../party/usePartyView';
import { ChatLineView, Composer } from '../party/ChatBits';
import { panelKey } from '../party/keys';
import { longPartyLink, openShortLink, partyHub, shortPartyLink } from '../party/session';
import { typedCode } from '../party/typedCode';
import { linkCodeOf } from '../../../shared/partyLink';
import { PartyScene, PartyTitleMark, usePartyArt } from '../party/PartyScene';
import { Art } from '../components/art';
import { Icon } from '../components/Icon';
import { MetalPill } from '../fx/Libs';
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
    <PartyScene className="party-tv" testId="party-tv">
      <div className="party-split">
        <div className="party-qr-box">{qr && <img className="party-tv-qr" src={qr} alt="" width={360} height={360} />}</div>
        <div className="party-side">
          <p className="party-eyebrow">Watch party</p>
          <h1 className="party-h1">Join a party on this TV</h1>
          {code ? (
            <p className="party-tv-code" data-testid="party-tv-code">
              {code}
            </p>
          ) : (
            !err && <p className="party-lead">Getting a code…</p>
          )}
          <p className="party-lead">Scan with your phone, or open evsiu Media on it and choose Watch on TV.</p>
        </div>
      </div>
      {err && <p className="party-error">{err}</p>}
      <FocusSection focusKey="PARTY-tv" className="party-actions" row>
        <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-tv-back">
          Not now
        </Focusable>
      </FocusSection>
    </PartyScene>
  );
}

export function PartyPairPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const tg = source.watchTogether();
  const view = usePartyView();
  const [code, setCode] = useState(() => (new URLSearchParams(loc.search).get('c') ?? '').toUpperCase());
  // read on the way down as well (onInputCapture): when the pasted link opens in the very moment of typing, the page redraws between the two
  // halves of the event, the field is put back to the old code, and onChange is never told: the party then went to that old code's TV
  // (against the code on screen, not the newest state: both halves of one event must come to the same answer)
  const typeCode = (v: string) => setCode(typedCode(code, v));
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
  // (a short link is opened first: its invite waits sealed on the relay)
  const [opened, setOpened] = useState<{ link: string; long: string | null } | null>(null);
  const shortCode = view.code ? null : linkCodeOf(link);
  useEffect(() => {
    if (!shortCode) return;
    let alive = true;
    void openShortLink(shortCode).then((long) => alive && setOpened({ link, long }));
    return () => void (alive = false);
  }, [shortCode]); // eslint-disable-line react-hooks/exhaustive-deps
  const invite = view.code ? view.code : shortCode ? (opened?.link === link ? (opened.long ?? '') : '') : link.trim().replace(/^.*#/, '');
  const inv = invite ? decodeInvite(invite) : null;
  const art = usePartyArt(inv?.t);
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
      <PartyScene art={art} className="party-phone" testId="party-pair">
        <p className="party-eyebrow">Sent to the TV</p>
        {inv && <PartyTitleMark t={inv.t} art={art} small />}
        <p className="party-lead" data-testid="party-pair-sent">
          The TV is joining {inv?.t.name ?? 'the party'}. Use this phone as its remote and chat?
        </p>
        {err && <p className="party-error">{err}</p>}
        <div className="party-actions">
          <button type="button" className="btn btn-pill" onClick={() => void beRemote()} data-testid="party-pair-remote">
            Use as remote
          </button>
          <button type="button" className="btn btn-pill" onClick={() => nav('/')}>
            Done
          </button>
        </div>
      </PartyScene>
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
      <PartyScene className="party-phone party-start-here" testId="party-pair">
        <p className="party-eyebrow">Watch party</p>
        <h1 className="party-h1">Start a party on the TV</h1>
        <p className="party-lead">Pick what to watch. The TV plays it; this phone is the remote and chat.</p>
        <PickTitle onPick={(pt) => void startFor(pt)} />
        {err && (
          <p className="party-error" data-testid="party-pair-error">
            {err}
          </p>
        )}
        <form className="party-join-form" onSubmit={(e) => e.preventDefault()}>
          <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="Party link" placeholder="Or paste a party link" data-testid="party-pair-link" />
        </form>
      </PartyScene>
    );
  return (
    <PartyScene art={art} className="party-phone" testId="party-pair">
      <p className="party-eyebrow">Watch on TV</p>
      {inv && <PartyTitleMark t={inv.t} art={art} small />}
      {remoteParty ? (
        <p className="party-lead">Sends your party to a TV.</p>
      ) : inParty ? (
        <p className="party-lead">Sends the party you’re in to a TV.</p>
      ) : (
        <form className="party-join-form" onSubmit={(e) => e.preventDefault()}>
          <input value={link} onChange={(e) => setLink(e.target.value)} aria-label="Party link" placeholder="Paste the party link" data-testid="party-pair-link" />
        </form>
      )}
      <form
        className="party-join-form"
        onSubmit={(e) => {
          e.preventDefault();
          void send(code);
        }}
      >
        <p className="party-note">Enter the code the TV shows (Join a party on the TV)</p>
        <input value={code} onInputCapture={(e) => typeCode(e.currentTarget.value)} onChange={(e) => typeCode(e.target.value)} aria-label="TV code" placeholder="ABCDEF" autoCapitalize="characters" data-testid="party-pair-code" />
        <button type="submit" className="btn btn-pill" disabled={code.length !== 6 || (!!shortCode && opened?.link !== link)} data-testid="party-pair-send">
          Send to TV
        </button>
      </form>
      {/* under the form: the list arrives a moment later, and above it it pushed "Send to TV" away and put a TV's own button under the finger */}
      {tvs.length > 0 && (
        <>
          <p className="party-note">Or pick the TV</p>
          <div className="party-actions party-pair-tvs">
            {tvs.map((t) => (
              <button key={t.code} type="button" className="btn btn-pill" onClick={() => void send(t.code)} data-testid="party-pair-tv">
                {/* (two TVs of one profile have one name: the code on the TV's screen tells them apart) */}
                {t.name} · {t.code}
              </button>
            ))}
          </div>
        </>
      )}
      {err && (
        <p className="party-error" data-testid="party-pair-error">
          {err}
        </p>
      )}
    </PartyScene>
  );
}

export function PartyRemotePage() {
  const nav = useNavigate();
  const view = usePartyView();
  const [, tick] = useState(0);
  const [chat, setChat] = useState(true);
  const [copied, setCopied] = useState(false);
  const art = usePartyArt(view.invite?.t);
  // friends in other homes: the phone's share sheet (or the clipboard) carries the party link (made ahead, so the share
  // sheet still opens inside the tap)
  useEffect(() => void (view.code && shortPartyLink(view.code)), [view.code]);
  const invite = async () => {
    if (!view.code) return;
    const url = (await shortPartyLink(view.code)) ?? longPartyLink(view.code);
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
      <PartyScene className="party-phone" testId="party-remote">
        <p className="party-eyebrow">Remote</p>
        <p className="party-lead">{partyHub.notice ?? 'You’re not in a party. Send one to a TV first.'}</p>
        <div className="party-actions">
          <button type="button" className="btn btn-pill" onClick={() => nav('/together/pair')}>
            Watch on TV
          </button>
        </div>
      </PartyScene>
    );
  const { pos, playing } = partyHub.position();
  const t = view.invite.t;
  // a remote with no screen left in the party (the TV closed its player or left) has nothing to drive: say so
  const screens = view.members.filter((m) => !m.remote).length;
  const off = view.status !== 'live' || !screens;
  const status = view.status !== 'live' ? 'Reconnecting…' : !screens ? 'No screen is playing the party right now' : `Party · ${view.members.length}${view.waiting.length ? ` · waiting for ${view.waiting.join(', ')}` : ''}`;
  const dur = t.durationSec ?? 0;
  return (
    <div className="party-remote" data-testid="party-remote">
      <div className="party-scene-art" aria-hidden="true">
        {art.backdrop && <Art image={art.backdrop} eager fb="backdrop" />}
      </div>
      <header className="party-remote-head">
        <div className="party-remote-what">
          <h1 className="party-remote-title">{t.kind === 'show' && t.season !== undefined ? `${t.name} · S${t.season} E${t.episode}` : t.name}</h1>
          <p className={`party-remote-status${off ? ' off' : ''}`} data-testid="party-remote-status">
            {status}
          </p>
        </div>
        <button type="button" className={`party-icon-btn${chat ? ' on' : ''}`} onClick={() => setChat((c) => !c)} aria-label={chat ? 'Hide chat' : view.unread ? `Chat, ${view.unread} new` : 'Chat'} aria-pressed={chat} data-testid="party-remote-chat-toggle">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.4A7.5 7.5 0 1 1 20 12Z" />
          </svg>
          {!chat && view.unread > 0 && <span className="party-bubble-badge">{view.unread > 99 ? '99+' : view.unread}</span>}
        </button>
        <button type="button" className="party-icon-btn" onClick={() => void invite()} aria-label={copied ? 'Invite link copied' : 'Invite someone'} data-testid="party-remote-invite">
          {copied ? <Icon name="check" size={22} /> : <Icon name="share" size={22} />}
        </button>
      </header>
      <div className={`party-remote-pad${off ? ' off' : ''}`}>
        <div className="party-remote-time" data-testid="party-remote-time">
          <span>{clock(pos)}</span>
          {dur > 0 && (
            <>
              <i className="party-remote-bar" aria-hidden="true">
                <b style={{ transform: `translateX(${Math.min(100, (pos / dur) * 100) - 100}%)` }} />
              </i>
              <span>{`−${clock(Math.max(0, dur - pos))}`}</span>
            </>
          )}
        </div>
        <div className="party-remote-keys">
          <button type="button" className="party-key" onClick={() => partyHub.remoteControl('back')} disabled={off} aria-label="Back 10 seconds" data-testid="party-remote-back">
            <Icon name="back10" size={30} />
          </button>
          <button type="button" className="party-key play" onClick={() => partyHub.remoteControl(playing ? 'pause' : 'play')} disabled={off} aria-label={playing ? 'Pause' : 'Play'} data-testid="party-remote-play">
            <Icon name={playing ? 'pause' : 'play'} size={30} />
            <span className="party-sr">{playing ? 'Pause' : 'Play'}</span>
          </button>
          <button type="button" className="party-key" onClick={() => partyHub.remoteControl('fwd')} disabled={off} aria-label="Forward 10 seconds" data-testid="party-remote-fwd">
            <Icon name="fwd10" size={30} />
          </button>
        </div>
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
      <button type="button" className="party-leave" onClick={() => void partyHub.end().then(() => nav('/'))} data-testid="party-remote-leave">
        {view.host ? 'End the party' : 'Leave the party'}
      </button>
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
  const art = usePartyArt(title);
  // everyone but this TV (its own entry is the first one with its name)
  const others = view.members.map((m) => m.name);
  const self = others.indexOf(profile?.name ?? '');
  if (self >= 0) others.splice(self, 1);
  return (
    <PartyScene art={art} className="party-tv party-host" testId="party-host">
      <div className="party-split">
        <div className="party-qr-box">{qr ? <img className="party-tv-qr" src={qr} alt="" width={360} height={360} data-testid="party-host-qr" /> : <div className="party-tv-qr" />}</div>
        <div className="party-side">
          <p className="party-eyebrow">Watch party</p>
          {title && <PartyTitleMark t={title} art={art} />}
          {view.code ? <p className="party-lead">Scan with your phone to join. It becomes the remote and chat.</p> : !err && <p className="party-lead">Starting the party…</p>}
          <div className="party-people">
            {others.map((n, i) => (
              <span key={`${n}-${i}`} className="party-person">
                <i aria-hidden="true">{n.slice(0, 1).toUpperCase()}</i>
                {n}
              </span>
            ))}
            <span className="party-people-text" data-testid="party-host-members">
              {others.length ? `With ${others.join(', ')}` : 'Just you so far'}
            </span>
          </div>
        </div>
      </div>
      {err && (
        <p className="party-error" data-testid="party-host-error">
          {err}
        </p>
      )}
      <FocusSection focusKey="PARTY-host" className="party-actions" row>
        {view.code && (
          <MetalPill>
            <Focusable className="btn btn-capsule btn-play-wide" focusKey="PARTY-host-start" onEnter={() => nav(play, { replace: true })} testId="party-host-start">
              <span className="play-main">
                <Icon name="play" size={24} /> Start watching
              </span>
            </Focusable>
          </MetalPill>
        )}
        <Focusable className="btn btn-pill" onEnter={cancel} testId="party-host-cancel">
          Cancel
        </Focusable>
      </FocusSection>
    </PartyScene>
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
  /** shows whose next episode is not out yet: said on their row, never picked */
  const [waits, setWaits] = useState<Record<string, string>>({});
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
        const soon = comingEpisode(e);
        if (soon) return setWaits((w) => ({ ...w, [t.id]: soon }));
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
            {ep ? <em>{`S${ep.season} E${ep.number}`}</em> : waits[t.id] && <em data-testid="party-pick-soon">{waits[t.id]}</em>}
          </button>
        ))}
      </div>
    </div>
  );
}
