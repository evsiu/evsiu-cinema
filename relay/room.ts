// The watch-party relay's room logic, the same on Cloudflare (relay/worker.ts) and in Node (relay/node.ts, tests and
// self-hosting). It forwards opaque frames between the people in one room and nothing else: it never holds a key, never
// parses what's inside, keeps nothing on disk. It gives every frame the room's order (s) and the relay's clock (ts), and
// it enforces the limits in shared/party.ts so one misbehaving client can't flood a room.
import { RELAY, type ClientFrame, type RelayFrame } from '../shared/party';

/** what the room keeps per connection (on Cloudflare it survives hibernation as the socket's attachment) */
export interface PeerState {
  id: string;
  joinedAt: number;
  tokens: number;
  refilledAt: number;
  strikes: number;
}

export interface Peer {
  state: PeerState;
  send(frame: RelayFrame): void;
  close(code: number, reason: string): void;
  /** persist `state` after a change (Cloudflare: serializeAttachment); no-op in Node */
  save(): void;
}

export interface RoomHost {
  peers(): Peer[];
  now(): number;
  /** next frame number in this room (kept by the host so it survives hibernation) */
  nextSeq(): number;
}

const randomId = (): string => {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** a new connection: refuse when full, else welcome it and tell the others */
export function admit(host: RoomHost, others: Peer[]): { state: PeerState } | { refuse: RelayFrame } {
  if (others.length >= RELAY.maxPeers) return { refuse: { t: 'err', c: 'full' } };
  const now = host.now();
  return { state: { id: randomId(), joinedAt: now, tokens: RELAY.burst, refilledAt: now, strikes: 0 } };
}

export function welcome(host: RoomHost, me: Peer): void {
  const peers = host.peers().map((p) => p.state.id);
  me.send({ t: 'hello', you: me.state.id, ts: host.now(), peers });
  for (const p of host.peers()) if (p.state.id !== me.state.id) p.send({ t: 'peers', peers, ts: host.now() });
}

export function farewell(host: RoomHost, gone: Peer): void {
  // (peer objects are rebuilt per call on Cloudflare: compare ids)
  const rest = host.peers().filter((p) => p.state.id !== gone.state.id);
  const peers = rest.map((p) => p.state.id);
  for (const p of rest) p.send({ t: 'peers', peers, ts: host.now() });
}

/** one frame from a peer: limits first, then forwarded to everyone in the room (the sender too, so all see one order) */
export function receive(host: RoomHost, from: Peer, raw: string | ArrayBuffer): void {
  const now = host.now();
  const st = from.state;
  if (now - st.joinedAt > RELAY.maxConnMs) {
    from.send({ t: 'err', c: 'old' });
    from.close(4000, 'party connection too old');
    return;
  }
  // token bucket
  st.tokens = Math.min(RELAY.burst, st.tokens + ((now - st.refilledAt) / 1000) * RELAY.ratePerSec);
  st.refilledAt = now;
  const strike = (c: 'rate' | 'size' | 'bad') => {
    st.strikes++;
    from.save();
    if (st.strikes >= RELAY.strikes) from.close(1008, 'too many bad frames');
    else from.send({ t: 'err', c });
  };
  if (typeof raw !== 'string') return strike('bad');
  if (raw.length > RELAY.maxFrame) return strike('size');
  if (st.tokens < 1) return strike('rate');
  st.tokens -= 1;
  from.save();
  let f: ClientFrame;
  try {
    f = JSON.parse(raw) as ClientFrame;
  } catch {
    return strike('bad');
  }
  if (f && f.t === 'ping') return from.send({ t: 'pong', ts: now });
  if (!f || f.t !== 'm' || typeof f.d !== 'string' || !/^[A-Za-z0-9_-]+$/.test(f.d)) return strike('bad');
  const out: RelayFrame = { t: 'm', f: st.id, s: host.nextSeq(), ts: now, d: f.d };
  for (const p of host.peers()) p.send(out);
}
