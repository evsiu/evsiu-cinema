// The party screen's panel (computers, tablets, phones): who's here, the chat, reactions, stickers, GIFs and the invite
// sheet. It sits beside the picture (computers, tablets: drag its edge to resize), below it (phone portrait), or in its own
// window (Pop out: Document Picture-in-Picture where the browser has it, else a small popup) so it covers nothing.
// TVs show no chat at all: the phones in the party are their chat and remote.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { API } from '../../../shared/api';
import { useApp } from '../app/context';
import { load, save } from '../data/store';
import { ChatLineView, Composer } from './ChatBits';
import { usePartyView } from './PartyChat';
import { partyHub } from './session';

export const partyLink = (code: string, origin = location.origin) => `${origin}/together/join#${code}`;
const initials = (n: string) => (n.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? '').join('') || '?').toUpperCase();
/** a steady colour per name, so each person keeps theirs in every home */
export const hueOf = (n: string) => [...n].reduce((h, c) => (h * 31 + c.codePointAt(0)!) % 360, 17);

export const PANEL_W = { min: 280, max: 640, def: 360 } as const;
export const clampPanelW = (w: number, viewport: number) => Math.round(Math.max(PANEL_W.min, Math.min(PANEL_W.max, viewport * 0.5, w)));
export const savedPanelW = () => load<number>('party.panelW', PANEL_W.def);

interface Props {
  onHide: () => void;
  focusTick: number;
  inviteFirst?: boolean;
  /** the panel's width beside the picture changed (drag) */
  onWidth: (w: number) => void;
  popped: boolean;
  onPopped: (p: boolean) => void;
}

export function PartyPanel({ onHide, focusTick, inviteFirst, onWidth, popped, onPopped }: Props) {
  const win = usePopout(popped, () => onPopped(false));
  const body = <PanelBody onHide={onHide} focusTick={focusTick} inviteFirst={inviteFirst} onWidth={onWidth} popped={popped} onPopped={onPopped} />;
  if (popped) return win ? createPortal(body, win.document.body) : null;
  return body;
}

function PanelBody({ onHide, focusTick, inviteFirst, onWidth, popped, onPopped }: Props) {
  const v = usePartyView();
  const [invite, setInvite] = useState(!!inviteFirst);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    partyHub.chatOpen = true;
    partyHub.markRead();
    return () => void (partyHub.chatOpen = false);
  }, []);
  useEffect(() => {
    if (focusTick) setInvite(false);
  }, [focusTick]);
  // someone joined: back to the chat (the invite was for them)
  const many = v.members.length > 1;
  useEffect(() => {
    if (many) setInvite(false);
  }, [many]);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [v.lines.length, invite]);
  if (v.status === 'off') return null;
  const waiting = new Set(v.waiting);
  const canPop = !popped && typeof window !== 'undefined' && !matchMedia('(hover: none)').matches;
  return (
    <aside className={`party-panel${popped ? ' popped' : ''}`} data-testid="party-panel" onKeyDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      {!popped && <Grip onWidth={onWidth} />}
      <header className="party-panel-head">
        <span className="party-panel-title">
          Watch party{v.status !== 'live' && <span className="party-panel-sub"> · reconnecting</span>}
        </span>
        <button type="button" className="party-pill" onClick={() => setInvite((o) => !o)} data-testid="party-invite">
          {invite ? 'Chat' : 'Invite'}
        </button>
        {canPop && (
          <button type="button" className="party-x" onClick={() => onPopped(true)} aria-label="Pop out into its own window" title="Pop out" data-testid="party-popout">
            ⧉
          </button>
        )}
        {popped ? (
          <button type="button" className="party-x" onClick={() => onPopped(false)} aria-label="Put back beside the video" title="Put back" data-testid="party-popin">
            ⇤
          </button>
        ) : (
          <button type="button" className="party-x" onClick={onHide} aria-label="Hide the party panel" title="Hide" data-testid="party-panel-hide">
            ×
          </button>
        )}
      </header>
      <div className="party-members" data-testid="party-panel-members">
        {v.members.map((m) => (
          <span key={m.from} className={`party-member${waiting.has(m.name) ? ' waiting' : ''}`} title={m.remote ? `${m.name} (remote)` : m.name}>
            <i style={{ background: `hsl(${hueOf(m.name)} 45% 42%)` }}>{initials(m.name)}</i>
            <span>{m.name}</span>
          </span>
        ))}
      </div>
      {invite ? (
        <InviteSheet code={v.code} />
      ) : (
        <>
          <div className="party-panel-list" ref={listRef} data-testid="party-chat" aria-live="polite">
            {v.lines.map((l) => (
              <ChatLineView key={l.id} l={l} />
            ))}
          </div>
          <Composer focusTick={focusTick} />
        </>
      )}
      <button type="button" className="party-leave" onClick={() => partyHub.leave()} data-testid="party-panel-leave">
        Leave the party
      </button>
    </aside>
  );
}

/** the panel's left edge: drag to make it wider or narrower (kept for next time) */
function Grip({ onWidth }: { onWidth: (w: number) => void }) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => onWidth(clampPanelW(innerWidth - ev.clientX, innerWidth));
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      save('party.panelW', clampPanelW(innerWidth - ev.clientX, innerWidth));
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const key = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const w = clampPanelW(savedPanelW() + (e.key === 'ArrowLeft' ? 24 : -24), innerWidth);
    save('party.panelW', w);
    onWidth(w);
  };
  return <div className="party-grip" role="separator" aria-orientation="vertical" aria-label="Resize the party panel" tabIndex={0} onPointerDown={down} onKeyDown={key} data-testid="party-grip" />;
}

type DocPip = { requestWindow(o: { width: number; height: number }): Promise<Window> };

/** the pop-out window: open while `on`; closing it (the user's ×) calls onClosed */
function usePopout(on: boolean, onClosed: () => void): Window | null {
  const [win, setWin] = useState<Window | null>(null);
  const closed = useRef(onClosed);
  closed.current = onClosed;
  useEffect(() => {
    if (!on) return;
    let w: Window | null = null;
    let alive = true;
    const gone = () => alive && closed.current();
    const ready = (x: Window) => {
      w = x;
      const d = x.document;
      d.title = 'Watch party';
      // the page's styles (the panel's look) and its colours
      for (const n of document.querySelectorAll('link[rel="stylesheet"], style')) d.head.appendChild(n.cloneNode(true));
      d.documentElement.className = document.documentElement.className;
      d.body.className = 'party-popout';
      x.addEventListener('pagehide', gone);
      setWin(x);
    };
    const pip = (window as unknown as { documentPictureInPicture?: DocPip }).documentPictureInPicture;
    if (pip) {
      pip.requestWindow({ width: 380, height: 640 }).then((x) => (alive ? ready(x) : x.close()), () => gone());
    } else {
      const x = window.open('', 'evsiu-party', 'popup,width=380,height=640');
      if (x) ready(x);
      else setTimeout(gone, 0); // blocked: stays beside the video
    }
    return () => {
      alive = false;
      w?.removeEventListener('pagehide', gone);
      w?.close();
      setWin(null);
    };
  }, [on]);
  return win;
}

/** the invite: a QR code and the link for a friend, and Add a TV (this home's TVs showing a code, or the code typed) */
function InviteSheet({ code }: { code: string | null }) {
  const { source } = useApp();
  const tg = source.watchTogether();
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  const [tvs, setTvs] = useState<{ code: string; name: string }[]>([]);
  const [tvCode, setTvCode] = useState('');
  const [msg, setMsg] = useState('');
  const link = code ? partyLink(code) : '';
  useEffect(() => {
    if (!link) return;
    let alive = true;
    void import('qrcode')
      .then((q) => q.default.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'L' }))
      .then((u) => alive && setQr(u))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [link]);
  useEffect(() => {
    if (!tg.tv) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const l = (await tg.tv!<{ tvs: { code: string; name: string }[] }>(API.partyTvs)).tvs;
        if (alive) setTvs(l);
      } catch {
        /* keep the last list */
      }
      if (alive) timer = setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const sendTo = async (to: string) => {
    if (!code || !tg.tv) return;
    setMsg('');
    try {
      await tg.tv(`${API.partyTv}/${encodeURIComponent(to)}`, { invite: code });
      setMsg('Sent. The TV is joining.');
      setTvCode('');
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="party-invite" data-testid="party-invite-sheet">
      {qr ? <img className="party-invite-qr" src={qr} alt="QR code for the party link" width={180} height={180} /> : <div className="party-invite-qr" />}
      <p className="party-invite-link" data-testid="party-panel-link">
        {link}
      </p>
      <button type="button" className="party-pill" onClick={() => void copy()} data-testid="party-copy">
        {copied ? 'Copied' : 'Copy link'}
      </button>
      {tg.tv && (
        <div className="party-invite-tv">
          <h4>Add a TV</h4>
          {tvs.map((t) => (
            <button key={t.code} type="button" className="party-pill" onClick={() => void sendTo(t.code)} data-testid="party-panel-tv">
              {t.name}
            </button>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendTo(tvCode);
            }}
          >
            <input value={tvCode} onChange={(e) => setTvCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 6))} aria-label="TV code" placeholder="Code on the TV" autoCapitalize="characters" data-testid="party-panel-tvcode" />
            <button type="submit" className="party-pill" disabled={tvCode.length !== 6} data-testid="party-panel-tvsend">
              Send
            </button>
          </form>
          {msg && (
            <p className="party-note" data-testid="party-panel-tvmsg">
              {msg}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** a TV's party: phones scan this to join as the TV's remote and chat (the TV itself shows no chat) */
export function PartyQr({ code }: { code: string }) {
  const [qr, setQr] = useState('');
  const link = `${location.origin}/together/join?remote=1#${code}`;
  useEffect(() => {
    let alive = true;
    void import('qrcode')
      .then((q) => q.default.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'L' }))
      .then((u) => alive && setQr(u))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [link]);
  return qr ? <img className="party-tv-qr small" src={qr} alt="Scan with your phone to be the remote and chat" width={200} height={200} data-testid="party-tv-qr" /> : null;
}
