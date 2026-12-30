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
  /** play a touch faster / slower (1 = normal) to close a small drift without a jump; players without it are seeked */
  rate?(r: number): void;
  /** a remote's stand-in (no picture of its own): it simply takes on what the screens say, exactly, every time (the episode too) */
  follow?(pos: number, playing: boolean, title: PartyTitle): void;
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
  /** started the party */
  host?: boolean;
}

export type PartyStatus = 'connecting' | 'live' | 'reconnecting' | 'closed';

export type PartyEvent =
  | { type: 'status'; status: PartyStatus }
  | { type: 'members'; members: Member[] }
  | { type: 'chat'; lines: ChatLine[] }
  | { type: 'waiting'; names: string[] }
  /** another home moved the party to the next / previous episode */
  | { type: 'navigate'; title: PartyTitle }
  | { type: 'applied'; what: 'play' | 'pause' | 'seek'; by: string }
  /** the party is on another episode now (picked here or in another home) */
  | { type: 'title'; title: PartyTitle }
  /** the relay turned this device away: the party has all the members it can take (this device is out of it) */
  | { type: 'full' }
  /** the host ended the party for everyone (this device has left it) */
  | { type: 'ended'; by: string };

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
  /** this device started the party: it alone can end it for everyone */
  host?: boolean;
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
  /** the relay number of the newest press this device has followed (see PartyMsg b) */
  private ctlS = 0;
  /** the party's last jump of this player: where to, when, and how long this player takes to land one */
  private landing: { target: number; at: number } | null = null;
  private lead = 0;
  private soughtAt = -Infinity;
  private waiting = new Map<string, number>();
  private waitTimer: unknown = null;
  private tickTimer: unknown = null;
  /** the one keeping time answers someone else's press with where its picture really is (a remote shows the truth) */
  private confirmTimer: unknown = null;
  private silentTimer: unknown = null;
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
  /** what the party is on (the invite's title, then every episode it moves to) */
  private on: PartyTitle;
  /** the episode the party moved away from last, who moved it, and the relay number of that word (Infinity: this device moved it and
   *  has not heard its own word back yet) */
  private left: { title: PartyTitle; by: string; s: number } | null = null;
  /** where the party was when it last said so (relay clock): a player that opens or gets ready later goes there */
  private last: { pos: number; playing: boolean; ts: number; title: PartyTitle } | null = null;
  /** this device has been in the party (a relay that is full now is a reconnection to wait for, not a refusal) */
  private wasLive = false;
  private stopped = false;
  private chain: Promise<void> = Promise.resolve();
  /** outgoing messages are sealed one after another: sealing is async, and two in flight could reach the relay in the
   *  wrong order, so the second number arrives first and the first is then dropped as a replay (a lost hello or press) */
  private sendChain: Promise<unknown> = Promise.resolve();
  private pongTimer: unknown = null;
  /** this device's player ran dry and asked the others to wait: it keeps no time until it plays again */
  private selfStalled = false;
  /** this player is being nudged (not 1x) */
  private nudging = false;
  /** recent waits per member (a member that keeps stalling is no longer waited for) */
  private waits = new Map<string, number[]>();
  private slowNoted = new Set<string>();
  /** a press made while the connection was down: sent once it is back, if still fresh */
  private pending: { act: 'play' | 'pause' | 'seek'; at: number } | null = null;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private d: EngineDeps) {
    this.now = d.now ?? Date.now;
    this.setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.on = d.invite.t;
    this.members.set(d.me, { from: d.me, name: d.name, title: d.player.title(), ...(d.remote ? { remote: true } : {}) });
  }

  // ---------------------------------------------------------------- connection
  start(): void {
    this.stopped = false;
    this.open();
  }
  stop(): void {
    if (this.stopped) return;
    // goodbye goes out after anything still being sealed (an "end"), then the connection closes
    const bye = this.send({ k: 'bye' }, this.status === 'live');
    this.stopped = true;
    for (const t of [this.waitTimer, this.tickTimer, this.confirmTimer, this.silentTimer, this.pingTimer, this.retryTimer, this.pongTimer]) if (t) this.clearTimer(t);
    const ws = this.ws;
    if (ws) ws.onclose = null;
    void bye.finally(() => {
      try {
        ws?.close(1000, 'left');
      } catch {
        /* already gone */
      }
      if (this.ws === ws) this.ws = null;
    });
    this.pongTimer = null;
    this.setRate(1);
    // nothing of the party stays in this device's memory once it is left: chat, who was there, the wait list
    this.chatLines.length = 0;
    for (const k of [...this.members.keys()]) if (k !== this.d.me) this.members.delete(k);
    this.waiting.clear();
    this.waits.clear();
    this.lastSeq.clear();
    this.lastChatFrom.clear();
    this.setStatus('closed');
  }
  /** the host ends the party for everyone: they all leave, and every device drops the chat */
  async endForAll(): Promise<void> {
    if (this.d.host && !this.stopped) await this.send({ k: 'end' });
    this.stop();
  }
  /** the page came back (a phone woke up, the network changed): make sure the connection is alive now, not at the next
   *  retry or ping (which can be 20 s away, or never notice a socket that died while asleep) */
  wake(): void {
    if (this.stopped) return;
    if (this.status === 'reconnecting') {
      if (this.retryTimer) this.clearTimer(this.retryTimer);
      this.retryTimer = null;
      this.failures = 0;
      return this.open();
    }
    if (this.ws && this.status === 'live') this.ping();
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

  /** give up on a connection that stopped answering, and start over */
  private dropDead(ws: SocketLike) {
    if (this.ws !== ws) return;
    this.ws = null;
    try {
      ws.onclose = null;
      ws.close(4001, 'no answer');
    } catch {
      /* gone */
    }
    this.retry();
  }

  private retry(): void {
    if (this.stopped) return;
    if (this.pingTimer) this.clearTimer(this.pingTimer);
    if (this.tickTimer) this.clearTimer(this.tickTimer);
    if (this.pongTimer) this.clearTimer(this.pongTimer);
    if (this.retryTimer) this.clearTimer(this.retryTimer);
    this.pingTimer = this.tickTimer = this.pongTimer = null;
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
    // (left: what still arrives before the connection closes is not this device's any more)
    if (this.stopped) return;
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
        this.ctlS = 0;
        this.failures = 0;
        // (nor does a word come back that was on its way when the connection broke)
        if (this.left) this.left.s = 0;
        this.relayPeers = f.peers;
        // a (re)connection: everyone's relay ids are new; members are matched again when they next speak
        for (const m of this.members.values()) m.relayId = undefined;
        this.members.get(this.d.me)!.relayId = f.you;
        if (this.pongTimer) this.clearTimer(this.pongTimer);
        this.pongTimer = null;
        this.setStatus('live');
        this.wasLive = true;
        if (this.pingTimer) this.clearTimer(this.pingTimer);
        this.pingTimer = this.setTimer(() => this.ping(), 25_000);
        await this.send(this.helloMsg(true));
        // a press made while the connection was down still counts, if it was just now (else the party has moved on)
        if (this.pending && this.now() - this.pending.at < PARTY.pendingMs) await this.stateNow(true, undefined, this.pending.act);
        this.pending = null;
        this.scheduleTick();
        return;
      case 'pong':
        this.relayOffset = f.ts - this.now();
        if (this.pongTimer) this.clearTimer(this.pongTimer);
        this.pongTimer = null;
        return;
      case 'peers':
        this.relayPeers = f.peers;
        this.prune();
        return;
      case 'err':
        // no room: say so and stop, instead of knocking again and again behind a "reconnecting" that never ends
        if (f.c === 'full' && !this.wasLive) {
          this.emit({ type: 'full' });
          this.stop();
        }
        return;
      case 'm': {
        if (f.s <= this.lastRelayS) return; // the relay's order only moves forward
        this.lastRelayS = f.s;
        const e = await this.d.sealer.open(f.d);
        if (!e || this.stopped) return;
        // replay / freshness: a captured frame sent again is either old or repeats a number
        if (Math.abs(this.relayNow() - e.at) > PARTY.maxAgeMs) return;
        const last = this.lastSeq.get(e.from) ?? -1;
        if (e.seq <= last) return;
        this.lastSeq.set(e.from, e.seq);
        this.handle(e, f.f, f.ts, f.s);
        return;
      }
    }
  }

  private ping() {
    const ws = this.ws;
    if (this.pingTimer) this.clearTimer(this.pingTimer);
    this.pingTimer = this.setTimer(() => this.ping(), 25_000);
    if (!ws) return;
    try {
      ws.send(JSON.stringify({ t: 'ping' }));
    } catch {
      return this.dropDead(ws);
    }
    // a socket can look open long after the other end is gone (a phone that slept): no pong, start over
    if (!this.pongTimer) this.pongTimer = this.setTimer(() => ((this.pongTimer = null), this.dropDead(ws)), PARTY.pongMs);
  }

  private helloMsg(want: boolean): PartyMsg {
    return { k: 'hello', title: this.d.player.title(), want, b: this.ctlS, ...(this.d.remote ? { remote: true } : {}), ...(!want && this.controller === this.d.me ? { ctl: true } : {}), ...(this.d.host ? { host: true } : {}) };
  }

  /** (a function is read when the message is actually sealed: one queued behind another still carries "now"; null: no longer to be said) */
  private send(m: PartyMsg | (() => PartyMsg | null), leaving = false): Promise<boolean> {
    const run = this.sendChain.then(() => {
      const msg = typeof m === 'function' ? m() : m;
      return msg ? this.sendNow(msg, leaving) : false;
    });
    this.sendChain = run.catch(() => undefined);
    return run;
  }
  private async sendNow(m: PartyMsg, leaving = false): Promise<boolean> {
    const ws = this.ws;
    if (!ws || (this.status !== 'live' && !leaving) || (this.stopped && !leaving)) return false;
    // the time on the relay's clock, not this device's: a TV or phone whose clock is minutes off must not have every
    // message thrown away as stale by the others (or throw theirs away)
    const e: PartyEnvelope = { v: 1, from: this.d.me, name: this.d.name.slice(0, PARTY.nameMax), seq: this.seq++, at: Math.round(this.relayNow()), m };
    const d = await this.d.sealer.seal(e);
    if (this.ws !== ws) return false;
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
  private handle(e: PartyEnvelope, relayId: string, ts: number, s = 0) {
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
        if (msg.host && !m.host) {
          m.host = true;
          this.emitMembers();
        }
        this.compareTitle(e.from, msg.title);
        if (isMe) return;
        // everyone answers a newcomer once, so it knows who is here (and the same "who takes over" choice as the rest)
        if (msg.want) void this.send(this.helloMsg(false));
        // an answer from the member in charge: it is the controller (its state follows), so this newcomer must not claim the
        // party for itself in between and pull everyone to where its own player happens to be (a TV not started yet: 0:00)
        if (msg.ctl && !msg.remote && !msg.want && (msg.b ?? 0) >= this.ctlS) this.controller = e.from;
        // the controller (or, with none yet / after a reconnect, the member with the smallest id: possibly the newcomer
        // itself, which learns it from these answers) states where we are, and from then on keeps the party in step
        if (!this.d.remote && ((msg.want && this.controller === this.d.me) || (this.controller === null && this.successor() === this.d.me))) {
          this.controller = this.d.me;
          void this.stateNow(false).then(() => this.scheduleTick());
        }
        return;
      case 'state':
        m.title = msg.title;
        return this.onState(e.from, msg, ts, isMe, s);
      case 'wait': {
        if (isMe) return;
        // the party is paused: there is nothing to hold (a jump made while paused loads its picture meanwhile). Kept, it held back
        // the next Play (29 Dec 2026)
        if (this.last && !this.last.playing && !this.d.player.playing()) return;
        // a member whose connection keeps running dry is no longer waited for: the party would stop every few seconds
        const recent = (this.waits.get(e.from) ?? []).filter((t) => this.now() - t < PARTY.waitWindowMs);
        recent.push(this.now());
        this.waits.set(e.from, recent);
        if (recent.length > PARTY.waitMax) {
          if (!this.slowNoted.has(e.from)) {
            this.slowNoted.add(e.from);
            this.system(`${this.displayName(e.from)}'s connection is slow: carrying on, they'll catch up`);
          }
          return;
        }
        this.waiting.set(e.from, this.now());
        if (this.d.player.playing()) {
          this.heldForWait = true;
          this.agreed = { playing: true }; // (it was playing, whoever started it: it goes on once they are ready)
          this.d.player.pause();
        }
        this.emitWaiting();
        if (!this.waitTimer) this.waitTimer = this.setTimer(() => this.waitTimeout(), PARTY.waitMs);
        return;
      }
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
      case 'end':
        // only the one who started the party can end it for everyone
        if (isMe || !m.host) return;
        this.emit({ type: 'ended', by: this.displayName(e.from) });
        return this.stop();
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

  private onState(from: string, s: Extract<PartyMsg, { k: 'state' }>, ts: number, isMe: boolean, relayS = 0) {
    // sent before its sender had seen the newest press: out of date (the press stands)
    if (!s.ctl && s.b !== undefined && s.b < this.ctlS) return;
    // (nor does the "go" after a wait, which nobody pressed: a pause made at the same moment stands)
    if (s.ctl && !s.act && s.b !== undefined && s.b < this.ctlS && sameTitle(this.d.player.title(), s.title)) return;
    if (s.ctl) this.ctlS = Math.max(this.ctlS, relayS);
    if (this.outOfDate(from, s, isMe, relayS)) return;
    const mine = this.d.player.title();
    // a phone remote that has not heard of the episode the party is on: its button still counts, its spot and episode do not
    // (they took everyone back to the episode before)
    if (!isMe && this.members.get(from)?.remote && sameShow(mine, s.title) && !sameTitle(mine, s.title)) {
      if (!s.ctl || (s.act !== 'play' && s.act !== 'pause')) return;
      s = { ...s, title: mine, pos: this.d.player.pos() };
      ts = this.relayNow();
    }
    // a remote plays nothing, so it has nothing to load: it is on whatever episode the screens are on
    const remoteMoves = !!this.d.player.follow && !isMe && sameShow(mine, s.title) && (s.ctl || from === this.controller);
    if (!sameTitle(mine, s.title) && !remoteMoves) {
      // another episode of the same show, from a press or from the one keeping time (a newcomer whose link was for an
      // earlier episode, the party having moved on since): followed, but never another title, and not too often (each
      // move can make this home's server load an episode: a peer must not be able to make it load a whole series)
      const fromCtl = s.ctl || (from === this.controller && !this.members.get(from)?.remote);
      if (!isMe && fromCtl && sameShow(mine, s.title) && this.now() - this.lastEpisodeMove > PARTY.episodeEveryMs) {
        this.lastEpisodeMove = this.now();
        this.controller = from;
        this.moved(s.title, from, relayS);
        this.last = { pos: s.pos, playing: s.playing, ts, title: s.title };
        // (this device's own next word, if it was keeping time, is not said any more: the others took it for the time-keeper's)
        this.scheduleTick();
        this.listen();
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
    this.moved(s.title, from, relayS);
    if (s.ctl || !isMe) this.last = { pos: s.pos, playing: s.playing, ts, title: s.title };
    // (our own message too: if someone else's control came just before it in the relay's order, ours is the one that
    // stands, and this device has to come back to it)
    if (isMe && !s.ctl) return this.scheduleTick();
    if (!isMe) this.listen();
    // where the sender's player is now: its position then, plus the time since (relay clock)
    const elapsed = s.playing ? Math.max(0, (this.relayNow() - ts) / 1000) : 0;
    const target = s.pos + elapsed;
    const p = this.d.player;
    if (p.follow) {
      // a remote: what a screen says is the truth (its own presses show at once, then are confirmed or put right by the screens)
      if (!isMe) p.follow(target, s.playing, s.title);
      if (s.ctl && !isMe) this.emit({ type: 'applied', what: s.act ?? (!s.playing ? 'pause' : 'play'), by: this.displayName(from) });
      return;
    }
    const drift = target - p.pos();
    if (s.ctl || !s.playing) {
      // a press (or a pause): everyone lands on the same frame now
      this.setRate(1);
      // (paused, the spot is exact: everyone shows the same frame; playing, a little lag is allowed and closed by the ticks)
      if (Math.abs(drift) > (s.playing ? PARTY.driftSec : PARTY.pausedSec)) this.jump(target, s.playing);
    } else if (!this.landed() || this.selfStalled || (!p.playing() && this.now() - this.soughtAt < PARTY.landMaxMs)) {
      // still landing the last jump, or loading its first picture (another jump would start that over): left alone
    } else {
      // the time-keeper's tick while playing: a small drift is closed gently (a touch faster or slower) where the player
      // can, a large one (or on players that can't) with a jump. A player that just jumped is left to land first, or a
      // slow one (a TV seeking a 4K file) would be pulled again and again and never play
      const canNudge = !!p.rate && p.playing() && Math.abs(drift) <= PARTY.nudgeMaxSec;
      if (canNudge && Math.abs(drift) > PARTY.nudgeSec) this.setRate(1 + Math.sign(drift) * Math.min(PARTY.nudgeRate, Math.abs(drift) / 10));
      else if (canNudge) this.setRate(1);
      else if (Math.abs(drift) > PARTY.driftSec) {
        this.setRate(1);
        this.jump(target);
      } else this.setRate(1);
    }
    if (s.playing && !p.playing()) {
      if (!this.waiting.size) p.play();
      // (someone is still loading: held for them, and it goes on when they are ready or their time is up. Not held, a Play pressed
      // in that moment was forgotten and everyone stayed paused)
      else this.heldForWait = true;
    }
    // (told even when it isn't playing yet: a player still loading must not start by itself into a paused party)
    if (!s.playing) p.pause();
    if (!s.playing) this.heldForWait = false;
    // (a pause: whoever was waited for has all the time it needs now, and says so again if it still loads after the next Play)
    if (s.ctl && !s.playing && this.waiting.size) {
      this.waiting.clear();
      this.emitWaiting();
      this.checkWaiting();
    }
    if (s.ctl && !isMe) this.emit({ type: 'applied', what: s.act ?? (!s.playing ? 'pause' : 'play'), by: this.displayName(from) });
    if (s.ctl && !isMe) this.confirm();
    this.scheduleTick();
  }
  /** the party is on this episode now: of the same show only (or the first word of which episode it is, when the party was
   *  started before its title's details were in) */
  private moved(t: PartyTitle, by: string, relayS: number) {
    if (sameTitle(this.on, t) || !(sameShow(this.on, t) || (this.on.kind !== t.kind && t.kind === 'show' && this.on.id === t.id))) return;
    if (sameShow(this.on, t)) this.left = { title: this.on, by, s: relayS };
    this.on = t;
    this.emit({ type: 'title', title: t });
  }
  /** a word about another episode, said before its sender knew the party had moved on: the two crossed on the way. Followed, it took
   *  the one who had just picked the next episode back to the old one, while everyone else went on (29 Dec 2026, live) */
  private outOfDate(from: string, s: Extract<PartyMsg, { k: 'state' }>, isMe: boolean, relayS: number): boolean {
    const l = this.left;
    if (!l) return false;
    if (isMe && s.ctl && l.s === Infinity && sameTitle(s.title, this.on)) l.s = relayS;
    // (the one who moved it may go back again, and a phone remote's button counts whatever episode it is on: see onState)
    if (from === l.by || this.members.get(from)?.remote || !sameShow(this.on, s.title) || sameTitle(this.on, s.title)) return false;
    // whatever comes before this device's own word comes before it for everyone: its own stands
    if (l.s === Infinity) return true;
    return sameTitle(l.title, s.title) && s.b !== undefined && s.b < l.s;
  }
  /** a play or pause seen on this player is news for the party: not when the party is already there. A film that starts by
   *  itself once it has loaded (someone joining late, a new stream after a long pause or a quality change) is only catching
   *  up; sent as a press, it pulled everyone to its own spot */
  isNews(playing: boolean): boolean {
    if (this.alone) return true;
    return this.last ? this.last.playing !== playing : this.controller === this.d.me;
  }
  /** this player has just opened, or its film is ready now: to where the party is (what it was told before that was lost) */
  catchUp(): void {
    const l = this.last;
    const p = this.d.player;
    if (!l || this.stopped || p.follow || this.controller === this.d.me || !sameTitle(p.title(), l.title)) return;
    const target = l.pos + (l.playing ? Math.max(0, (this.relayNow() - l.ts) / 1000) : 0);
    // (its picture is here now: the time that took is what the next jump has to allow for)
    if (this.landing && p.playing()) this.lead = Math.min(PARTY.leadMaxSec, Math.max(0, (this.now() - this.landing.at) / 1000 - Math.max(0, p.pos() - this.landing.target)));
    if (Math.abs(target - p.pos()) > (l.playing ? PARTY.driftSec : PARTY.pausedSec)) this.jump(target, l.playing);
    if (!l.playing) p.pause();
    else if (!p.playing() && !this.waiting.size && !this.selfStalled) p.play();
  }
  /** others are here and one of them keeps the time: a player that opens now follows, it says nothing of its own start */
  get following(): boolean {
    return this.controller !== this.d.me && !this.alone;
  }
  /** nobody else is here. Someone still being let in to another's party does not know yet, so is not (a film that started
   *  before the connection was up was kept as a press, and sent to everyone once it was) */
  private get alone(): boolean {
    return this.members.size <= 1 && this.relayPeers.length <= 1 && (this.wasLive || !!this.d.host);
  }
  /** what the party is doing, as last heard (null: nothing heard, or this device keeps the time itself) */
  wants(): boolean | null {
    return this.last && this.controller !== this.d.me && !this.waiting.size ? this.last.playing : null;
  }
  /** someone else pressed: the one keeping time says, a moment later, what its picture really did (a remote's button and clock
   *  follow that, so they never show "playing" while the film stands still: a TV still loading, a lobby with no player yet) */
  private confirm() {
    if (this.d.remote || this.controller !== this.d.me) return;
    if (this.confirmTimer) this.clearTimer(this.confirmTimer);
    this.confirmTimer = this.setTimer(() => {
      this.confirmTimer = null;
      if (this.stopped || this.controller !== this.d.me || this.selfStalled) return;
      void this.stateNow(false).then(() => this.scheduleTick());
    }, PARTY.confirmMs);
  }
  private jump(target: number, ahead = true) {
    // a player that is slow to land a jump (a TV) is sent as far ahead as it takes it, so it lands where the party is then
    const playing = this.d.player.playing();
    const to = target + (ahead && playing ? this.lead : 0);
    // (a jump while paused has nothing to land: the spot is shown when play comes, and nothing can be learned from it)
    this.landing = ahead && playing ? { target: to, at: this.now() } : null;
    this.soughtAt = this.now();
    this.d.player.seek(to);
  }
  /** the last jump has landed: the picture moves again (or it has been long enough). Learns how long landing takes */
  private landed(): boolean {
    const l = this.landing;
    if (!l) return true;
    const p = this.d.player;
    const waited = this.now() - l.at;
    const moved = p.pos() - l.target;
    if (waited < PARTY.settleMs && !(p.playing() && moved > 0.25)) return false;
    // (not playing at all: still loading, on browsers that hold play back until there is a picture)
    if (!(p.playing() && moved >= 0.25) && waited < PARTY.landMaxMs) return false;
    if (p.playing() && moved >= 0 && !this.nudging) {
      // it took `waited` to move `moved`: the rest was spent landing
      const lag = Math.max(0, waited / 1000 - moved);
      this.lead = Math.min(PARTY.leadMaxSec, lag);
    }
    this.landing = null;
    return true;
  }
  private setRate(r: number) {
    const p = this.d.player;
    if (!p.rate) return;
    const nudge = Math.abs(r - 1) > 1e-3;
    if (!nudge && !this.nudging) return;
    this.nudging = nudge;
    p.rate(r);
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
    if (this.stopped || this.controller !== this.d.me || !this.d.player.playing() || this.selfStalled) return;
    this.tickTimer = this.setTimer(() => {
      this.tickTimer = null;
      void this.stateNow(false).then(() => this.scheduleTick());
    }, PARTY.tickMs);
  }
  /** someone else keeps the time and has just spoken: heard from again before long, or its last word no longer counts. A speed
   *  set to close a small drift would otherwise stay for good, and the party drift apart with nobody noticing */
  private listen() {
    if (this.silentTimer) this.clearTimer(this.silentTimer);
    this.silentTimer = this.setTimer(() => {
      this.silentTimer = null;
      if (this.stopped || this.controller === this.d.me) return;
      this.setRate(1);
      // (if several take over at once, they settle on one: see onState)
      if (this.d.remote || !this.last?.playing) return;
      // (not able to now, a film still loading or a wait: looked at again)
      if (this.status !== 'live' || !this.d.player.playing() || this.selfStalled || this.waiting.size || !sameTitle(this.on, this.d.player.title())) return this.listen();
      this.controller = this.d.me;
      void this.stateNow(false).then(() => this.scheduleTick());
    }, PARTY.silentMs);
  }
  private stateNow(ctl: boolean, playing = this.d.player.playing() || this.heldForWait, act?: 'play' | 'pause' | 'seek'): Promise<boolean> {
    // (only the one keeping time says where the party is: it may have changed hands since this was asked for)
    // (nor does a player still on the episode the party has just left: its page is on the way to the next one)
    const old = () => !this.d.remote && sameShow(this.on, this.d.player.title()) && !sameTitle(this.on, this.d.player.title());
    return this.send(() => ((!ctl && this.controller !== this.d.me) || old() ? null : { k: 'state', playing, pos: Math.max(0, this.d.player.pos()), title: this.d.player.title(), ctl, b: this.ctlS, ...(act ? { act } : {}) }));
  }

  /** this device's player started or stopped by itself: the controller states it at once (and keeps ticking). Holding for
   *  someone whose picture ran dry is not a pause: said as one, it stopped that person's player too, for good */
  restate(): void {
    if (this.stopped || this.controller !== this.d.me || this.selfStalled || this.heldForWait) return;
    void this.stateNow(false).then(() => this.scheduleTick());
  }

  // ---------------------------------------------------------------- local actions (the user pressed something)
  private press(act: 'play' | 'pause' | 'seek', playing?: boolean) {
    // the episode the party has just left is closing here: what its player still does is nobody's press
    const t = this.d.player.title();
    if (sameShow(this.on, t) && !sameTitle(this.on, t)) return;
    // a press is the party's newest word: this player stops being nudged, and keeps its own spot
    this.setRate(1);
    this.landing = null;
    this.last = { pos: Math.max(0, this.d.player.pos()), playing: playing ?? this.d.player.playing(), ts: this.relayNow(), title: this.d.player.title() };
    // (the spot of the press itself: by the time it is sealed, someone else's word may have moved this player)
    const { pos, playing: was } = this.last;
    void this.send(() => ({ k: 'state', playing: was, pos, title: this.d.player.title(), ctl: true, b: this.ctlS, act })).then((ok) => {
      if (!ok && !this.stopped) this.pending = { act, at: this.now() };
    });
  }
  localPlay(): void {
    this.press('play', true);
  }
  localPause(): void {
    this.press('pause', false);
  }
  localSeek(): void {
    this.press('seek');
  }
  /** this player ran dry: the others wait for it (up to PARTY.waitMs), and it keeps no time meanwhile (its clock stands still) */
  localStall(): void {
    // (paused: nobody is held up by a picture that loads now)
    if (this.last && !this.last.playing) return;
    this.selfStalled = true;
    if (this.tickTimer) this.clearTimer(this.tickTimer);
    this.tickTimer = null;
    void this.send({ k: 'wait' });
  }
  localReady(): void {
    const was = this.selfStalled;
    this.selfStalled = false;
    void this.send({ k: 'ready' });
    // the one keeping time is playing again: it says where it is at once, which is the others' "go"
    if (was && this.controller === this.d.me) void this.stateNow(false).then(() => this.scheduleTick());
    else this.scheduleTick();
  }
  /** a player opened here. On another episode than the party's (Next episode, autoplay): the party follows. Nothing is said when
   *  the party is there already (this home is the one following), or when the player can't name its episode yet */
  localTitle(): void {
    const t = this.d.player.title();
    this.members.get(this.d.me)!.title = t;
    if (this.d.player.follow || sameTitle(this.on, t)) return;
    if (!sameShow(this.on, t)) return this.moved(t, this.d.me, 0);
    this.moved(t, this.d.me, Infinity);
    this.last = { pos: Math.max(0, this.d.player.pos()), playing: true, ts: this.relayNow(), title: t };
    // (playing: it is about to; "paused" would hold the others on their first frame)
    void this.stateNow(true, true).then((ok) => {
      if (!ok && this.left?.s === Infinity) this.left.s = 0;
    });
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

/** another episode of the same show */
export function sameShow(a: PartyTitle, b: PartyTitle): boolean {
  return a.kind === 'show' && b.kind === 'show' && a.id === b.id && b.season !== undefined && b.episode !== undefined;
}

