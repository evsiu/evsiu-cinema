/// <reference types="vite/client" />
// Watch party across homes: the one party this browser is in, outliving players (the next episode stays in it) and
// pages. The player attaches itself as the party's player; the chat panel and the Watch together panel read from here.
import { API, type ConfigResponse } from '../../../shared/api';
import { useEffect, useState } from 'react';
import { LINK_BLOB, linkKeys, newLinkCode, relayHttp } from '../../../shared/partyLink';
import { decodeInvite, encodeInvite, ownerTag, PARTY, RELAY, type PartyInvite, type PartyTitle } from '../../../shared/party';
import { remove } from '../data/store';
import { newRoomId, newRoomKey, newSenderId, openLinkText, partyCryptoAvailable, Sealer, sealLinkText } from './crypto';
import { ghostPlayer } from './ghost';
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
  /** this device is a remote for a TV (it plays nothing) */
  remote: boolean;
  /** this device started the party (it can end it for everyone) */
  host: boolean;
}
/** what a device turned away by a full party says */
export const PARTY_FULL = `This party is full (${RELAY.maxPeers} at most). Someone has to leave first.`;

type Listener = (v: PartyView, e?: PartyEvent) => void;

let configPromise: Promise<ConfigResponse | null> | null = null;
const partyConfig = () =>
  (configPromise ??= fetch(`${import.meta.env.BASE_URL}${API.config.slice(1)}`, { headers: { accept: 'application/json' } })
    .then((r) => (r.ok ? (r.json() as Promise<ConfigResponse>) : null))
    .catch(() => null));
/** the relay this server allows (its CSP lets the page reach only that one); null = parties across homes are off */
export function partyRelay(): Promise<string | null> {
  return partyConfig().then((c) => c?.partyRelay ?? null);
}
/** the address short party links start with (the relay's landing page, or PARTY_LINK_URL pointing at it) */
export function partyLinkBase(): Promise<string | null> {
  return partyConfig().then((c) => c?.partyLink ?? null);
}
/** the tag a party started by this profile on this server carries (shared/party.ts ownerTag) */
export async function myOwnerTag(room: string, profileId: string): Promise<string> {
  const c = await partyConfig();
  return ownerTag(room, c?.serverName ?? '', profileId);
}
/** GIF search in the party chat is set up on this server */
export function partyGifsOn(): Promise<boolean> {
  return partyConfig().then((c) => !!c?.partyGifs);
}

// The party this tab is in, for a reload of the same tab only: kept in sessionStorage, so it is gone when the tab closes
// or the party is left. Nothing about a party (chat, members, keys) outlives it on this device.
const TAB_KEY = 'evsiu.party';
/** how long after its player closes a party waits for the next one (the next episode, a TV's own player) before it ends here */
const LEFT_AFTER_MS = 1500;
const tab = {
  get(): (PartyInvite & { host?: boolean }) | null {
    try {
      const raw = globalThis.sessionStorage?.getItem(TAB_KEY);
      return raw ? (JSON.parse(raw) as PartyInvite & { host?: boolean }) : null;
    } catch {
      return null;
    }
  },
  set(inv: PartyInvite | null, host = false) {
    try {
      if (inv) globalThis.sessionStorage?.setItem(TAB_KEY, JSON.stringify(host ? { ...inv, host: true } : inv));
      else globalThis.sessionStorage?.removeItem(TAB_KEY);
    } catch {
      /* storage unavailable: a reload leaves the party */
    }
  },
};
// (older builds kept it in localStorage: cleared)
remove('party.invite');
// the saved invite only brings back a party when the player page itself was reloaded mid-party: any other start of this
// page (a new visit, a reload while browsing) drops it, so a later Play of that title is an ordinary play
try {
  const nav = globalThis.performance?.getEntriesByType?.('navigation')[0] as (PerformanceEntry & { type?: string }) | undefined;
  if (!(nav?.type === 'reload' && /^\/(play|together)\//.test(new URL(nav.name).pathname))) tab.set(null);
} catch {
  /* no navigation timing: keep it (the old behaviour) */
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
  private view: PartyView = { invite: null, code: null, status: 'off', members: [], lines: [], waiting: [], unread: 0, remote: false, host: false };
  chatOpen = false;
  /** why the last party ended here by itself (shown once by the page that opens next) */
  notice: string | null = null;
  /** the title a player here last showed as part of the party */
  private played: string | null = null;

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

  /** a new party for the title playing here (or, `remote`, for a TV this phone is about to send it to): returns the code.
   *  `profileId` marks the invite as this profile's (opening your own link is then recognised: PartyJoin) */
  async host(title: PartyTitle, name: string, o: { remote?: boolean; profileId?: string } = {}): Promise<string> {
    const relay = await partyRelay();
    if (!relay) throw new Error('Parties across homes aren’t set up on this server');
    if (!partyCryptoAvailable()) throw new Error('This screen cannot make secure random numbers, so it cannot start a party');
    const i = newRoomId();
    const invite: PartyInvite = { v: 1, r: relay, i, k: newRoomKey(), t: title, h: name.slice(0, PARTY.nameMax), x: Date.now() + PARTY.inviteMs, ...(o.profileId ? { o: await myOwnerTag(i, o.profileId) } : {}) };
    await this.join(invite, name, { remote: o.remote, host: true });
    return this.view.code!;
  }

  /** this profile on this server started that party */
  async isOwn(invite: PartyInvite, profileId: string): Promise<boolean> {
    return !!invite.o && invite.o === (await myOwnerTag(invite.i, profileId));
  }

  /** join (or rejoin) a party from its invite */
  async join(invite: PartyInvite, name: string, o: { remote?: boolean; host?: boolean } = {}): Promise<void> {
    if (this.view.invite?.i === invite.i && this.engine && this.view.remote === !!o.remote) return;
    if (!partyCryptoAvailable()) throw new Error('This screen cannot make secure random numbers, so it cannot join a party');
    const relay = await partyRelay();
    // this page may only reach the relay its server allows (CSP); a party on another relay can't be joined from here
    if (!relay || new URL(relay).host !== new URL(invite.r).host) throw new Error('That party uses a relay this server doesn’t allow');
    this.leave();
    const sealer = await Sealer.create(invite.k, invite.i);
    if (o.remote) this.player = ghostPlayer(invite.t);
    const proxy: PartyPlayer = {
      pos: () => (this.player ?? idle).pos(),
      playing: () => (this.player ?? idle).playing(),
      play: () => (this.player ?? idle).play(),
      pause: () => (this.player ?? idle).pause(),
      seek: (s) => (this.player ?? idle).seek(s),
      title: () => (this.player ? this.player.title() : (this.view.invite?.t ?? invite.t)),
    };
    // what the player playing here can do besides (read when used: the player changes as players open and close)
    const hub = this;
    Object.defineProperties(proxy, {
      rate: { get: () => (hub.player?.rate ? (r: number) => hub.player?.rate?.(r) : undefined) },
      follow: { get: () => (hub.player?.follow ? (p: number, pl: boolean, t: PartyTitle) => hub.player?.follow?.(p, pl, t) : undefined) },
    });
    const engine = new PartyEngine({
      invite,
      name,
      me: newSenderId(),
      sealer,
      player: proxy,
      connect: (url) => new WebSocket(url) as unknown as import('./engine').SocketLike,
      onEvent: (e) => this.onEvent(e),
      remote: !!o.remote,
      host: !!o.host,
    });
    this.engine = engine;
    this.notice = null;
    this.played = this.player && !o.remote ? this.player.title().id : null;
    tab.set(invite, !!o.host);
    this.set({ invite, code: encodeInvite(invite), status: 'connecting', members: [...engine.members.values()], lines: [], waiting: [], unread: 0, remote: !!o.remote, host: !!o.host });
    engine.start();
    tabs.open();
    wakeUp.on();
    this.watchLeft();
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
      case 'title': {
        // the next episode: the invite handed out from now on (link, QR code, a TV sent for) is for what is on now. Same room, same key
        const old = this.view.invite;
        if (!old) return;
        const invite = { ...old, t: e.title };
        tab.set(invite, this.view.host);
        return this.set({ invite, code: encodeInvite(invite) }, e);
      }
      case 'full':
        this.notice = PARTY_FULL;
        this.set({}, e);
        return this.leave();
      case 'ended':
        // the host ended it: this device leaves too (the listeners hear why first)
        this.set({}, e);
        return this.leave();
      default:
        return this.set({}, e);
    }
  }

  /** the player playing here (null when it closes) */
  attach(p: PartyPlayer | null): void {
    if (this.view.remote) return; // a remote keeps its stand-in
    this.player = p;
    if (p && this.engine) {
      const id = p.title().id;
      // another film or show opened here: this device has left the party for it (its own Watch party starts a new one)
      if (this.played && this.played !== id) this.leave();
      else {
        this.played = id;
        // (the engine tells a real move from the same episode in another player, which is not stated: it stands at 0:00 still)
        this.engine.localTitle();
      }
    }
    this.watchLeft();
  }
  /** no player here and this device is back to browsing (not on the way to the next episode, not on a party page): the party ends here.
   *  A later Play of the same title (Continue Watching) is an ordinary play; only Watch party starts one (Edison, 11 Dec). Looked at again
   *  for as long as a party has no player: someone who left before the party was made, or before the picture came, stayed in it for good
   *  (24 Dec 2026, seen in Firefox) */
  private watchLeft(): void {
    clearTimeout(this.leftTimer);
    if (this.player || this.view.status === 'off' || this.view.remote) return;
    this.leftTimer = setTimeout(() => {
      // (docked in the corner, the player is still here while the page around it is another one)
      if (/^\/(play|together)\//.test(globalThis.location?.pathname ?? '') || globalThis.document?.documentElement?.hasAttribute('data-mini-player')) this.watchLeft();
      else if (!this.player && this.view.status !== 'off' && !this.view.remote) this.leave();
    }, LEFT_AFTER_MS);
  }
  private leftTimer: ReturnType<typeof setTimeout> | undefined;
  /** where the party is, as this device sees it (a remote: its stand-in's paper clock) */
  position(): { pos: number; playing: boolean } {
    const p = this.player ?? idle;
    return { pos: p.pos(), playing: p.playing() };
  }
  /** a remote's buttons: the stand-in moves, and the party is told */
  remoteControl(act: 'play' | 'pause' | 'back' | 'fwd'): void {
    const p = this.player;
    const e = this.engine;
    if (!p || !e || !this.view.remote) return;
    if (act === 'play') {
      p.play();
      e.localPlay();
    } else if (act === 'pause') {
      p.pause();
      e.localPause();
    } else {
      p.seek(Math.max(0, p.pos() + (act === 'back' ? -10 : 10)));
      e.localSeek();
    }
  }
  get engineRef(): PartyEngine | null {
    return this.engine;
  }
  /** the engine for a player on this device: none on a phone that is a TV's remote (a film it plays itself is not the party's) */
  get playing(): PartyEngine | null {
    return this.view.remote ? null : this.engine;
  }
  markRead() {
    if (this.view.unread) this.set({ unread: 0 });
  }
  /** the host ends the party for everyone (anyone else just leaves) */
  async end(): Promise<void> {
    const e = this.engine;
    if (e && this.view.host) await e.endForAll().catch(() => undefined);
    this.leave();
  }
  /** another tab of this browser is in that party (it answers within a moment) */
  otherTabIn(room: string): Promise<boolean> {
    return tabs.ask(room);
  }
  /** that party moves to this tab: the other tab of this browser that is in it leaves */
  takeFromOtherTab(room: string): void {
    tabs.take(room);
  }
  /** this device came back to the page (woke, back online): the party checks its connection now */
  wake(): void {
    this.engine?.wake();
  }
  leave(): void {
    clearTimeout(this.leftTimer);
    this.engine?.stop();
    this.engine = null;
    this.played = null;
    tab.set(null);
    wakeUp.off();
    try {
      globalThis.sessionStorage?.removeItem('party.pending');
    } catch {
      /* none */
    }
    if (this.view.remote) this.player = null; // (a real player stays attached: it may be about to host or join another)
    this.set({ invite: null, code: null, status: 'off', members: [], lines: [], waiting: [], unread: 0, remote: false, host: false });
  }
  /** after a reload: the party this browser was in, while its invite is valid */
  saved(): PartyInvite | null {
    const inv = tab.get();
    if (inv && inv.x > Date.now()) {
      const { host: _h, ...rest } = inv;
      return rest;
    }
    if (inv) tab.set(null); // expired: nothing left behind
    return null;
  }
  /** the saved party was started by this tab (a reload keeps the right to end it) */
  savedHost(): boolean {
    return !!tab.get()?.host;
  }
}

/** the tabs of this browser tell each other which party they are in (BroadcastChannel: nothing is stored), so one person
 *  opening the same party link in a second tab is told, instead of showing up twice in the party */
const tabs = (() => {
  let ch: BroadcastChannel | null = null;
  // (a tab hears its own channels too: its own questions are not answered by itself)
  const me = Math.random().toString(36).slice(2);
  const channel = () => {
    if (ch || typeof BroadcastChannel === 'undefined') return ch;
    ch = new BroadcastChannel('evsiu-party');
    ch.onmessage = (ev: MessageEvent<{ q?: 'who' | 'take'; a?: 'here'; i?: string; tab?: string }>) => {
      const m = ev.data;
      const mine = partyHub.current.invite?.i;
      if (!m || !mine || m.i !== mine || m.tab === me) return;
      if (m.q === 'who') ch?.postMessage({ a: 'here', i: mine });
      if (m.q === 'take') partyHub.leave();
    };
    return ch;
  };
  return {
    open: () => void channel(),
    ask(room: string): Promise<boolean> {
      const c = channel();
      if (!c) return Promise.resolve(false);
      return new Promise((res) => {
        const probe = new BroadcastChannel('evsiu-party');
        const done = (v: boolean) => {
          clearTimeout(t);
          probe.close();
          res(v);
        };
        probe.onmessage = (ev: MessageEvent<{ a?: string; i?: string }>) => ev.data?.a === 'here' && ev.data.i === room && done(true);
        const t = setTimeout(() => done(false), 250);
        probe.postMessage({ q: 'who', i: room, tab: me });
      });
    },
    take(room: string) {
      const probe = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('evsiu-party');
      probe?.postMessage({ q: 'take', i: room, tab: me });
      probe?.close();
    },
  };
})();

/** a phone that slept or a laptop that changed networks: the party checks its connection the moment the page is back */
const wakeUp = (() => {
  let on = false;
  const poke = () => {
    if (globalThis.document?.visibilityState !== 'hidden') partyHub.wake();
  };
  return {
    on() {
      if (on || typeof window === 'undefined') return;
      on = true;
      window.addEventListener('online', poke);
      window.addEventListener('pageshow', poke);
      document.addEventListener('visibilitychange', poke);
    },
    off() {
      if (!on || typeof window === 'undefined') return;
      on = false;
      window.removeEventListener('online', poke);
      window.removeEventListener('pageshow', poke);
      document.removeEventListener('visibilitychange', poke);
    },
  };
})();

export const partyHub = new PartyHub();
// tests and support: the party as this page sees it
if (typeof window !== 'undefined') (window as unknown as { __evsiuParty?: PartyHub }).__evsiuParty = partyHub;

// ---------------------------------------------------------------- short party links
// Short party links (shared/partyLink.ts): https://party.example/Ab3dE9xYz12Q instead of a 600-character invite. The
// screen sharing the link seals the invite on the relay under the link's id; the link opens the relay's landing page,
// which sends a friend on to their own evsiu Media. If the relay can't be reached, the long link still works. (Kept in
// this module, which every party page already loads, so it adds no download of its own.)

/** the long link: this server's own join page (same home: TVs, phones on the same server) */
export const longPartyLink = (code: string, origin = location.origin) => `${origin}/together/join#${code}`;

const made = new Map<string, Promise<string | null>>();

/** a short link for this invite (one per invite per tab); null when the relay can't take it */
export function shortPartyLink(code: string): Promise<string | null> {
  let p = made.get(code);
  if (!p) {
    p = makeShort(code).catch(() => null);
    made.set(code, p);
    void p.then((v) => v === null && made.delete(code));
  }
  return p;
}

async function makeShort(code: string): Promise<string | null> {
  const inv = decodeInvite(code);
  const relay = await partyRelay();
  if (!inv || !relay) return null;
  const http = relayHttp(relay);
  const base = ((await partyLinkBase()) || http).replace(/\/+$/, '');
  for (let tries = 0; tries < 3; tries++) {
    const short = newLinkCode();
    const { id, key } = linkKeys(short);
    const c = await sealLinkText(key, id, code);
    const r = await fetch(`${http}/link/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: inv.x, c }), credentials: 'omit' });
    if (r.status === 201) return `${base}/${short}`;
    if (r.status !== 409) return null;
  }
  return null;
}

/** the long invite behind a short link's code (null: expired, unknown, or the relay can't be reached) */
export async function openShortLink(short: string): Promise<string | null> {
  const relay = await partyRelay();
  if (!relay) return null;
  const { id, key } = linkKeys(short);
  try {
    const r = await fetch(`${relayHttp(relay)}/link/${id}`, { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) return null;
    const e = (await r.json()) as { c?: unknown };
    if (typeof e.c !== 'string' || !LINK_BLOB.test(e.c)) return null;
    const long = await openLinkText(key, id, e.c);
    return long && decodeInvite(long) ? long : null;
  } catch {
    return null;
  }
}

/** the link to send a friend: the short one once it's made; the long one if a short one can't be made */
export function usePartyShareLink(code: string | null): string {
  const [link, setLink] = useState('');
  useEffect(() => {
    setLink('');
    if (!code) return;
    let alive = true;
    void shortPartyLink(code).then((s) => alive && setLink(s ?? longPartyLink(code)));
    return () => void (alive = false);
  }, [code]);
  return link;
}
