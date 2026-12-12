// The watch-party chat: a small clear-glass column over the picture. Closed, the last lines show for a few seconds
// as they arrive; open, it lists the conversation with a box to type in (keyboards; a TV remote only reads).
import { useEffect, useRef, useState } from 'react';
import { PARTY } from '../../../shared/party';
import { partyHub, type PartyView } from './session';
import { panelKey } from './keys';

export function usePartyView(): PartyView {
  const [v, setV] = useState<PartyView>(partyHub.current);
  useEffect(() => partyHub.subscribe((nv) => setV(nv)), []);
  return v;
}

export function PartyChat({ open, onClose, canType }: { open: boolean; onClose: () => void; canType: boolean }) {
  const v = usePartyView();
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastId = useRef<string | null>(null);

  useEffect(() => {
    partyHub.chatOpen = open;
    if (open) {
      partyHub.markRead();
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);
  // closed: the newest lines float up for a few seconds each
  useEffect(() => {
    const last = v.lines[v.lines.length - 1];
    if (!last || last.id === lastId.current) return;
    lastId.current = last.id;
    if (open || last.mine) return;
    setFresh((f) => [...f.slice(-2), last.id]);
    const t = setTimeout(() => setFresh((f) => f.filter((x) => x !== last.id)), 6000);
    return () => clearTimeout(t);
  }, [v.lines, open]);
  useEffect(() => {
    if (open) listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [v.lines.length, open]);

  if (v.status === 'off') return null;
  const shown = open ? v.lines : v.lines.filter((l) => fresh.includes(l.id));
  const send = async () => {
    const r = await (partyHub.engineRef?.chat(text) ?? Promise.resolve('offline' as const));
    if (r === 'sent') {
      setText('');
      setNote('');
    } else setNote(r === 'slow' ? 'One moment…' : r === 'offline' ? 'Reconnecting…' : '');
  };
  return (
    <div className={`party-chat glass glass-dark${open ? ' open' : ''}`} data-testid="party-chat" aria-live="polite" onKeyDown={panelKey}>
      {open && (
        <div className="party-chat-head">
          <span>
            {v.members.length} watching{v.status !== 'live' ? ' · reconnecting' : ''}
          </span>
          <button type="button" className="party-chat-x" onClick={onClose} aria-label="Close chat">
            ×
          </button>
        </div>
      )}
      <div className="party-chat-list" ref={listRef}>
        {shown.map((l) => (
          <p key={l.id} className={`party-line${l.system ? ' sys' : ''}${l.mine ? ' mine' : ''}`} data-testid="party-line">
            {!l.system && <b>{l.mine ? 'You' : l.name}</b>}
            <span>{l.text}</span>
          </p>
        ))}
      </div>
      {open && canType && (
        <form
          className="party-chat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input ref={inputRef} value={text} maxLength={PARTY.chatMax} onChange={(e) => setText(e.target.value)} placeholder="Say something" aria-label="Chat message" data-testid="party-input" autoComplete="off" />
          {note && <span className="party-note">{note}</span>}
        </form>
      )}
    </div>
  );
}
