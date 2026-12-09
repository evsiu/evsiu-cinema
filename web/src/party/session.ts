// Watch party across homes: the one party this browser is in, outliving players (the next episode stays in it) and
// pages. The player attaches itself as the party's player; the chat panel and the Watch together panel read from here.
import { API, type ConfigResponse } from '../../../shared/api';
import { encodeInvite, PARTY, type PartyInvite, type PartyTitle } from '../../../shared/party';
import { load, remove, save } from '../data/store';
import { newRoomId, newRoomKey, newSenderId, partyCryptoAvailable, Sealer } from './crypto';
import { PartyEngine, type ChatLine, type Member, type PartyEvent, type PartyPlayer, type PartyStatus } from './engine';

export interface PartyView {
  invite: PartyInvite | null;
  code: string | null;
  status: PartyStatus | 'off';
  members: Member[];
  lines: ChatLine[];
  waiting: string[];
  /** unread chat lines while the chat is closed */
  unread: number;
}

type Listener = (v: PartyView, e?: PartyEvent) => void;

let relayPromise: Promise<string | null> | null = null;
/** the relay this server allows (its CSP lets the page reach only that one); null = parties across homes are off */
export function partyRelay(): Promise<string | null> {
  relayPromise ??= fetch(`${import.meta.env.BASE_URL}${API.config.slice(1)}`, { headers: { accept: 'application/json' } })
    .then((r) => (r.ok ? (r.json() as Promise<ConfigResponse>) : null))
    .then((c) => c?.partyRelay ?? null)
    .catch(() => null);
  return relayPromise;
}

const idle: PartyPlayer = {
  pos: () => 0,
  playing: () => false,
  play: () => undefined,
  pause: () => undefined,
  seek: () => undefined,
  title: () => ({ kind: 'movie', id: 'none', name: '' }),
};

class PartyHub {
  private engine: PartyEngine | null = null;
  private player: PartyPlayer | null = null;
  private listeners = new Set<Listener>();
  private view: PartyView = { invite: null, code: null, status: 'off', members: [], lines: [], waiting: [], unread: 0 };
  chatOpen = false;

  get current(): PartyView {
    return this.view;
  }
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
  private set(patch: Partial<PartyView>, e?: PartyEvent) {
    this.view = { ...this.view, ...patch };
    for (const l of [...this.listeners]) l(this.view, e);
  }

  /** a new party for the title playing here: returns the code to share */
  async host(title: PartyTitle, name: string): Promise<string> {
    const relay = await partyRelay();
    if (!relay) throw new Error('Parties across homes aren’t set up on this server');
    if (!partyCryptoAvailable()) throw new Error('This screen cannot make secure random numbers, so it cannot start a party');
    const invite: PartyInvite = { v: 1, r: relay, i: newRoomId(), k: newRoomKey(), t: title, h: name.slice(0, PARTY.nameMax), x: Date.now() + PARTY.inviteMs };
    await this.join(invite, name);
    return this.view.code!;
  }

  /** join (or rejoin) a party from its invite */
  async join(invite: PartyInvite, name: string): Promise<void> {
    if (this.view.invite?.i === invite.i && this.engine) return;
    if (!partyCryptoAvailable()) throw new Error('This screen cannot make secure random numbers, so it cannot join a party');
    const relay = await partyRelay();
    // this page may only reach the relay its server allows (CSP); a party on another relay can't be joined from here
    if (!relay || new URL(relay).host !== new URL(invite.r).host) throw new Error('That party uses a relay this server doesn’t allow');
    this.leave();
    const sealer = await Sealer.create(invite.k, invite.i);
    const proxy: PartyPlayer = {
      pos: () => (this.player ?? idle).pos(),
      playing: () => (this.player ?? idle).playing(),
      play: () => (this.player ?? idle).play(),
      pause: () => (this.player ?? idle).pause(),
      seek: (s) => (this.player ?? idle).seek(s),
      title: () => (this.player ?? { title: () => invite.t }).title(),
    };
    const engine = new PartyEngine({
      invite,
      name,
      me: newSenderId(),
      sealer,
      player: proxy,
      connect: (url) => new WebSocket(url) as unknown as import('./engine').SocketLike,
      onEvent: (e) => this.onEvent(e),
    });
    this.engine = engine;
    save('party.invite', invite);
    this.set({ invite, code: encodeInvite(invite), status: 'connecting', members: [...engine.members.values()], lines: [], waiting: [], unread: 0 });
    engine.start();
  }

  private onEvent(e: PartyEvent) {
    switch (e.type) {
      case 'status':
        return this.set({ status: e.status }, e);
      case 'members':
        return this.set({ members: e.members }, e);
      case 'chat': {
        const fresh = e.lines.length && !e.lines[e.lines.length - 1].mine && !this.chatOpen ? 1 : 0;
        return this.set({ lines: e.lines, unread: this.view.unread + fresh }, e);
      }
      case 'waiting':
        return this.set({ waiting: e.names }, e);
      default:
        return this.set({}, e);
    }
  }

  /** the player playing here (null when it closes) */
  attach(p: PartyPlayer | null): void {
    const before = this.player?.title();
    this.player = p;
    if (p && this.engine && before && JSON.stringify(before) !== JSON.stringify(p.title())) this.engine.localTitle();
  }
  get engineRef(): PartyEngine | null {
    return this.engine;
  }
  markRead() {
    if (this.view.unread) this.set({ unread: 0 });
  }
  leave(): void {
    this.engine?.stop();
    this.engine = null;
    remove('party.invite');
    this.set({ invite: null, code: null, status: 'off', members: [], lines: [], waiting: [], unread: 0 });
  }
  /** after a reload: the party this browser was in, while its invite is valid */
  saved(): PartyInvite | null {
    const inv = load<PartyInvite | null>('party.invite', null);
    return inv && inv.x > Date.now() ? inv : null;
  }
}

export const partyHub = new PartyHub();
// tests and support: the party as this page sees it
if (typeof window !== 'undefined') (window as unknown as { __evsiuParty?: PartyHub }).__evsiuParty = partyHub;
