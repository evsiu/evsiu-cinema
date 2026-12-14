// The party screen's panel (computers, tablets, phones): who's here, the chat, reactions, stickers, GIFs and the invite
// sheet. It sits beside the picture (computers, tablets: drag its edge to resize), below it (phone portrait), or in its own
// window (Pop out: Document Picture-in-Picture where the browser has it, else a small popup) so it covers nothing.
// TVs show no chat at all: the phones in the party are their chat and remote.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { load, save } from '../data/store';
import { ChatLineView, Composer } from './ChatBits';
import { usePartyView } from './PartyChat';
import { partyHub } from './session';
import { panelKey } from './keys';
import { usePartyShareLink } from './shortLink';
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
  // the chat counts as read only while it is on screen (not behind the invite sheet)
  useEffect(() => {
    partyHub.chatOpen = !invite;
    if (!invite) partyHub.markRead();
    return () => void (partyHub.chatOpen = false);
  }, [invite]);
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
    <aside className={`party-panel${popped ? ' popped' : ''}`} data-testid="party-panel" onKeyDown={panelKey} onClick={(e) => e.stopPropagation()}>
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
          <button type="button" className="party-x" onClick={onHide} aria-label="Minimize the chat" title="Minimize" data-testid="party-panel-hide">
            –
          </button>
        )}
      </header>
      <div className="party-members" data-testid="party-panel-members">
        {v.members.map((m) => (
          <span key={m.from} className={`party-member${waiting.has(m.name) ? ' waiting' : ''}`} title={`${m.name}${m.host ? ' (started the party)' : ''}${m.remote ? ' (remote)' : ''}`}>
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
      {/* the one who started it ends it for everyone (every device drops the chat); anyone else just leaves */}
      <button type="button" className="party-leave" onClick={() => void partyHub.end()} data-testid="party-panel-leave">
        {v.host ? 'End the party' : 'Leave the party'}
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
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);
  // the short link (https://party…/Ab3dE9xYz12Q) a friend opens without signing in to this server
  const link = usePartyShareLink(code);
  // a phone shares through its own share sheet (Messages, WhatsApp...); a computer copies the link
  const canShare = typeof navigator.share === 'function' && matchMedia('(pointer: coarse)').matches;
  useEffect(() => {
    if (!link) return;
    let alive = true;
    void import('qrcode')
      .then((q) => q.default.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: 'L' }))
      .then((u) => alive && setQr(u))
      .catch(() => undefined);
    return () => void (alive = false);
  }, [link]);
  const copy = async () => {
    try {
      if (canShare) return void (await navigator.share({ title: 'Watch party', url: link }));
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="party-invite" data-testid="party-invite-sheet" data-link={link}>
      {qr ? <img className="party-invite-qr" src={qr} alt="QR code for the party link" width={180} height={180} /> : <div className="party-invite-qr" />}
      <p className="party-note">Scan to join, or send the link</p>
      <button type="button" className="party-pill" onClick={() => void copy()} disabled={!link} data-testid="party-copy">
        {copied ? 'Copied' : canShare ? 'Share invite' : 'Copy invite link'}
      </button>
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

/** the chat, minimized: a small glass bubble at the picture's edge that stays up while the player's controls are hidden,
 *  with the unread count, and the newest line peeking out for a few seconds as it arrives. A tap opens the chat again */
export function PartyBubble({ onOpen }: { onOpen: () => void }) {
  const v = usePartyView();
  const [peek, setPeek] = useState<string | null>(null);
  const last = v.lines[v.lines.length - 1];
  const seen = useRef(last?.id);
  useEffect(() => {
    if (!last || last.id === seen.current) return;
    seen.current = last.id;
    if (last.mine) return;
    setPeek(last.system ? last.text : `${last.name}: ${last.text.startsWith('gif:') ? 'sent a GIF' : last.text.startsWith('stk:') ? 'sent a sticker' : last.text}`);
    const t = setTimeout(() => setPeek(null), 5000);
    return () => clearTimeout(t);
  }, [last?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (v.status === 'off') return null;
  return (
    <button type="button" className={`party-bubble${v.unread ? ' unread' : ''}`} onClick={(e) => (e.stopPropagation(), onOpen())} aria-label={v.unread ? `Open the chat, ${v.unread} new` : 'Open the chat'} data-testid="party-bubble">
      <span className="party-bubble-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.4A7.5 7.5 0 1 1 20 12Z" />
        </svg>
        {v.unread > 0 && (
          <span className="party-bubble-badge" data-testid="party-bubble-badge">
            {v.unread > 99 ? '99+' : v.unread}
          </span>
        )}
      </span>
      {peek && <span className="party-bubble-peek">{peek}</span>}
    </button>
  );
}

/** who paused / played / skipped: a small glass note in the picture's top-left corner for a few seconds (never a toast over
 *  the middle of the picture). The newest three show; each fades on its own */
export function PartyNotes() {
  const [notes, setNotes] = useState<{ id: number; text: string }[]>([]);
  const next = useRef(0);
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const unsub = partyHub.subscribe((_v, e) => {
      if (e?.type !== 'applied') return;
      const id = ++next.current;
      const text = `${e.by} ${e.what === 'pause' ? 'paused' : e.what === 'seek' ? 'skipped' : 'pressed play'}`;
      setNotes((n) => [...n.filter((x) => x.text !== text), { id, text }].slice(-3));
      const t = setTimeout(() => (timers.delete(t), setNotes((n) => n.filter((x) => x.id !== id))), NOTE_MS);
      timers.add(t);
    });
    return () => {
      unsub();
      for (const t of timers) clearTimeout(t);
    };
  }, []);
  if (!notes.length) return null;
  return (
    <div className="party-notes" aria-live="polite" data-testid="party-notes">
      {notes.map((n) => (
        <div key={n.id} className="party-note-box">
          {n.text}
        </div>
      ))}
    </div>
  );
}
const NOTE_MS = 3500;
