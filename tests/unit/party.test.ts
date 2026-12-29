// Watch party across homes: relay limits (relay/room.ts), sealing (web/src/party/crypto.ts), the sync engine
// (web/src/party/engine.ts) and the invite format (shared/party.ts). The engine runs against the real room logic over an
// in-memory network with a fake clock and fake players.
import { describe, expect, it } from 'vitest';
import { decodeInvite, encodeInvite, PARTY, RELAY, type PartyInvite, type PartyTitle, type RelayFrame } from '../../shared/party';
import { admit, farewell, receive, welcome, type Peer, type RoomHost } from '../../relay/room';
import { newRoomId, newRoomKey, newSenderId, Sealer } from '../../web/src/party/crypto';
import { PartyEngine, type ChatLine, type PartyEvent, type PartyPlayer, type SocketLike } from '../../web/src/party/engine';

// ---------------------------------------------------------------- a clock, timers, a network
class Clock {
  t = 1_800_000_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private n = 0;
  now = () => this.t;
  set = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clear = (h: unknown) => void (this.timers = this.timers.filter((x) => x.id !== h));
  async advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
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
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

class Net {
  room = { peers: new Map<FakeSocket, Peer>(), seq: 0 };
  sent: string[] = [];
  down = false;
  constructor(private clock: Clock) {}
  host(): RoomHost {
    return { peers: () => [...this.room.peers.values()], now: this.clock.now, nextSeq: () => ++this.room.seq };
  }
  connect = (_url: string): SocketLike => {
    const s = new FakeSocket(this);
    queueMicrotask(() => {
      if (this.down) return s.drop();
      const h = this.host();
      const a = admit(h, h.peers());
      if ('refuse' in a) {
        s.deliver(a.refuse);
        return s.drop();
      }
      const peer: Peer = { state: a.state, send: (f) => s.deliver(f), close: () => s.drop(), save: () => undefined };
      this.room.peers.set(s, peer);
      s.onopen?.();
      welcome(h, peer);
    });
    return s;
  };
  /** the relay goes away: every connection drops */
  kill() {
    this.down = true;
    for (const s of [...this.room.peers.keys()]) s.drop();
  }
  /** send a raw frame as if from this socket (replays, forgeries) */
  inject(from: FakeSocket, raw: string) {
    const p = this.room.peers.get(from);
    if (p) receive(this.host(), p, raw);
  }
}
class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(private net: Net) {}
  deliver(f: RelayFrame) {
    if (!this.closed) queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(f) }));
  }
  send(data: string) {
    if (this.closed) throw new Error('closed');
    this.net.sent.push(data);
    const p = this.net.room.peers.get(this);
    if (p) receive(this.net.host(), p, data);
  }
  close() {
    this.drop();
  }
  drop() {
    if (this.closed) return;
    this.closed = true;
    const p = this.net.room.peers.get(this);
    if (p) {
      farewell(this.net.host(), p);
      this.net.room.peers.delete(this);
    }
    queueMicrotask(() => this.onclose?.());
  }
}

class FakePlayer implements PartyPlayer {
  private base = 0;
  private since = 0;
  isPlaying = false;
  seeks = 0;
  constructor(
    private clock: Clock,
    public t: PartyTitle,
  ) {}
  pos() {
    return this.base + (this.isPlaying ? (this.clock.t - this.since) / 1000 : 0);
  }
  playing() {
    return this.isPlaying;
  }
  play() {
    if (this.isPlaying) return;
    this.since = this.clock.t;
    this.isPlaying = true;
  }
  pause() {
    this.base = this.pos();
    this.isPlaying = false;
  }
  seek(sec: number) {
    this.seeks++;
    this.base = sec;
    this.since = this.clock.t;
  }
  title() {
    return this.t;
  }
}

const MOVIE: PartyTitle = { kind: 'movie', id: 'tmdb-movie-603', name: 'The Matrix', durationSec: 8160 };

async function party(n: number, o: { titles?: PartyTitle[]; keys?: string[]; remotes?: number[]; ids?: string[]; before?: (i: number, so: { player: FakePlayer; engine: PartyEngine }[]) => Promise<void> } = {}) {
  const clock = new Clock();
  const net = new Net(clock);
  const room = newRoomId();
  const key = newRoomKey();
  const invite: PartyInvite = { v: 1, r: 'wss://relay.test', i: room, k: key, t: o.titles?.[0] ?? MOVIE, h: 'Edison', x: clock.t + PARTY.inviteMs };
  const people: { player: FakePlayer; engine: PartyEngine; events: PartyEvent[] }[] = [];
  for (let i = 0; i < n; i++) {
    await o.before?.(i, people);
    const player = new FakePlayer(clock, o.titles?.[i] ?? MOVIE);
    const events: PartyEvent[] = [];
    const sealer = await Sealer.create(o.keys?.[i] ?? key, room);
    const engine = new PartyEngine({ invite, name: ['Edison', 'Sam', 'Ana', 'Lee'][i] ?? `P${i}`, me: o.ids?.[i] ?? newSenderId(), sealer, player, remote: o.remotes?.includes(i), connect: net.connect, now: clock.now, setTimer: clock.set, clearTimer: clock.clear, onEvent: (e) => events.push(e) });
    engine.start();
    people.push({ player, engine, events });
    await settle();
  }
  await settle();
  worlds.set(people, { net, key, room, invite });
  return { clock, net, people, invite };
}
const worlds = new WeakMap<object, { net: Net; key: string; room: string; invite: PartyInvite }>();
/** one more person, later */
async function join(clock: Clock, people: { player: FakePlayer; engine: PartyEngine; events: PartyEvent[] }[], name: string, on?: Net) {
  const { net, key, room, invite } = worlds.get(people)!;
  const player = new FakePlayer(clock, invite.t);
  const events: PartyEvent[] = [];
  const engine = new PartyEngine({ invite, name, me: newSenderId(), sealer: await Sealer.create(key, room), player, connect: (on ?? net).connect, now: clock.now, setTimer: clock.set, clearTimer: clock.clear, onEvent: (e) => events.push(e) });
  engine.start();
  await settle();
  const p = { player, engine, events };
  people.push(p);
  return p;
}
const texts = (lines: ChatLine[]) => lines.map((l) => l.text);

// ---------------------------------------------------------------- relay
describe('party relay room', () => {
  const host = (peers: Peer[], t = { v: 1000 }): RoomHost => ({ peers: () => peers, now: () => t.v, nextSeq: (() => { let s = 0; return () => ++s; })() });
  const mk = (h: RoomHost) => {
    const got: RelayFrame[] = [];
    let closed = '';
    const a = admit(h, h.peers());
    if ('refuse' in a) throw new Error('refused');
    const p: Peer = { state: a.state, send: (f) => void got.push(f), close: (_c, r) => void (closed = r), save: () => undefined };
    return { p, got, closed: () => closed };
  };

  it('forwards a frame to everyone in the room, in one order, with the relay clock', () => {
    const peers: Peer[] = [];
    const h = host(peers);
    const a = mk(h);
    const b = mk(h);
    peers.push(a.p, b.p);
    receive(h, a.p, JSON.stringify({ t: 'm', d: 'abc' }));
    expect(b.got).toEqual([{ t: 'm', f: a.p.state.id, s: 1, ts: 1000, d: 'abc' }]);
    expect(a.got).toHaveLength(1);
  });

  it('refuses a full room, oversize frames, junk and floods (then closes the flooder)', () => {
    const peers: Peer[] = [];
    const t = { v: 1000 };
    const h = host(peers, t);
    for (let i = 0; i < RELAY.maxPeers; i++) peers.push(mk(h).p);
    expect(admit(h, peers)).toEqual({ refuse: { t: 'err', c: 'full' } });
    peers.length = 1;
    const a = mk(h);
    peers.push(a.p);
    receive(h, a.p, JSON.stringify({ t: 'm', d: 'x'.repeat(RELAY.maxFrame) }));
    receive(h, a.p, '{nope');
    receive(h, a.p, JSON.stringify({ t: 'm', d: '<script>' }));
    expect(a.got.map((f) => (f as { c?: string }).c)).toEqual(['size', 'bad', 'bad']);
    a.got.length = 0;
    for (let i = 0; i < 200 && !a.closed(); i++) receive(h, a.p, JSON.stringify({ t: 'm', d: 'abc' }));
    // (the junk frames above spent tokens too)
    expect(a.got.filter((f) => f.t === 'm')).toHaveLength(RELAY.burst - 2);
    expect(a.closed()).toBe('too many bad frames');
  });

  it('a connection older than the limit is closed', () => {
    const t = { v: 1000 };
    const peers: Peer[] = [];
    const h = host(peers, t);
    const a = mk(h);
    peers.push(a.p);
    t.v += RELAY.maxConnMs + 1;
    receive(h, a.p, JSON.stringify({ t: 'ping' }));
    expect(a.closed()).toBe('party connection too old');
  });
});

// ---------------------------------------------------------------- invite and sealing
describe('party invite and sealing', () => {
  it('round-trips an invite and refuses expired, tampered or odd ones', () => {
    const inv: PartyInvite = { v: 1, r: 'wss://party.evsiu.com', i: newRoomId(), k: newRoomKey(), t: MOVIE, h: 'Edison', x: Date.now() + 60_000 };
    const code = encodeInvite(inv);
    expect(decodeInvite(code)).toEqual(inv);
    expect(decodeInvite(`https://anything.example/together/join#${code}`)).toEqual(inv);
    expect(decodeInvite(code, inv.x + 1)).toBeNull();
    expect(decodeInvite(code.slice(0, -3))).toBeNull();
    expect(decodeInvite(encodeInvite({ ...inv, r: 'javascript:alert(1)' }))).toBeNull();
    expect(decodeInvite(encodeInvite({ ...inv, i: '../../etc' }))).toBeNull();
    expect(decodeInvite(encodeInvite({ ...inv, t: { ...MOVIE, id: '<img src=x>' } }))).toBeNull();
    expect(decodeInvite('evsiu-party-1.not-json-at-all')).toBeNull();
  });

  it('a frame opens only under its own key and room', async () => {
    const room = newRoomId();
    const key = newRoomKey();
    const s = await Sealer.create(key, room);
    const e = { v: 1 as const, from: newSenderId(), name: 'Sam', seq: 0, at: Date.now(), m: { k: 'chat' as const, text: 'hi' } };
    const d = await s.seal(e);
    expect(await s.open(d)).toEqual(e);
    expect(await (await Sealer.create(newRoomKey(), room)).open(d)).toBeNull();
    expect(await (await Sealer.create(key, newRoomId())).open(d)).toBeNull();
    const flipped = d.slice(0, 20) + (d[20] === 'A' ? 'B' : 'A') + d.slice(21);
    expect(await s.open(flipped)).toBeNull();
    // well-formed but not a party message: dropped
    expect(await s.open(await s.seal({ ...e, m: { k: 'exec', cmd: 'rm' } } as never))).toBeNull();
  });

  it("TV web views (no WebCrypto) and browsers read each other's frames, and the fallback refuses what WebCrypto refuses", async () => {
    const room = newRoomId();
    const key = newRoomKey();
    const web = await Sealer.create(key, room, 'subtle');
    const tv = await Sealer.create(key, room, 'noble');
    const e = { v: 1 as const, from: newSenderId(), name: 'Ana', seq: 3, at: Date.now(), m: { k: 'chat' as const, text: 'from the couch' } };
    expect(await tv.open(await web.seal(e))).toEqual(e);
    expect(await web.open(await tv.seal(e))).toEqual(e);
    const d = await tv.seal(e);
    const flipped = d.slice(0, 30) + (d[30] === 'A' ? 'B' : 'A') + d.slice(31);
    expect(await tv.open(flipped)).toBeNull();
    expect(await (await Sealer.create(key, newRoomId(), 'noble')).open(d)).toBeNull();
    expect(await (await Sealer.create(newRoomKey(), room, 'noble')).open(d)).toBeNull();
  });
});

// ---------------------------------------------------------------- engine
describe('party engine', () => {
  it('play, pause and seek from either home apply to the other', async () => {
    const { clock, people } = await party(2);
    const [a, b] = people;
    expect(a.engine.status).toBe('live');
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    expect(b.player.playing()).toBe(true);
    await clock.advance(30_000);
    expect(Math.abs(a.player.pos() - b.player.pos())).toBeLessThan(PARTY.driftSec);
    b.player.pause();
    b.engine.localPause();
    await clock.advance(10);
    expect(a.player.playing()).toBe(false);
    b.player.seek(1200);
    b.engine.localSeek();
    await clock.advance(10);
    expect(a.player.pos()).toBeCloseTo(1200, 0);
    expect(a.events.some((e) => e.type === 'applied' && e.by === 'Sam')).toBe(true);
  });

  it('a newcomer (a TV whose player has not started) never takes over and pulls the party back to its own spot', async () => {
    // the newcomer's id sorts first, so with no controller known it would be the successor: it must learn of the
    // controller from the answers to its hello, not claim the party between that answer and the controller's state
    const { clock, people } = await party(2, {
      ids: ['zzzzzzzzzzzzzzzz', 'AAAAAAAAAAAAAAAA'],
      before: async (i, so) => {
        if (i !== 1) return;
        // the first home is well into the film, playing and in charge, before the TV arrives
        so[0]!.player.seek(600);
        so[0]!.player.play();
        so[0]!.engine.localPlay();
        await settle();
      },
    });
    const [a, b] = people;
    await clock.advance(10);
    expect(a.player.playing()).toBe(true);
    expect(a.player.pos()).toBeGreaterThan(599);
    expect(b.player.playing()).toBe(true);
    expect(b.player.pos()).toBeGreaterThan(599);
    await clock.advance(10_000);
    expect(a.player.pos()).toBeGreaterThan(605);
    expect(Math.abs(a.player.pos() - b.player.pos())).toBeLessThan(PARTY.driftSec);
  });

  it('the one who started the party keeps the time: a newcomer whose id sorts first does not take over', async () => {
    const { clock, people } = await party(2, {
      ids: ['zzzzzzzzzzzzzzzz', 'AAAAAAAAAAAAAAAA'],
      before: async (i, so) => {
        if (i !== 1) return;
        // the host is playing at 10:00 (nobody pressed anything in the party yet) when the TV arrives at 0:00
        so[0]!.player.seek(600);
        so[0]!.player.play();
        await settle();
      },
    });
    const [a, b] = people;
    await clock.advance(10);
    expect(a.engine.controller).toBe('zzzzzzzzzzzzzzzz');
    expect(a.player.playing()).toBe(true);
    expect(a.player.pos()).toBeGreaterThan(599);
    expect(b.player.pos()).toBeGreaterThan(599);
  });

  it('several people seeking at once all end on the same spot', async () => {
    const { clock, people } = await party(3);
    const [a, b, c] = people;
    a.player.seek(100);
    b.player.seek(2000);
    c.player.seek(3500);
    a.engine.localSeek();
    b.engine.localSeek();
    c.engine.localSeek();
    await clock.advance(50);
    const spots = people.map((p) => Math.round(p.player.pos()));
    expect(new Set(spots).size).toBe(1);
    expect([100, 2000, 3500]).toContain(spots[0]); // whichever came last in the relay's order
    expect(a.engine.controller).toBe(c.engine.controller);
  });

  it('the controller re-states the position, and a drifting home is pulled back', async () => {
    const { clock, people } = await party(2);
    const [a, b] = people;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    b.player.seek(b.player.pos() + 8); // B's player jumped ahead on its own
    await clock.advance(PARTY.tickMs + 10);
    expect(Math.abs(a.player.pos() - b.player.pos())).toBeLessThan(PARTY.driftSec);
  });

  it('a stalled home makes the others wait, then everyone carries on; a home that never recovers is left to catch up', async () => {
    const { clock, people } = await party(2);
    const [a, b] = people;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    b.engine.localStall();
    await clock.advance(10);
    expect(a.player.playing()).toBe(false);
    expect(a.events.some((e) => e.type === 'waiting' && e.names.includes('Sam'))).toBe(true);
    b.engine.localReady();
    await clock.advance(10);
    expect(a.player.playing()).toBe(true);
    expect(b.player.playing()).toBe(true);
    // never ready again: A gives up waiting
    b.engine.localStall();
    await clock.advance(10);
    expect(a.player.playing()).toBe(false);
    await clock.advance(PARTY.waitMs + 10);
    expect(a.player.playing()).toBe(true);
    expect(texts(a.engine.chatLines).some((t) => /Carrying on without Sam/.test(t))).toBe(true);
  });

  it('a pause made just as a slow home is ready again stands: the "go" after the wait does not undo it', async () => {
    const { clock, people } = await party(3);
    const [a, b, c] = people;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    b.engine.localStall();
    await clock.advance(10);
    expect(a.player.playing()).toBe(false);
    b.engine.localReady();
    b.player.pause();
    b.engine.localPause();
    await clock.advance(PARTY.tickMs * 2);
    expect(people.map((p) => p.player.playing())).toEqual([false, false, false]);
    // and a press of play afterwards still counts
    c.player.play();
    c.engine.localPlay();
    await clock.advance(10);
    expect(people.map((p) => p.player.playing())).toEqual([true, true, true]);
  });

  it('a press says where it was made, even when this player has been moved before it is sent', async () => {
    const { clock, people } = await party(2);
    const [a, b] = people;
    b.player.seek(30);
    b.engine.localSeek();
    b.player.play();
    b.engine.localPlay();
    b.player.seek(4); // someone else's older word lands here while the press is being sealed
    await clock.advance(20);
    expect(Math.round(a.player.pos())).toBe(30);
    expect(Math.round(b.player.pos())).toBe(30);
    expect([a.player.playing(), b.player.playing()]).toEqual([true, true]);
  });

  it('chat reaches everyone, is length-capped and rate-limited; names that clash get a tag', async () => {
    const { clock, people } = await party(3);
    const [a, b] = people;
    expect(await a.engine.chat('  hello   there ')).toBe('sent');
    expect(await a.engine.chat('again')).toBe('slow');
    expect(await a.engine.chat('   ')).toBe('empty');
    await clock.advance(PARTY.chatEveryMs + 1);
    expect(await a.engine.chat('x'.repeat(2000))).toBe('sent');
    await clock.advance(10);
    const got = b.engine.chatLines.filter((l) => !l.system);
    expect(got.map((l) => l.text)).toEqual(['hello there', 'x'.repeat(PARTY.chatMax)]);
    expect(got[0].name).toBe('Edison');
    expect(a.engine.chatLines.filter((l) => !l.system).every((l) => l.mine)).toBe(true);
  });

  it('frames under another key, replays and stale frames are ignored', async () => {
    const { clock, net, people } = await party(3, { keys: [undefined as never, undefined as never, newRoomKey()].map((k, i) => (i === 2 ? k : undefined)) as string[] });
    const [a, b, intruder] = people;
    // the intruder has the room id but not the key: its pause does nothing
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    intruder.player.pause();
    intruder.engine.localPause();
    await clock.advance(10);
    expect(a.player.playing()).toBe(true);
    expect(b.player.playing()).toBe(true);
    // a captured "pause" from A, sent again later by someone on the wire
    a.player.pause();
    a.engine.localPause();
    await clock.advance(10);
    const pauseFrame = net.sent[net.sent.length - 1];
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    expect(b.player.playing()).toBe(true);
    const sock = [...net.room.peers.keys()][2];
    net.inject(sock, pauseFrame);
    await clock.advance(10);
    expect(b.player.playing()).toBe(true); // repeated sequence number
    await clock.advance(PARTY.maxAgeMs + 1000);
    net.inject(sock, pauseFrame);
    await clock.advance(10);
    expect(b.player.playing()).toBe(true); // and too old anyway
  });

  it('a lost relay connection comes back by itself and the homes line up again', async () => {
    const { clock, net, people } = await party(2);
    const [a, b] = people;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    net.kill();
    await clock.advance(10);
    expect(a.engine.status).toBe('reconnecting');
    b.player.seek(b.player.pos() + 30); // drifted while apart
    await clock.advance(5000); // still down: back-off keeps trying
    net.down = false;
    await clock.advance(25_000);
    expect(a.engine.status).toBe('live');
    expect(b.engine.status).toBe('live');
    await clock.advance(PARTY.tickMs + 10);
    expect(Math.abs(a.player.pos() - b.player.pos())).toBeLessThan(PARTY.driftSec);
  });

  it('a relay that restarted (and counts from zero again) is followed after reconnecting', async () => {
    const { clock, net, people } = await party(2);
    const [a, b] = people;
    for (let i = 0; i < 5; i++) {
      a.engine.chat(`line ${i}`);
      await clock.advance(PARTY.chatEveryMs + 10);
    }
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    net.kill();
    net.room.seq = 0; // a fresh relay process
    await clock.advance(10);
    net.down = false;
    await clock.advance(25_000);
    expect(a.engine.status).toBe('live');
    expect(b.engine.status).toBe('live');
    a.player.pause();
    a.engine.localPause();
    await clock.advance(10);
    expect(b.player.playing()).toBe(false);
  });

  it('a different title is reported, not followed; copies of different length get a note', async () => {
    const other: PartyTitle = { kind: 'movie', id: 'tmdb-movie-604', name: 'The Matrix Reloaded', durationSec: 8280 };
    const longer: PartyTitle = { ...MOVIE, durationSec: MOVIE.durationSec! + 600 };
    const { clock, people } = await party(3, { titles: [MOVIE, other, longer] });
    const [a, b] = people;
    await clock.advance(10);
    expect(texts(a.engine.chatLines).some((t) => /is on The Matrix Reloaded, not The Matrix/.test(t))).toBe(true);
    expect(texts(a.engine.chatLines).some((t) => /copy is 10 min longer/.test(t))).toBe(true);
    b.player.seek(500);
    b.engine.localSeek();
    await clock.advance(10);
    expect(a.player.pos()).toBe(0);
  });

  it('follows another home to another episode of the same show only, and not too often', async () => {
    const show = (s: number, e: number): PartyTitle => ({ kind: 'show', id: 'tmdb-tv-1399', name: 'Show', season: s, episode: e });
    const { clock, people } = await party(2, { titles: [show(1, 3), show(1, 3)] });
    const [a, b] = people;
    a.player.t = show(1, 4);
    a.engine.localTitle();
    await clock.advance(10);
    expect(b.events.filter((e) => e.type === 'navigate')).toHaveLength(1);
    b.player.t = show(1, 4);
    a.player.t = show(1, 5);
    a.engine.localTitle();
    await clock.advance(10);
    expect(b.events.filter((e) => e.type === 'navigate')).toHaveLength(1); // too soon after the last move
    a.player.t = { ...show(1, 6), id: 'tmdb-tv-2' };
    await clock.advance(PARTY.episodeEveryMs);
    a.engine.localTitle();
    await clock.advance(10);
    expect(b.events.filter((e) => e.type === 'navigate')).toHaveLength(1); // another show: never
    a.player.t = show(3, 2);
    a.engine.localTitle();
    await clock.advance(10);
    expect(b.events.filter((e) => e.type === 'navigate')).toHaveLength(2); // the same show, further on: followed
  });

  it('someone joining late follows: a film that starts by itself is not a press, and a paused party stays paused', async () => {
    const { clock, people } = await party(1);
    const host = people[0];
    host.player.seek(1200);
    host.player.play();
    host.engine.localPlay();
    // (started before the connection is up: nothing is known of the party yet, so it is no press either)
    const early = new PartyEngine({ ...(people[0].engine as unknown as { d: ConstructorParameters<typeof PartyEngine>[0] }).d, me: newSenderId(), host: false, onEvent: () => undefined });
    expect([early.following, early.isNews(true)]).toEqual([true, false]);
    const late = await join(clock, people, 'Sam');
    await clock.advance(100);
    expect(late.engine.following).toBe(true);
    // its film has only now loaded, at its own 0:00
    late.player.seek(0);
    expect(late.engine.isNews(true)).toBe(false);
    late.engine.catchUp();
    expect(Math.abs(late.player.pos() - host.player.pos())).toBeLessThan(1);
    // a real press from it still counts, both ways
    expect(late.engine.isNews(false)).toBe(true);
    late.player.pause();
    late.engine.localPause();
    await clock.advance(50);
    expect(host.player.playing()).toBe(false);
    expect(late.engine.isNews(true)).toBe(true);
    // someone else joins the paused party, and their film starts by itself: it is stopped on the same frame, nobody else moves
    const third = await join(clock, people, 'Ana');
    await clock.advance(100);
    third.player.seek(0);
    third.player.play();
    third.engine.catchUp();
    expect(third.player.playing()).toBe(false);
    expect(Math.abs(third.player.pos() - host.player.pos())).toBeLessThan(1);
    await clock.advance(5000);
    expect(host.player.playing()).toBe(false);
  });

  it('the one keeping time can always pause, also when it has pressed nothing since the party began', async () => {
    const { clock, people } = await party(1);
    people[0].player.play(); // it was playing already when the party was started
    await join(clock, people, 'Sam');
    await clock.advance(100);
    expect(people[0].engine.isNews(false)).toBe(true);
  });

  it('a newcomer whose picture runs dry holds a party nobody has pressed anything in, and everyone goes on after it', async () => {
    const { clock, people } = await party(1);
    const host = people[0];
    host.player.play();
    const late = await join(clock, people, 'Sam');
    late.engine.catchUp();
    await clock.advance(100);
    expect(late.player.playing()).toBe(true);
    late.engine.localStall();
    await clock.advance(50);
    expect(host.player.playing()).toBe(false);
    host.engine.restate(); // (the browser tells of the pause it was just asked for)
    await clock.advance(50);
    expect(late.player.playing()).toBe(true); // held, not paused: its own player goes on by itself once it can
    expect(late.engine.isNews(false)).toBe(true); // and a pause pressed now is one
    late.engine.localReady();
    await clock.advance(50);
    expect(host.player.playing()).toBe(true);
  });

  it('a newcomer whose every jump takes longer to load than the time between two ticks still gets its picture', async () => {
    // Safari on a slow line: a jump starts the loading over, and play waits for it. Sent on again with every tick, it never played
    const { clock, people } = await party(1);
    const host = people[0];
    host.player.seek(600);
    host.player.play();
    host.engine.localPlay();
    const late = await join(clock, people, 'Sam');
    const p = late.player;
    const [seek, play] = [p.seek.bind(p), p.play.bind(p)];
    let wants = false;
    let load = 0;
    let first = true;
    const start = () => (play(), first && ((first = false), late.engine.catchUp()));
    p.play = () => void ((wants = true), load || start());
    p.seek = (sec) => {
      seek(sec);
      p.pause();
      clock.clear(load);
      load = clock.set(() => ((load = 0), wants && start()), PARTY.tickMs + 1000);
    };
    p.seek(0);
    p.play();
    await clock.advance(45_000);
    expect(p.playing()).toBe(true);
    expect(Math.abs(p.pos() - host.player.pos())).toBeLessThan(2.5);
  });

  it('a full party turns a newcomer away once, instead of knocking for ever', async () => {
    const { clock, net, people } = await party(RELAY.maxPeers);
    const extra = await join(clock, people, 'Lee', net);
    await clock.advance(60_000);
    expect(extra.events.filter((e) => e.type === 'full')).toHaveLength(1);
    expect(extra.engine.status).toBe('closed');
    expect(net.room.peers.size).toBe(RELAY.maxPeers);
  });

  it('the next episode: an invite made before it had its details, the last presses of the episode being left, and a remote still on it', async () => {
    const show = (e: number): PartyTitle => ({ kind: 'show', id: 'tmdb-tv-1399', name: 'Show', season: 1, episode: e });
    const bare: PartyTitle = { kind: 'movie', id: 'tmdb-tv-1399', name: 'Show' };
    const { clock, people } = await party(3, { titles: [bare, show(3), show(3)], remotes: [2] });
    const [a, b, phone] = people;
    a.player.t = show(3);
    a.engine.localTitle();
    await clock.advance(10);
    expect(a.events.filter((e) => e.type === 'title')).toEqual([{ type: 'title', title: show(3) }]);
    a.player.t = show(4);
    a.player.play();
    a.engine.localTitle();
    await clock.advance(10);
    expect(b.events.filter((e) => e.type === 'navigate')).toHaveLength(1);
    // B's old episode closes: its last pause takes nobody back
    b.engine.localPause();
    await clock.advance(10);
    expect(a.events.filter((e) => e.type === 'navigate')).toHaveLength(0);
    expect(a.player.playing()).toBe(true);
    // a remote from an older version still names the old episode: its button works, its spot does not count
    const at = a.player.pos();
    void (phone.engine as unknown as { stateNow: (ctl: boolean, playing: boolean, act: 'pause') => Promise<boolean> }).stateNow(true, false, 'pause');
    await clock.advance(10);
    expect(a.player.playing()).toBe(false);
    expect(Math.abs(a.player.pos() - at)).toBeLessThan(1);
    expect(a.events.filter((e) => e.type === 'navigate')).toHaveLength(0);
  });

  it('a phone used as a remote drives the TVs but never keeps time; when the time-keeper leaves, a TV takes over', async () => {
    const { clock, people } = await party(3, { remotes: [2] });
    const [a, b, r] = people;
    const idOf = (e: PartyEngine) => (e as unknown as { d: { me: string } }).d.me;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    expect(b.player.playing()).toBe(true);
    expect(r.player.playing()).toBe(true); // the stand-in follows on paper
    // the remote pauses, jumps to 5:00 and plays: both TVs follow
    r.player.pause();
    r.engine.localPause();
    await clock.advance(10);
    expect(a.player.playing() || b.player.playing()).toBe(false);
    r.player.seek(300);
    r.engine.localSeek();
    await clock.advance(10);
    expect(Math.abs(a.player.pos() - 300)).toBeLessThan(1);
    expect(Math.abs(b.player.pos() - 300)).toBeLessThan(1);
    r.player.play();
    r.engine.localPlay();
    await clock.advance(10);
    expect(a.player.playing() && b.player.playing()).toBe(true);
    // a TV keeps time, never the remote
    for (const p of people) expect(p.engine.controller).not.toBe(idOf(r.engine));
    // a TV drifts: the time-keeper (a TV) pulls it back, the remote's paper clock doesn't
    b.player.seek(b.player.pos() + 20);
    await clock.advance(PARTY.tickMs * 2 + 10);
    expect(Math.abs(a.player.pos() - b.player.pos())).toBeLessThan(PARTY.driftSec);
    a.engine.stop();
    await clock.advance(10);
    expect(b.engine.controller).toBe(idOf(b.engine));
    expect(r.engine.controller).toBe(idOf(b.engine));
  });

  it('when the controller leaves, another home takes over the ticks', async () => {
    const { clock, people } = await party(3);
    const [a, b, c] = people;
    a.player.play();
    a.engine.localPlay();
    await clock.advance(10);
    a.engine.stop();
    await clock.advance(10);
    expect(b.engine.controller).not.toBe(null);
    expect(b.engine.controller).toBe(c.engine.controller);
    expect(texts(b.engine.chatLines).some((t) => t === 'Edison left')).toBe(true);
    c.player.seek(c.player.pos() + 10);
    await clock.advance(PARTY.tickMs * 2 + 10);
    expect(Math.abs(b.player.pos() - c.player.pos())).toBeLessThan(PARTY.driftSec);
  });
});
