// Party chat pieces shared by the party screen's panel (PartyPanel) and the phone remote (pages/PartyTv): one chat line
// (text, a reaction, a sticker or a GIF) and the composer (reactions, sticker tray, GIF search, text box).
import { useEffect, useRef, useState } from 'react';
import { API } from '../../../shared/api';
import { PARTY } from '../../../shared/party';
import { chatMedia, gifSrc, gifToken, STICKERS, stickerToken } from '../../../shared/partyMedia';
import { useApp } from '../app/context';
import type { ChatLine } from './engine';
import { partyGifsOn, partyHub } from './session';

export const PARTY_REACTIONS = ['😂', '😮', '❤️', '😱', '🔥', '👏'] as const;
const reactionSet = new Set<string>(PARTY_REACTIONS);
/** a chat line that is just one reaction shows large */
export const isReaction = (text: string) => reactionSet.has(text.trim());

export function ChatLineView({ l }: { l: ChatLine }) {
  const media = l.system ? null : chatMedia(l.text);
  const react = !l.system && !media && isReaction(l.text);
  return (
    <p className={`party-line${l.system ? ' sys' : ''}${l.mine ? ' mine' : ''}${react ? ' react' : ''}${media ? ` media ${media.kind}` : ''}`} data-testid="party-line">
      {!l.system && <b>{l.mine ? 'You' : l.name}</b>}
      {media?.kind === 'sticker' ? (
        <span className="party-sticker" role="img" aria-label={`Sticker: ${media.sticker.label}`} data-testid="party-sticker-line">
          <i>{media.sticker.emoji}</i>
          <em>{media.sticker.label}</em>
        </span>
      ) : media?.kind === 'gif' ? (
        <img className="party-gif" src={gifSrc(media.gif.url, import.meta.env.BASE_URL.replace(/\/$/, ''))} width={media.gif.w} height={media.gif.h} alt="GIF" loading="lazy" decoding="async" data-testid="party-gif-line" />
      ) : (
        <span>{l.text}</span>
      )}
    </p>
  );
}

type Tray = null | 'stickers' | 'gifs';

export function Composer({ focusTick = 0 }: { focusTick?: number }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [tray, setTray] = useState<Tray>(null);
  const [gifs, setGifs] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let alive = true;
    void partyGifsOn().then((on) => alive && setGifs(on));
    return () => void (alive = false);
  }, []);
  useEffect(() => {
    if (focusTick) inputRef.current?.focus();
  }, [focusTick]);
  const say = async (t: string, clear = false) => {
    const send = () => partyHub.engineRef?.chat(t) ?? Promise.resolve('offline' as const);
    let r = await send();
    // a quick second tap (a reaction right after a line): sent once the pace allows, not dropped
    if (r === 'slow') r = await new Promise<Awaited<ReturnType<typeof send>>>((ok) => setTimeout(() => void send().then(ok), PARTY.chatEveryMs));
    if (r === 'sent') {
      if (clear) setText('');
      setNote('');
      return true;
    }
    setNote(r === 'slow' ? 'One moment…' : r === 'offline' ? 'Reconnecting…' : '');
    return false;
  };
  return (
    <div className="party-composer">
      {tray === 'stickers' && (
        <div className="party-tray party-stickers" data-testid="party-sticker-tray">
          {STICKERS.map((s) => (
            <button key={s.id} type="button" className="party-sticker" onClick={() => void say(stickerToken(s.id)).then((ok) => ok && setTray(null))} aria-label={`Send sticker ${s.label}`} data-testid={`party-sticker-${s.id}`}>
              <i>{s.emoji}</i>
              <em>{s.label}</em>
            </button>
          ))}
        </div>
      )}
      {tray === 'gifs' && <GifPicker onPick={(t) => void say(t).then((ok) => ok && setTray(null))} />}
      <div className="party-reacts">
        {PARTY_REACTIONS.map((r) => (
          <button key={r} type="button" onClick={() => void say(r)} aria-label={`React ${r}`} data-testid="party-react">
            {r}
          </button>
        ))}
        <button type="button" className={`party-tray-btn${tray === 'stickers' ? ' on' : ''}`} onClick={() => setTray((t) => (t === 'stickers' ? null : 'stickers'))} aria-label="Stickers" data-testid="party-stickers">
          ✨
        </button>
        {gifs && (
          <button type="button" className={`party-tray-btn gif${tray === 'gifs' ? ' on' : ''}`} onClick={() => setTray((t) => (t === 'gifs' ? null : 'gifs'))} aria-label="GIFs" data-testid="party-gifs">
            GIF
          </button>
        )}
      </div>
      <form
        className="party-chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void say(text, true);
        }}
      >
        <input ref={inputRef} value={text} maxLength={PARTY.chatMax} onChange={(e) => setText(e.target.value)} placeholder="Say something" aria-label="Chat message" data-testid="party-input" autoComplete="off" enterKeyHint="send" />
        {note && <span className="party-note">{note}</span>}
      </form>
    </div>
  );
}

interface GifHit {
  id: string;
  url: string;
  w: number;
  h: number;
  thumb: string;
  title: string;
}

function GifPicker({ onPick }: { onPick: (token: string) => void }) {
  const { source } = useApp();
  const tg = source.watchTogether();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<GifHit[] | null>(null);
  const [err, setErr] = useState('');
  const base = import.meta.env.BASE_URL.replace(/\/$/, '');
  useEffect(() => {
    if (!tg.tv) return;
    let alive = true;
    // typing settles before a search goes out (each search spends the server's KLIPY calls)
    const t = setTimeout(async () => {
      try {
        const r = await tg.tv!<{ gifs: GifHit[] }>(`${API.partyGifs}?q=${encodeURIComponent(q.trim())}`);
        if (alive) (setHits(r.gifs), setErr(''));
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    }, q ? 350 : 0);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="party-tray party-gifpick" data-testid="party-gif-tray">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search GIFs" aria-label="Search GIFs" data-testid="party-gif-search" autoComplete="off" />
      <div className="party-gifgrid">
        {hits?.map((g) => (
          <button key={g.id} type="button" onClick={() => onPick(gifToken(g))} aria-label={g.title || 'GIF'} data-testid="party-gif-hit">
            <img src={gifSrc(g.thumb, base)} alt="" loading="lazy" decoding="async" />
          </button>
        ))}
      </div>
      {err ? <p className="party-note">{err}</p> : <p className="party-klipy">Powered by KLIPY</p>}
    </div>
  );
}
