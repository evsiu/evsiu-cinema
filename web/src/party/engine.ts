// Watch party across homes: the sync engine. Every member is equal: whoever pressed play / pause / seek last is the
// controller, and the relay's single order of frames decides "last" the same way for everyone (several people seeking at
// once all end on the same spot). The controller re-states its position every few seconds; the others correct drift.
// A member that stalls asks the others to wait (with a time limit). Chat rides along. Anything that doesn't open under
// the room key, is too old, repeats a sequence number, or asks for more than this engine allows is dropped.
import { PARTY, RELAY, sameTitle, type PartyEnvelope, type PartyInvite, type PartyMsg, type PartyTitle, type RelayFrame } from '../../../shared/party';
import type { Sealer } from './crypto';

/** what the engine needs from the local player */
export interface PartyPlayer {
  pos(): number;
  playing(): boolean;
  play(): void;
  pause(): void;
  seek(sec: number): void;
  title(): PartyTitle;
}

export interface SocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror?: ((ev?: unknown) => void) | null;
}

export interface ChatLine {
  id: string;
  from: string;
  name: string;
  text: string;
  at: number;
  /** a note from the party itself (joined, left, copies differ …) */
  system?: boolean;
  mine?: boolean;
}

export interface Member {
  from: string;
  name: string;
  relayId?: string;
  title?: PartyTitle;
  /** a phone used as a remote (plays nothing): never the one keeping time */
  remote?: boolean;
  /** last message from this member (local clock) */
  seen?: number;
}

export type PartyStatus = 'connecting' | 'live' | 'reconnecting' | 'closed';

export type PartyEvent =
  | { type: 'status'; status: PartyStatus }
  | { type: 'members'; members: Member[] }
  | { type: 'chat'; lines: ChatLine[] }
  | { type: 'waiting'; names: string[] }
  /** another home moved the party to the next / previous episode */
  | { type: 'navigate'; title: PartyTitle }
  | { type: 'applied'; what: 'play' | 'pause' | 'seek'; by: string };

export interface EngineDeps {
  invite: PartyInvite;
  name: string;
  /** this join's sender id */
  me: string;
  sealer: Sealer;
  player: PartyPlayer;
  connect: (url: string) => SocketLike;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  onEvent?: (e: PartyEvent) => void;
  /** this device is a remote (a phone driving a TV): its presses count, but it never keeps time for the party */
  remote?: boolean;
}

const RETRY_MS = [500, 1000, 2000, 5000, 10_000, 20_000];

export class PartyEngine {
  status: PartyStatus = 'connecting';
  readonly members = new Map<string, Member>();
  readonly chatLines: ChatLine[] = [];
  /** the member whose last control the party follows */
  controller: string | null = null;
  private ws: SocketLike | null = null;
  private seq = 0;
  private lastSeq = new Map<string, number>();
  private relayOffset = 0;
  private relayPeers: string[] = [];
  private lastRelayS = 0;
  private waiting = new Map<string, number>();
  private waitTimer: unknown = null;
  private tickTimer: unknown = null;
  private pingTimer: unknown = null;
  private retryTimer: unknown = null;
  private failures = 0;
  private lastChatSent = 0;
  private lastChatFrom = new Map<string, number>();
  private lastEpisodeMove = 0;
  private warnedTitle = new Set<string>();
  /** last control the party agreed on (for resume after a wait) */
  private agreed: { playing: boolean } = { playing: false };
  /** this device paused itself for a waiting member (not a user pause) */
  private heldForWait = false;
  private stopped = false;
  private chain: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private d: EngineDeps) {
    this.now = d.now ?? Date.now;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.members.set(d.me, { from: d.me, name: d.name, title: d.player.title(), ...(d.remote ? { remote: true } : {}) });
  }

  // ---------------------------------------------------------------- connection
  start(): void {
    this.stopped = false;
    this.open();
  }
  stop(): void {
    if (this.stopped) return;
    void this.send({ k: 'bye' });
    this.stopped = true;
    for (const t of [this.waitTimer, this.tickTimer, this.pingTimer, this.retryTimer]) if (t) this.clearTimer(t);
    try {
      this.ws?.close(1000, 'left');
    } catch {
      /* already gone */
    }
    this.ws = null;
    this.setStatus('closed');
  }

  private open(): void {
    const url = `${this.d.invite.r.replace(/\/$/, '')}/room/${this.d.invite.i}`;
    let ws: SocketLike;
    try {
      ws = this.d.connect(url);
    } catch {
      return this.retry();
    }
    this.ws = ws;
    // frames are handled one at a time, in arrival order (decrypting is async; the relay's order must survive it)
    ws.onmessage = (ev) => void (this.chain = this.chain.then(() => this.onFrame(ev.data)).catch(() => undefined));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.retry();
    };
    ws.onerror = () => undefined;
  }

  private retry(): void {
    if (this.stopped) return;
    if (this.pingTimer) this.clearTimer(this.pingTimer);
    if (this.tickTimer) this.clearTimer(this.tickTimer);
    this.pingTimer = this.tickTimer = null;
    this.setStatus('reconnecting');
    const ms = RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)];
    this.retryTimer = this.setTimer(() => this.open(), ms);
  }

  private setStatus(s: PartyStatus) {
    if (this.status === s) return;
    this.status = s;
    this.emit({ type: 'status', status: s });
  }
  private emit(e: PartyEvent) {
    this.d.onEvent?.(e);
  }

  /** relay clock now, as best this device knows it */
  private relayNow(): number {
    return this.now() + this.relayOffset;
  }

  private async onFrame(raw: unknown): Promise<void> {
    if (typeof raw !== 'string' || raw.length > RELAY.maxFrame + 512) return;
    let f: RelayFrame;
    try {
      f = JSON.parse(raw) as RelayFrame;
    } catch {
      return;
    }
    switch (f.t) {
      case 'hello':
        // back after a lost connection: the others may have moved on (and picked a new controller): listen first
        if (this.status === 'reconnecting') this.controller = null;
        // alone in the room (the one who started the party, or the last one left): this device keeps the time, so a
        // newcomer is told where the party is instead of choosing by id and pulling everyone to its own 0:00
        if (f.peers.length === 1 && f.peers[0] === f.you && !this.d.remote) this.controller = this.d.me;
        this.relayOffset = f.ts - this.now();
        // a new connection (maybe to a restarted relay) starts its own order; replays are still stopped per sender below
        this.lastRelayS = 0;
        this.failures = 0;
        this.relayPeers = f.peers;
        // a (re)connection: everyone's relay ids are new; members are matched again when they next speak
        for (const m of this.members.values()) m.relayId = undefined;
        this.members.get(this.d.me)!.relayId = f.you;
        this.setStatus('live');
        if (this.pingTimer) this.clearTimer(this.pingTimer);
        this.pingTimer = this.setTimer(() => this.ping(), 25_000);
        await this.send({ k: 'hello', title: this.d.player.title(), want: true, ...(this.d.remote ? { remote: true } : {}) });
        this.scheduleTick();
        return;
      case 'pong':
        this.relayOffset = f.ts - this.now();
        return;
      case 'peers':
        this.relayPeers = f.peers;
        this.prune();
        return;
      case 'err':
        return;
      case 'm': {
        if (f.s <= this.lastRelayS) return; // the relay's order only moves forward
        this.lastRelayS = f.s;
        const e = await this.d.sealer.open(f.d);
        if (!e) return;
        // replay / freshness: a captured frame sent again is either old or repeats a number
        if (Math.abs(this.now() - e.at) > PARTY.maxAgeMs) return;
        const last = this.lastSeq.get(e.from) ?? -1;
        if (e.seq <= last) return;
        this.lastSeq.set(e.from, e.seq);
        this.handle(e, f.f, f.ts);
        return;
      }
    }
  }

  private ping() {
    try {
      this.ws?.send(JSON.stringify({ t: 'ping' }));
    } catch {
      /* reconnect handles it */
    }
    this.pingTimer = this.setTimer(() => this.ping(), 25_000);
  }

  private async send(m: PartyMsg): Promise<boolean> {
    const ws = this.ws;
    if (!ws || this.status !== 'live') return false;
    const e: PartyEnvelope = { v: 1, from: this.d.me, name: this.d.name.slice(0, PARTY.nameMax), seq: this.seq++, at: this.now(), m };
    const d = await this.d.sealer.seal(e);
    try {
      ws.send(JSON.stringify({ t: 'm', d }));
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------- members
  private prune() {
    const live = new Set(this.relayPeers);
    for (const [k, m] of this.members) {
      if (k === this.d.me) continue;
      // gone from the relay's list, or (not matched since a reconnect) silent for two minutes
      if (m.relayId ? live.has(m.relayId) : this.now() - (m.seen ?? 0) < 120_000) continue;
      this.members.delete(k);
      this.waiting.delete(k);
      this.system(`${m.name} left`);
    }
    if (this.controller && !this.members.has(this.controller)) this.controller = this.successor();
    this.emitMembers();
    this.checkWaiting();
    this.scheduleTick();
  }
  /** when the controller leaves, the member with the smallest id takes over (every device picks the same one) */
  private successor(): string | null {
    const ids = [...this.members.values()].filter((m) => !m.remote).map((m) => m.from).sort();
    return ids[0] ?? null;
  }
  private emitMembers() {
    this.emit({ type: 'members', members: [...this.members.values()] });
  }
  /** a name as shown: two people with one name get a short tag, so nobody passes as someone else */
  displayName(from: string): string {
    const m = this.members.get(from);
    if (!m) return 'Someone';
    const twins = [...this.members.values()].filter((x) => x.name === m.name).length > 1;
    return twins ? `${m.name} ·${from.slice(0, 4)}` : m.name;
  }

  // ---------------------------------------------------------------- incoming
  private handle(e: PartyEnvelope, relayId: string, ts: number) {
    const isMe = e.from === this.d.me;
    let m = this.members.get(e.from);
    if (!m) {
      m = { from: e.from, name: e.name, relayId };
      this.members.set(e.from, m);
      if (!isMe) this.system(`${e.name} joined`);
      this.emitMembers();
    } else if (!isMe && m.name !== e.name) {
      m.name = e.name;
      this.emitMembers();
    }
    m.relayId = relayId;
    m.seen = this.now();
    const msg = e.m;
    switch (msg.k) {
      case 'hello':
        m.title = msg.title;
        if (msg.remote) m.remote = true;
        this.compareTitle(e.from, msg.title);
        if (isMe) return;
        // everyone answers a newcomer once, so it knows who is here (and the same "who takes over" choice as the rest)
        if (msg.want) void this.send({ k: 'hello', title: this.d.player.title(), want: false, ...(this.d.remote ? { remote: true } : {}), ...(this.controller === this.d.me ? { ctl: true } : {}) });
        // an answer from the member in charge: it is the controller (its state follows), so this newcomer must not claim the
        // party for itself in between and pull everyone to where its own player happens to be (a TV not started yet: 0:00)
        if (msg.ctl && !msg.remote && !msg.want) this.controller = e.from;
        // the controller (or, with none yet / after a reconnect, the member with the smallest id: possibly the newcomer
        // itself, which learns it from these answers) states where we are, and from then on keeps the party in step
        if (!this.d.remote && ((msg.want && this.controller === this.d.me) || (this.controller === null && this.successor() === this.d.me))) {
          this.controller = this.d.me;
          void this.stateNow(false).then(() => this.scheduleTick());
        }
        return;
      case 'state':
        m.title = msg.title;
        return this.onState(e.from, msg, ts, isMe);
      case 'wait':
        if (isMe) return;
        this.waiting.set(e.from, this.now());
        if (this.d.player.playing()) {
          this.heldForWait = true;
          this.d.player.pause();
        }
        this.emitWaiting();
        if (!this.waitTimer) this.waitTimer = this.setTimer(() => this.waitTimeout(), PARTY.waitMs);
        return;
      case 'ready':
        if (isMe) return;
        this.waiting.delete(e.from);
        this.emitWaiting();
        this.checkWaiting();
        return;
      case 'chat': {
        if (!isMe) {
          // a flooding sender's lines are dropped (the relay caps frames too)
          // (by the sender's own clock: network jitter can bunch two honest lines together on arrival)
          const lastAt = this.lastChatFrom.get(e.from) ?? -Infinity;
          if (e.at - lastAt < PARTY.chatEveryMs / 2) return;
          this.lastChatFrom.set(e.from, e.at);
        }
        this.push({ id: `${e.from}:${e.seq}`, from: e.from, name: this.displayName(e.from), text: msg.text, at: ts, mine: isMe });
        return;
      }
      case 'bye':
        if (isMe) return;
        this.members.delete(e.from);
        this.waiting.delete(e.from);
        this.system(`${e.name} left`);
        if (this.controller === e.from) this.controller = this.successor();
        this.emitMembers();
        this.checkWaiting();
        this.scheduleTick();
        return;
    }
  }

  private compareTitle(from: string, t: PartyTitle) {
    const mine = this.d.player.title();
    if (from === this.d.me || this.warnedTitle.has(from)) return;
    if (!sameTitle(mine, t)) {
      this.warnedTitle.add(from);
      this.system(`${this.displayName(from)} is on ${describe(t)}, not ${describe(mine)}`);
      return;
    }
    if (mine.durationSec && t.durationSec && Math.abs(mine.durationSec - t.durationSec) > PARTY.runtimeWarnSec) {
      this.warnedTitle.add(from);
      const min = Math.round(Math.abs(mine.durationSec - t.durationSec) / 60);
      this.system(`${this.displayName(from)}'s copy is ${min || 1} min ${t.durationSec > mine.durationSec ? 'longer' : 'shorter'}: some scenes may be out of step`);
    }
  }

  private onState(from: string, s: Extract<PartyMsg, { k: 'state' }>, ts: number, isMe: boolean) {
    const mine = this.d.player.title();
    if (!sameTitle(mine, s.title)) {
      // only a move to the next / previous episode of the same show is followed, and not too often (each move can make
      // this home's server load an episode: a peer must not be able to make it load a whole series)
      if (!isMe && s.ctl && adjacentEpisode(mine, s.title) && this.now() - this.lastEpisodeMove > PARTY.episodeEveryMs) {
        this.lastEpisodeMove = this.now();
        this.controller = from;
        this.emit({ type: 'navigate', title: s.title });
      }
      return;
    }
    // a remote's press is followed, but a player keeps the time: the controller stays (or becomes) a member who plays
    const fromRemote = !!this.members.get(from)?.remote;
    if (s.ctl && fromRemote) {
      if (this.controller === null || !this.members.has(this.controller) || this.members.get(this.controller)?.remote) this.controller = this.successor();
    } else if (s.ctl) this.controller = from;
    else if (fromRemote) return;
    else if (this.controller === null || !this.members.has(this.controller)) this.controller = from;
    else if (from !== this.controller) {
      // only the controller's ticks count. Two controllers (a split: each side thought the other had left) settle on
      // the smaller id, the same choice on every device
      if (this.controller === this.d.me && from < this.d.me) this.controller = from;
      else return;
    }
    if (s.ctl) this.agreed = { playing: s.playing };
    // (our own message too: if someone else's control came just before it in the relay's order, ours is the one that
    // stands, and this device has to come back to it)
    if (isMe && !s.ctl) return this.scheduleTick();
    // where the sender's player is now: its position then, plus the time since (relay clock)
    const elapsed = s.playing ? Math.max(0, (this.relayNow() - ts) / 1000) : 0;
    const target = s.pos + elapsed;
    const p = this.d.player;
    if (Math.abs(p.pos() - target) > PARTY.driftSec) p.seek(target);
    if (s.playing && !p.playing() && !this.waiting.size) p.play();
    if (!s.playing && p.playing()) p.pause();
    if (!s.playing) this.heldForWait = false;
    if (s.ctl && !isMe) this.emit({ type: 'applied', what: !s.playing ? 'pause' : 'play', by: this.displayName(from) });
    this.scheduleTick();
  }

  private emitWaiting() {
    this.emit({ type: 'waiting', names: [...this.waiting.keys()].map((k) => this.displayName(k)) });
  }
  private checkWaiting() {
    if (this.waiting.size) return;
    if (this.waitTimer) this.clearTimer(this.waitTimer);
    this.waitTimer = null;
    if (this.heldForWait && this.agreed.playing) {
      this.heldForWait = false;
      // the controller says "go" for everyone; the others resume on that message (if the controller is gone, the successor)
      if ((this.controller ?? this.successor()) === this.d.me) void this.stateNow(true, true);
    }
  }
  private waitTimeout() {
    this.waitTimer = null;
    if (!this.waiting.size) return;
    const names = [...this.waiting.keys()].map((k) => this.displayName(k));
    this.waiting.clear();
    this.emitWaiting();
    this.system(`Carrying on without ${names.join(', ')}: they'll catch up`);
    this.checkWaiting();
  }

  // ---------------------------------------------------------------- ticks
  private scheduleTick() {
    if (this.tickTimer) this.clearTimer(this.tickTimer);
    this.tickTimer = null;
    if (this.stopped || this.controller !== this.d.me || !this.d.player.playing()) return;
    this.tickTimer = this.setTimer(() => {
      this.tickTimer = null;
      void this.stateNow(false).then(() => this.scheduleTick());
    }, PARTY.tickMs);
  }
  private stateNow(ctl: boolean, playing = this.d.player.playing()): Promise<boolean> {
    return this.send({ k: 'state', playing, pos: this.d.player.pos(), title: this.d.player.title(), ctl });
  }

  /** this device's player started or stopped by itself: the controller states it at once (and keeps ticking) */
  restate(): void {
    if (this.stopped || this.controller !== this.d.me) return;
    void this.stateNow(false).then(() => this.scheduleTick());
  }

  // ---------------------------------------------------------------- local actions (the user pressed something)
  localPlay(): void {
    void this.stateNow(true, true);
  }
  localPause(): void {
    void this.stateNow(true, false);
  }
  localSeek(): void {
    void this.stateNow(true);
  }
  /** this player ran dry: the others wait for it (up to PARTY.waitMs) */
  localStall(): void {
    void this.send({ k: 'wait' });
  }
  localReady(): void {
    void this.send({ k: 'ready' });
  }
  /** this home moved to another episode (Next episode / autoplay): the party follows */
  localTitle(): void {
    this.members.get(this.d.me)!.title = this.d.player.title();
    void this.stateNow(true);
  }
  async chat(text: string): Promise<'sent' | 'slow' | 'empty' | 'offline'> {
    const t = text.replace(/\s+/g, ' ').trim().slice(0, PARTY.chatMax);
    if (!t) return 'empty';
    if (this.now() - this.lastChatSent < PARTY.chatEveryMs) return 'slow';
    this.lastChatSent = this.now();
    return (await this.send({ k: 'chat', text: t })) ? 'sent' : 'offline';
  }

  // ---------------------------------------------------------------- chat
  private system(text: string) {
    this.push({ id: `sys:${this.now()}:${Math.random().toString(36).slice(2, 6)}`, from: '', name: '', text, at: this.relayNow(), system: true });
  }
  private push(l: ChatLine) {
    this.chatLines.push(l);
    if (this.chatLines.length > PARTY.chatKeep) this.chatLines.splice(0, this.chatLines.length - PARTY.chatKeep);
    this.emit({ type: 'chat', lines: [...this.chatLines] });
  }
}

function describe(t: PartyTitle): string {
  return t.kind === 'show' && t.season !== undefined && t.episode !== undefined ? `${t.name} S${t.season} E${t.episode}` : t.name;
}

/** the next or previous episode of the same show (season boundaries: episode 1 of the next season, or any of the previous) */
export function adjacentEpisode(a: PartyTitle, b: PartyTitle): boolean {
  if (a.kind !== 'show' || b.kind !== 'show' || a.id !== b.id) return false;
  if (a.season === undefined || a.episode === undefined || b.season === undefined || b.episode === undefined) return false;
  if (a.season === b.season) return Math.abs(a.episode - b.episode) === 1;
  if (b.season === a.season + 1) return b.episode === 1;
  if (b.season === a.season - 1) return a.episode === 1;
  return false;
}
