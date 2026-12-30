// Watch party sync across many devices at once (web/src/party/engine.ts over the real relay room logic, relay/room.ts).
// Unlike tests/unit/party.test.ts this network is realistic: every link has its own latency and jitter (in order, like a
// WebSocket), every device has its own wall clock (a TV or phone minutes off), players have their own quirks (a Fire TV
// that takes seconds to land a seek and can't change speed, a phone remote that plays nothing, media clocks that run a
// little fast or slow), and sealing takes a varying time (so two messages sent back to back finish in either order).
// After every scenario all the screens must be on the same frame (within what a viewer can't tell apart) and agree on
// playing / paused.
import { describe, expect, it } from 'vitest';
import { decodeInvite, encodeInvite, envelopeOk, ownerTag, PARTY, type PartyEnvelope, type PartyInvite, type PartyTitle, type RelayFrame } from '../../shared/party';
import { admit, farewell, receive, welcome, type Peer, type RoomHost } from '../../relay/room';
import { newRoomId, newRoomKey, newSenderId, type Sealer } from '../../web/src/party/crypto';
import { PartyEngine, type PartyEvent, type PartyPlayer, type SocketLike } from '../../web/src/party/engine';
import { ghostPlayer } from '../../web/src/party/ghost';

// ---------------------------------------------------------------- deterministic randomness
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

// ---------------------------------------------------------------- one clock for the world, timers on it
class World {
  t = 1_800_000_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private n = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.timers.push({ at: this.t + Math.max(0, ms), fn, id });
    return id;
  };
  clear = (h: unknown) => void (this.timers = this.timers.filter((x) => x.id !== h));
  async advance(ms: number) {
    await settle(); // what was started before this call happens now, not after the clock moves
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.t = next.at;
      next.fn();
      await settle();
    }
    this.t = end;
    await settle();
  }
}
/** every promise chain that can run now has run (a macrotask comes after all of them) */
const settle = async () => {
  for (let i = 0; i < 2; i++) await new Promise((r) => setImmediate(r));
};

// ---------------------------------------------------------------- the relay and the links to it
interface Link {
  /** one-way latency, ms (jitter on top) */
  ms: number;
  jitter: number;
}
class Relay {
  peers = new Map<Sock, Peer>();
  seq = 0;
  down = false;
  constructor(
    private w: World,
    private rand: () => number,
  ) {}
  host(): RoomHost {
    return { peers: () => [...this.peers.values()], now: () => this.w.t, nextSeq: () => ++this.seq };
  }
  delay(l: Link) {
    return l.ms + this.rand() * l.jitter;
  }
  connect(link: Link): (url: string) => SocketLike {
    return () => {
      const s = new Sock(this, this.w, link);
      this.w.set(() => {
        if (this.down || s.closed) return s.drop();
        const h = this.host();
        const a = admit(h, h.peers());
        if ('refuse' in a) {
          s.down(a.refuse);
          return s.drop();
        }
        const peer: Peer = { state: a.state, send: (f) => s.down(f), close: () => s.drop(), save: () => undefined };
        this.peers.set(s, peer);
        welcome(h, peer);
      }, this.delay(link));
      return s;
    };
  }
  kill() {
    this.down = true;
    for (const s of [...this.peers.keys()]) s.drop();
  }
}
/** a WebSocket over a link with latency: frames keep their order each way */
class Sock implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  /** the link silently stopped (a phone asleep, NAT dropped it): nothing arrives, nothing is noticed */
  dead = false;
  private upAt = 0;
  private downAt = 0;
  constructor(
    private r: Relay,
    private w: World,
    private link: Link,
  ) {}
  down(f: RelayFrame) {
    if (this.closed || this.dead) return;
    const data = JSON.stringify(f);
    this.downAt = Math.max(this.downAt, this.w.t + this.r.delay(this.link));
    this.w.set(() => !this.closed && !this.dead && this.onmessage?.({ data }), this.downAt - this.w.t);
  }
  send(data: string) {
    if (this.closed) throw new Error('closed');
    if (this.dead) return;
    this.upAt = Math.max(this.upAt, this.w.t + this.r.delay(this.link));
    this.w.set(() => {
      const p = this.r.peers.get(this);
      if (p && !this.dead) receive(this.r.host(), p, data);
    }, this.upAt - this.w.t);
  }
  close() {
    // (what was sent before the close still arrives, like a real WebSocket)
    this.w.set(() => this.drop(), Math.max(0, this.upAt - this.w.t) + 1);
  }
  drop() {
    if (this.closed) return;
    this.closed = true;
    const p = this.r.peers.get(this);
    if (p) {
      farewell(this.r.host(), p);
      this.r.peers.delete(this);
    }
    queueMicrotask(() => this.onclose?.());
  }
}

// ---------------------------------------------------------------- players
interface Quirks {
  /** a seek takes this long to land (the picture holds meanwhile): a Fire TV seeking a 4K file */
  seekLagMs?: number;
  /** the player can play a touch faster / slower (browsers: yes; the TV's native player in this test: no) */
  canRate?: boolean;
  /** its media clock runs this much fast (+) or slow (−): 0.002 = 7 s an hour */
  clockError?: number;
  /** play does nothing yet: a TV still on its lobby (no player open) or still loading its picture */
  ignoresPlay?: boolean;
}
class SimPlayer implements PartyPlayer {
  private base = 0;
  private since: number;
  private landAt = 0;
  isPlaying = false;
  seeks = 0;
  speed = 1;
  rate?: (r: number) => void;
  constructor(
    private w: World,
    public t: PartyTitle,
    private q: Quirks = {},
  ) {
    this.since = w.t;
    if (q.canRate) this.rate = (r: number) => this.setSpeed(r);
  }
  private advanceBase() {
    const from = Math.max(this.since, this.landAt);
    if (this.isPlaying && this.w.t > from) this.base += ((this.w.t - from) / 1000) * this.speed * (1 + (this.q.clockError ?? 0));
    this.since = this.w.t;
  }
  private setSpeed(r: number) {
    this.advanceBase();
    this.speed = r;
  }
  pos() {
    const from = Math.max(this.since, this.landAt);
    return this.base + (this.isPlaying && this.w.t > from ? ((this.w.t - from) / 1000) * this.speed * (1 + (this.q.clockError ?? 0)) : 0);
  }
  playing() {
    return this.isPlaying;
  }
  play() {
    if (this.isPlaying || this.q.ignoresPlay) return;
    this.advanceBase();
    this.isPlaying = true;
  }
  pause() {
    this.advanceBase();
    this.isPlaying = false;
  }
  seek(sec: number) {
    this.seeks++;
    this.base = sec;
    this.since = this.w.t;
    this.landAt = this.w.t + (this.q.seekLagMs ?? 0);
  }
  /** the viewer's own jump (not the party's) */
  userSeek(sec: number) {
    this.seek(sec);
  }
  title() {
    return this.t;
  }
}

/** the phone remote's real stand-in player (web/src/party/ghost.ts) on this world's clock, with the test's extras */
function remoteGhost(w: World, dev: Device): SimPlayer {
  const g = ghostPlayer(dev.title ?? MOVIE, () => w.t + (dev.skew ?? 0));
  return Object.assign(g, { speed: 1, seeks: 0, userSeek: (s: number) => g.seek(s) }) as unknown as SimPlayer;
}

/** sealing that takes a varying time (WebCrypto is async): back-to-back messages finish in either order. (The real
 *  cipher is tested in party.test.ts; here it would finish on its own thread, outside this test's clock.) */
function jitterySealer(rand: () => number): Sealer {
  const enc = (s: string) => Buffer.from(s).toString('base64url');
  return {
    seal: async (e: PartyEnvelope) => {
      for (let i = Math.floor(rand() * 6); i > 0; i--) await Promise.resolve();
      return enc(JSON.stringify(e));
    },
    open: async (d: string) => {
      try {
        const e = JSON.parse(Buffer.from(d, 'base64url').toString()) as unknown;
        return envelopeOk(e) ? e : null;
      } catch {
        return null;
      }
    },
  } as unknown as Sealer;
}

const MOVIE: PartyTitle = { kind: 'movie', id: 'tmdb-movie-603', name: 'The Matrix', durationSec: 8160 };
const show = (s: number, e: number): PartyTitle => ({ kind: 'show', id: 'tmdb-tv-1399', name: 'Show', season: s, episode: e });

interface Device {
  name: string;
  link?: Link;
  /** this device's wall clock is off by this much (ms) */
  skew?: number;
  quirks?: Quirks;
  remote?: boolean;
  host?: boolean;
  title?: PartyTitle;
  /** its sender id (a split between two time-keepers is settled by the smaller one) */
  me?: string;
}
interface Member {
  dev: Device;
  player: SimPlayer;
  engine: PartyEngine;
  events: PartyEvent[];
  link: Link;
}

async function world(devices: Device[], seed = 7) {
  const w = new World();
  const rand = rng(seed);
  const relay = new Relay(w, rand);
  const room = newRoomId();
  const key = newRoomKey();
  const invite: PartyInvite = { v: 1, r: 'wss://relay.test', i: room, k: key, t: devices[0]?.title ?? MOVIE, h: 'Edison', x: w.t + PARTY.inviteMs };
  const people: Member[] = [];
  const join = async (dev: Device) => {
    // a remote plays nothing: the app's own stand-in, which shows what the screens say
    const player = dev.remote ? remoteGhost(w, dev) : new SimPlayer(w, dev.title ?? MOVIE, dev.quirks);
    const events: PartyEvent[] = [];
    const link = { ...(dev.link ?? { ms: 40, jitter: 30 }) };
    const engine = new PartyEngine({
      invite,
      name: dev.name,
      me: dev.me ?? newSenderId(),
      sealer: jitterySealer(rand),
      player,
      remote: dev.remote,
      host: dev.host,
      connect: relay.connect(link),
      now: () => w.t + (dev.skew ?? 0),
      setTimer: w.set,
      clearTimer: w.clear,
      onEvent: (e) => events.push(e),
    });
    engine.start();
    const m = { dev, player, engine, events, link };
    people.push(m);
    await w.advance(1500);
    return m;
  };
  for (const d of devices) await join(d);
  /** every screen (not remotes) on the same frame, and all agree on playing */
  const spread = () => {
    const screens = people.filter((p) => !p.dev.remote && p.engine.status === 'live');
    const pos = screens.map((p) => p.player.pos());
    return { spread: Math.max(...pos) - Math.min(...pos), playing: [...new Set(screens.map((p) => p.player.playing()))] };
  };
  return { w, relay, people, invite, join, spread, rand };
}

const press = async (w: World, m: Member, what: 'play' | 'pause' | 'seek', at?: number) => {
  if (what === 'play') {
    m.player.play();
    m.engine.localPlay();
  } else if (what === 'pause') {
    m.player.pause();
    m.engine.localPause();
  } else {
    m.player.userSeek(at ?? 0);
    m.engine.localSeek();
  }
  await w.advance(1);
};

// a home's devices: what each screen is like
const DESKTOP: Device = { name: 'Edison', link: { ms: 15, jitter: 10 }, quirks: { canRate: true }, host: true };
const FIRE_TV: Device = { name: 'Sam', link: { ms: 60, jitter: 80 }, quirks: { seekLagMs: 2200, clockError: -0.003 } };
const SAFARI_PHONE: Device = { name: 'Ana', link: { ms: 120, jitter: 150 }, skew: -7 * 60_000, quirks: { canRate: true, clockError: 0.002 } };
const IPAD: Device = { name: 'Lee', link: { ms: 35, jitter: 40 }, skew: 95_000, quirks: { canRate: true, seekLagMs: 600 } };
const PHONE_REMOTE: Device = { name: 'Sam', link: { ms: 90, jitter: 120 }, remote: true };

describe('watch party sync across devices', () => {
  const SEEDS = (process.env.PARTY_SEEDS ?? '7,11,23,42,97,1234').split(',').map(Number);
  it.each(SEEDS)('desktop, Fire TV, Safari phone (clock 7 min slow), iPad (clock fast) and a phone remote stay on one frame through presses from everyone (seed %i)', async (seed) => {
    const { w, people, spread, rand } = await world([DESKTOP, FIRE_TV, SAFARI_PHONE, IPAD, PHONE_REMOTE], seed);
    const [desk, tv, phone, ipad, remote] = people;
    for (const p of people) expect(p.engine.status).toBe('live');
    for (const p of people) expect(p.engine.members.size).toBe(5);
    await press(w, desk, 'play');
    await w.advance(5000);
    expect(spread().playing).toEqual([true]);
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
    // 20 rounds: someone random presses something random, then a minute of playing
    const who = [desk, tv, phone, ipad, remote];
    for (let round = 0; round < 20; round++) {
      const m = who[Math.floor(rand() * who.length)];
      const r = rand();
      if (r < 0.35) await press(w, m, m.player.playing() ? 'pause' : 'play');
      else await press(w, m, 'seek', 60 + rand() * 6000);
      if (!people.some((p) => p.player.playing())) await press(w, desk, 'play');
      await w.advance(15_000 + rand() * 45_000);
      const s = spread();
      expect(s.playing, `round ${round}: everyone agrees on playing`).toHaveLength(1);
      expect(s.spread, `round ${round} (${m.dev.name}${m.dev.remote ? ' remote' : ''} ${r < 0.35 ? 'play/pause' : 'seek'}): every screen on the same frame: ${people.map((p) => `${p.dev.name}${p.dev.remote ? '(r)' : ''}=${p.player.pos().toFixed(2)}${p.player.playing() ? '' : ' paused'} x${p.player.speed.toFixed(3)}`).join(', ')}`).toBeLessThan(PARTY.driftSec);
    }
    // nobody's messages were thrown away for their clock
    expect(phone.events.some((e) => e.type === 'applied')).toBe(true);
    expect(ipad.events.some((e) => e.type === 'applied')).toBe(true);
  }, 60_000);

  it('screens whose media clocks run fast or slow are kept together over two hours, gently where they can (no jumps)', async () => {
    const { w, people, spread } = await world([
      { ...DESKTOP, quirks: { canRate: true, clockError: 0.004 } },
      { ...SAFARI_PHONE, quirks: { canRate: true, clockError: -0.004 } },
      { ...IPAD, quirks: { canRate: true, clockError: 0.002 } },
    ]);
    await press(w, people[0], 'play');
    const seeksBefore = people.map((p) => p.player.seeks);
    let worst = 0;
    for (let i = 0; i < 120; i++) {
      await w.advance(60_000);
      worst = Math.max(worst, spread().spread);
    }
    expect(worst).toBeLessThan(0.75);
    // browsers that can change speed never had to jump for it
    expect(people.map((p, i) => p.player.seeks - seeksBefore[i])).toEqual([0, 0, 0]);
    for (const p of people) expect(p.player.speed).toBeGreaterThan(0.9);
  }, 60_000);

  it('a Fire TV that takes seconds to land a seek is not pulled again and again (no seek loop)', async () => {
    const { w, people, spread } = await world([DESKTOP, { ...FIRE_TV, quirks: { seekLagMs: 3500 } }]);
    const [desk, tv] = people;
    await press(w, desk, 'play');
    await w.advance(2000);
    await press(w, desk, 'seek', 3000);
    const before = tv.player.seeks;
    await w.advance(60_000);
    // one jump for the press, at most one more to tidy up after it landed
    expect(tv.player.seeks - before).toBeLessThanOrEqual(2);
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
  }, 30_000);

  it('a press and a chat line sent back to back both arrive (sealing out of order used to drop one as a replay)', async () => {
    const { w, people } = await world([DESKTOP, SAFARI_PHONE, IPAD], 11);
    const [desk, phone, ipad] = people;
    for (let i = 0; i < 15; i++) {
      await w.advance(800);
      void desk.engine.chat(`line ${i}`);
      desk.player.pause();
      desk.engine.localPause();
      desk.player.play();
      desk.engine.localPlay();
    }
    await w.advance(3000);
    for (const m of [phone, ipad]) {
      expect(m.engine.chatLines.filter((l) => l.text.startsWith('line ')).map((l) => l.text)).toEqual(Array.from({ length: 15 }, (_, i) => `line ${i}`));
      expect(m.player.playing()).toBe(true);
    }
  }, 30_000);

  it('a phone that slept with the party open notices its dead connection and comes back in step', async () => {
    const { w, people, relay, spread } = await world([DESKTOP, SAFARI_PHONE]);
    const [desk, phone] = people;
    await press(w, desk, 'play');
    // the phone's link dies silently: no close, nothing arrives
    const sock = [...relay.peers.keys()].find((s) => relay.peers.get(s) && (s as unknown as { link: Link }).link === phone.link)!;
    sock.dead = true;
    await press(w, desk, 'seek', 2400);
    await w.advance(60_000);
    expect(phone.engine.status).toBe('live');
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
    // waking the page checks at once (not at the next ping)
    const sock2 = [...relay.peers.keys()].find((s) => (s as unknown as { link: Link }).link === phone.link)!;
    sock2.dead = true;
    await press(w, desk, 'seek', 4000);
    phone.engine.wake();
    await w.advance(PARTY.pongMs + 3000);
    expect(phone.engine.status).toBe('live');
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
  }, 30_000);

  it('a pause pressed while the connection was down still pauses everyone once it is back', async () => {
    const { w, people, relay } = await world([DESKTOP, IPAD]);
    const [desk, ipad] = people;
    await press(w, desk, 'play');
    relay.kill();
    await w.advance(100);
    await press(w, ipad, 'pause');
    relay.down = false;
    await w.advance(5000);
    expect(ipad.engine.status).toBe('live');
    expect(desk.player.playing()).toBe(false);
    expect(Math.abs(desk.player.pos() - ipad.player.pos())).toBeLessThan(PARTY.driftSec);
  }, 30_000);

  it('the time-keeper stalling makes the others wait, and they go again the moment it plays (not 12 s later)', async () => {
    const { w, people, spread } = await world([DESKTOP, IPAD, SAFARI_PHONE]);
    const [desk, ipad, phone] = people;
    await press(w, desk, 'play');
    await w.advance(5000);
    expect(desk.engine.controller).toBe((desk.engine as unknown as { d: { me: string } }).d.me);
    desk.player.pause(); // the picture ran dry
    desk.engine.localStall();
    await w.advance(1000);
    expect(ipad.player.playing()).toBe(false);
    expect(phone.player.playing()).toBe(false);
    await w.advance(2000);
    desk.player.play();
    desk.engine.localReady();
    await w.advance(800);
    expect(ipad.player.playing()).toBe(true);
    expect(phone.player.playing()).toBe(true);
    await w.advance(10_000);
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
  }, 30_000);

  it('someone on a slow connection that keeps running dry is waited for three times, then the party carries on', async () => {
    const { w, people } = await world([DESKTOP, FIRE_TV]);
    const [desk, tv] = people;
    await press(w, desk, 'play');
    let pausesForTv = 0;
    for (let i = 0; i < 6; i++) {
      tv.engine.localStall();
      await w.advance(400);
      if (!desk.player.playing()) pausesForTv++;
      tv.engine.localReady();
      await w.advance(9000);
    }
    expect(pausesForTv).toBe(PARTY.waitMax);
    expect(desk.engine.chatLines.some((l) => /connection is slow/.test(l.text))).toBe(true);
  }, 30_000);

  // live, 29 Dec 2026: the host's own next word was still on a timer when the guest took over. With the host's id the smaller one the
  // guest gave the time back to it, the host thought the guest had it, and nobody kept time: the guest stayed at 94 % speed for good
  it.each([
    ['host', '0'.repeat(16), 'z'.repeat(16)],
    ['guest', 'z'.repeat(16), '0'.repeat(16)],
  ])('the next episode picked by a guest: one keeps the time after it, and all stay together (the %s has the smaller id)', async (_who, hostId, guestId) => {
    const { w, people, spread } = await world([{ ...DESKTOP, title: show(1, 1), me: hostId }, { ...IPAD, quirks: { canRate: true }, title: show(1, 1), me: guestId }]);
    const [host, guest] = people;
    await press(w, host, 'play');
    await w.advance(PARTY.tickMs * 2 + 2500); // (the host's next word is due in a moment)
    const opens = (m: Member, at: number) => {
      m.player.t = show(1, 2);
      m.player.seek(at);
      m.player.play();
      m.engine.localTitle();
    };
    opens(guest, 0);
    await w.advance(900);
    expect(host.events.filter((e) => e.type === 'navigate')).toHaveLength(1);
    opens(host, 0);
    host.engine.catchUp();
    await w.advance(20_000);
    expect(host.engine.controller).toBe(guest.engine.controller);
    for (let i = 0; i < 6; i++) {
      await w.advance(10_000);
      expect(spread().spread).toBeLessThan(0.6);
    }
  }, 30_000);

  // live, 30 Dec 2026 (update 104): what the host said about the old episode crossed the guest's "next episode" on the way. The guest took it
  // for the party's word and went back, while the host went on: the two had swapped episodes
  it.each([
    ['the regular word of the one keeping time', 'tick'],
    ['a pause', 'pause'],
    ['a jump', 'seek'],
    ['the "go" after a wait', 'go'],
  ])('the next episode, crossed by %s about the old one: nobody goes back', async (_what, kind) => {
    for (const [hostId, guestId] of [['0'.repeat(16), 'z'.repeat(16)], ['z'.repeat(16), '0'.repeat(16)]])
      for (let early = -300; early <= 300; early += 20) {
        const { w, people } = await world([{ ...DESKTOP, title: show(1, 1), me: hostId }, { ...IPAD, skew: 0, title: show(1, 1), me: guestId }, { ...DESKTOP, name: 'Third', host: false, title: show(1, 1) }]);
        const [host, guest] = people;
        await press(w, host, 'play');
        await w.advance(PARTY.tickMs * 2 + 1000);
        const opens = (m: Member, t: PartyTitle) => {
          m.player.t = t;
          m.player.seek(0);
          m.player.play();
          m.engine.localTitle();
          m.engine.catchUp();
        };
        // (every page opens the episode it is sent to a moment later, like the real one)
        const seen = new Map<Member, number>();
        const follow = () => {
          for (const m of people) {
            const n = m.events.filter((e) => e.type === 'navigate') as { title: PartyTitle }[];
            if (n.length > (seen.get(m) ?? 0)) {
              seen.set(m, n.length);
              const t = n.at(-1)!.title;
              w.set(() => opens(m, t), 400);
            }
          }
        };
        const says = () => {
          const e = host.engine as unknown as { stateNow: (ctl: boolean, playing?: boolean) => Promise<boolean> };
          if (kind === 'tick') void e.stateNow(false);
          else if (kind === 'go') void e.stateNow(true, true);
          else if (kind === 'pause') (host.player.pause(), host.engine.localPause());
          else (host.player.userSeek(300), host.engine.localSeek());
        };
        w.set(says, 300 + early);
        w.set(() => opens(guest, show(1, 2)), 300);
        for (let i = 0; i < 400; i++) {
          await w.advance(50);
          follow();
        }
        expect(people.map((m) => m.player.t.episode), `${kind} ${early} ms after, host ${hostId[0]}`).toEqual([2, 2, 2]);
        expect(guest.events.filter((e) => e.type === 'navigate')).toHaveLength(0);
        expect(people.map((m) => m.player.playing())).toEqual([true, true, true]);
      }
  }, 60_000);

  it('a time-keeper that says nothing any more: nobody is left at the wrong speed, and someone who plays takes over', async () => {
    const { w, people, spread } = await world([DESKTOP, { ...SAFARI_PHONE, skew: 0 }, { ...IPAD, skew: 0 }]);
    const [desk, phone, ipad] = people;
    await press(w, desk, 'play');
    await w.advance(5000);
    // the one keeping time is still in the party, but silent (an older version, a page the device put to sleep)
    (desk.engine as unknown as { scheduleTick: () => void }).scheduleTick = () => undefined;
    phone.player.rate!(0.94);
    (phone.engine as unknown as { nudging: boolean }).nudging = true;
    await w.advance(PARTY.silentMs + PARTY.tickMs * 3);
    const deskId = (desk.engine as unknown as { d: { me: string } }).d.me;
    expect(phone.engine.controller).toBe(ipad.engine.controller);
    expect(phone.engine.controller).not.toBe(deskId);
    await w.advance(60_000);
    expect(Math.abs(phone.player.pos() - ipad.player.pos())).toBeLessThan(0.6);
    expect(spread().playing).toEqual([true]);
  }, 30_000);

  // live, 29 Dec 2026: a pause moved one screen a little (a jump that loads for seconds in a 4K film); the others noted it as someone
  // to wait for, and the Play after it was forgotten on every one of them
  it.each([['still loading when the party is paused', true], ['loading because of the pause', false]])('someone %s: the next Play starts everyone, however long it loads', async (_what, before) => {
    for (const loads of [500, 6000, 40_000]) {
      const { w, people, spread } = await world([DESKTOP, { ...IPAD, skew: 0 }, FIRE_TV]);
      const [desk, ipad, tv] = people;
      await press(w, desk, 'play');
      await w.advance(5000);
      if (before) ipad.engine.localStall();
      if (before) await w.advance(500);
      await press(w, desk, 'pause');
      await w.advance(1500);
      if (!before) ipad.engine.localStall();
      await w.advance(700);
      // (a jump and Play in one go: the jump's own word, still "paused", comes back to the TV after its Play)
      tv.player.userSeek(600);
      tv.engine.localSeek();
      tv.player.play();
      tv.engine.localPlay();
      await w.advance(loads);
      ipad.engine.localReady();
      await w.advance(4000);
      expect(spread().playing, `loading for ${loads} ms`).toEqual([true]);
      await w.advance(10_000);
      expect(spread().spread).toBeLessThan(PARTY.driftSec + 0.25);
    }
  }, 30_000);

  it('Play pressed while someone is still loading: held for them, and everyone goes on when they are ready or their time is up', async () => {
    for (const ready of [true, false]) {
      const { w, people, spread } = await world([DESKTOP, { ...IPAD, skew: 0 }, FIRE_TV]);
      const [desk, ipad, tv] = people;
      // (as an older version sends it: also while the party is paused)
      for (const p of [desk, tv]) (p.engine as unknown as { waiting: Map<string, number> }).waiting.set((ipad.engine as unknown as { d: { me: string } }).d.me, w.t);
      for (const p of [desk, tv]) (p.engine as unknown as { waitTimer: unknown }).waitTimer = w.set(() => (p.engine as unknown as { waitTimeout: () => void }).waitTimeout(), PARTY.waitMs);
      await press(w, desk, 'play');
      await w.advance(2000);
      if (ready) ipad.engine.localReady();
      await w.advance(PARTY.tickMs + (ready ? 500 : PARTY.waitMs));
      expect(spread().playing).toEqual([true]);
    }
  }, 30_000);

  it('someone who joins with an old link is brought to the episode the party is on now', async () => {
    const { w, people, join } = await world([{ ...DESKTOP, title: show(1, 5) }]);
    await press(w, people[0], 'play');
    const late = await join({ ...IPAD, title: show(1, 2) });
    await w.advance(PARTY.tickMs * 2);
    expect(late.events.find((e) => e.type === 'navigate')).toEqual({ type: 'navigate', title: show(1, 5) });
  }, 30_000);

  it('the host ends the party: every device leaves and drops the chat; nobody else can end it', async () => {
    const { w, people } = await world([DESKTOP, IPAD, PHONE_REMOTE]);
    const [desk, ipad, remote] = people;
    void ipad.engine.chat('see you');
    await w.advance(1000);
    expect(remote.engine.chatLines.length).toBeGreaterThan(0);
    expect([...remote.engine.members.values()].map((x) => `${x.name}${x.host ? ' host' : ''}`).sort()).toEqual(['Edison host', 'Lee', 'Sam']);
    // someone who didn't start it can't end it for the rest: only they leave
    await ipad.engine.endForAll();
    await w.advance(1000);
    expect(desk.engine.status).toBe('live');
    // (it said goodbye: the others know at once, not when the relay notices)
    expect(desk.engine.chatLines.some((l) => l.text === 'Lee left')).toBe(true);
    expect(ipad.engine.chatLines).toHaveLength(0);
    // the host can
    await desk.engine.endForAll();
    await w.advance(1000);
    for (const m of [desk, remote]) {
      expect(m.engine.status, `${m.dev.name}: ${[...m.engine.members.values()].map((x) => `${x.name}${x.host ? ' host' : ''}`).join(',')}`).toBe('closed');
      expect(m.engine.chatLines).toHaveLength(0);
      expect(m.engine.members.size).toBe(1);
    }
    expect(remote.events.some((e) => e.type === 'ended' && e.by === 'Edison')).toBe(true);
  }, 30_000);

  it("a phone remote's buttons and clock show what the TV really does, not what was pressed", async () => {
    const tvDev: Device = { ...FIRE_TV, host: true, quirks: { ...FIRE_TV.quirks, ignoresPlay: true } };
    const { w, people } = await world([tvDev, PHONE_REMOTE]);
    const [tv, remote] = people;
    // the TV can't play yet (its lobby, or its picture still loading): Play on the phone shows for a moment, then goes back
    await press(w, remote, 'play');
    expect(remote.player.playing()).toBe(true);
    await w.advance(PARTY.confirmMs + 1500);
    expect(tv.player.playing()).toBe(false);
    expect(remote.player.playing(), 'the phone shows Play again: the film never started').toBe(false);
    await w.advance(20_000);
    expect(remote.player.pos(), 'the clock did not run on').toBeLessThan(1);
    // now it plays: Play on the phone plays it, and the phone's clock is the TV's
    (tv.player as unknown as { q: Quirks }).q.ignoresPlay = false;
    await press(w, remote, 'play');
    await w.advance(PARTY.confirmMs + 1500);
    expect(tv.player.playing()).toBe(true);
    expect(remote.player.playing()).toBe(true);
    await w.advance(30_000);
    expect(Math.abs(remote.player.pos() - tv.player.pos())).toBeLessThan(0.6);
    // +10 while playing: it keeps playing, on the TV and on the phone
    const before = tv.player.pos();
    await press(w, remote, 'seek', remote.player.pos() + 10);
    await w.advance(5000);
    expect(tv.player.playing()).toBe(true);
    expect(remote.player.playing()).toBe(true);
    expect(tv.player.pos() - before).toBeGreaterThan(12);
    // the TV runs dry: the phone shows it held, not a clock running on
    tv.engine.localStall();
    await w.advance(1500);
    expect(remote.player.playing()).toBe(false);
    tv.engine.localReady();
    await w.advance(1500);
    expect(remote.player.playing()).toBe(true);
    // the TV goes quiet altogether (its connection died): the phone's clock stops running on after a while
    const frozen = remote.player.pos();
    tv.link.ms = 10_000_000;
    await w.advance(60_000);
    expect(remote.player.pos() - frozen).toBeLessThan(PARTY.tickMs * 3 / 1000);
  }, 30_000);

  it('Play and Pause from a phone reach the TV every time, pressed fast and in any order', async () => {
    const { w, people } = await world([{ ...FIRE_TV, host: true }, PHONE_REMOTE]);
    const [tv, remote] = people;
    for (let i = 0; i < 30; i++) {
      const want = i % 2 === 0;
      await press(w, remote, want ? 'play' : 'pause');
      await w.advance(400 + (i % 5) * 300);
      await w.advance(PARTY.confirmMs + 1000);
      expect(tv.player.playing(), `press ${i}: ${want ? 'play' : 'pause'}`).toBe(want);
      expect(remote.player.playing(), `press ${i}: the phone shows it`).toBe(want);
    }
  }, 30_000);

  it('a twelve-device party (the relay limit) converges after a seek, and a thirteenth is refused', async () => {
    const devs: Device[] = Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, link: { ms: 20 + i * 15, jitter: 60 }, quirks: { canRate: i % 2 === 0, seekLagMs: i % 3 === 0 ? 1500 : 200 }, skew: (i - 6) * 20_000, host: i === 0 }));
    const { w, people, spread, join } = await world(devs, 3);
    await press(w, people[0], 'play');
    await w.advance(3000);
    expect(spread().playing).toEqual([true]);
    await press(w, people[7], 'seek', 1800);
    await w.advance(20_000);
    expect(spread().spread).toBeLessThan(PARTY.driftSec);
    expect(spread().playing).toEqual([true]);
    const extra = await join({ name: 'Late' });
    expect(extra.engine.status).not.toBe('live');
  }, 60_000);
});

describe('watch party invite: your own party', () => {
  it('the owner tag is the same for the same room, server and profile only', () => {
    const room = newRoomId();
    expect(ownerTag(room, 'evsiu Media', 'u-1')).toBe(ownerTag(room, 'evsiu Media', 'u-1'));
    expect(ownerTag(room, 'evsiu Media', 'u-1')).not.toBe(ownerTag(room, 'evsiu Media', 'u-2'));
    expect(ownerTag(room, 'evsiu Media', 'u-1')).not.toBe(ownerTag(room, 'Sam’s place', 'u-1'));
    expect(ownerTag(room, 'evsiu Media', 'u-1')).not.toBe(ownerTag(newRoomId(), 'evsiu Media', 'u-1'));
    expect(ownerTag(room, 'evsiu Media', 'u-1')).toMatch(/^[A-Za-z0-9_-]{11}$/);
  });
  it('the tag survives the link, and older links without one still open', () => {
    const now = 1_800_000_000_000;
    const base: PartyInvite = { v: 1, r: 'wss://relay.test', i: newRoomId(), k: newRoomKey(), t: MOVIE, h: 'Edison', x: now + 1000 };
    const o = ownerTag(base.i, 'evsiu Media', 'u-1');
    expect(decodeInvite(encodeInvite({ ...base, o }), now)?.o).toBe(o);
    expect(decodeInvite(encodeInvite(base), now)?.o).toBeUndefined();
    expect(decodeInvite(encodeInvite({ ...base, o: '<script>' }), now)?.o).toBeUndefined();
  });
});
