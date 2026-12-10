// Watch party across homes (9 Dec 2026, thread "Let guests watch together safely").
//
// Each home plays the title from its OWN server; only small sync and chat messages cross, through a relay that sees
// ciphertext only. The invite code carries the relay address, the room id and the room key, so it is a secret: it
// travels in a URL fragment (never sent to a server) or pasted text. Layers:
//   relay (relay/room.ts)        : forwards opaque frames inside one room, orders them, stamps relay time, limits
//                                  size / rate / members. Never sees keys or plaintext.
//   crypto (web/src/party/crypto) : AES-256-GCM per frame, the room id as associated data.
//   engine (web/src/party/engine) : who controls, drift correction, buffering, chat, replay and freshness checks.

/** relay limits (the relay enforces them; clients stay well under) */
export const RELAY = {
  /** one frame on the wire, bytes */
  maxFrame: 4096,
  /** people in one room */
  maxPeers: 12,
  /** frames per second per connection (token bucket), and the burst */
  ratePerSec: 8,
  burst: 24,
  /** over-limit frames before the relay closes the connection */
  strikes: 20,
  /** a connection lives at most this long (a party is an evening, not a week) */
  maxConnMs: 12 * 3600_000,
} as const;

/** room ids: 128 random bits, base64url */
export const ROOM_ID = /^[A-Za-z0-9_-]{22}$/;

/** client -> relay */
export type ClientFrame = { t: 'm'; d: string } | { t: 'ping' };
/** relay -> client */
export type RelayFrame =
  | { t: 'hello'; you: string; ts: number; peers: string[] }
  | { t: 'm'; f: string; s: number; ts: number; d: string }
  | { t: 'peers'; peers: string[]; ts: number }
  | { t: 'pong'; ts: number }
  | { t: 'err'; c: 'rate' | 'size' | 'full' | 'bad' | 'old' };

/** what a party is about: a portable title id (TMDB-backed ids are the same on every evsiu Media server) */
export interface PartyTitle {
  kind: 'movie' | 'show';
  id: string;
  name: string;
  season?: number;
  episode?: number;
  /** runtime of the host's copy, seconds (copies that differ by minutes drift: the party says so) */
  durationSec?: number;
}

/** the invite: everything a friend's app needs to join (keep secret: it holds the room key) */
export interface PartyInvite {
  v: 1;
  /** relay WebSocket base, e.g. wss://party.evsiu.com */
  r: string;
  /** room id */
  i: string;
  /** room key, 32 bytes base64url */
  k: string;
  /** the title */
  t: PartyTitle;
  /** host's display name */
  h: string;
  /** expiry, ms since epoch */
  x: number;
}

/** plaintext inside a sealed frame */
export type PartyMsg =
  /** `remote`: a phone used as a TV's remote and chat: it plays nothing, so it never keeps time for the party */
  /** ctl: the answer of the member keeping the party in step, so a newcomer never takes over before it hears where the party is */
  | { k: 'hello'; title: PartyTitle; want: boolean; remote?: boolean; ctl?: boolean }
  | { k: 'state'; playing: boolean; pos: number; title: PartyTitle; ctl: boolean }
  | { k: 'wait' }
  | { k: 'ready' }
  | { k: 'chat'; text: string }
  | { k: 'bye' };

export interface PartyEnvelope {
  v: 1;
  /** sender: a random id per join, and the name it shows */
  from: string;
  name: string;
  /** per-sender counter (replay guard) */
  seq: number;
  /** sender's clock, ms (freshness guard) */
  at: number;
  m: PartyMsg;
}

export const PARTY = {
  /** a sealed message older than this (sender clock vs ours) is dropped: replays of captured frames */
  maxAgeMs: 3 * 60_000,
  /** positions closer than this are left alone (no seek for small drift) */
  driftSec: 1.25,
  /** the controller re-states position this often while playing */
  tickMs: 4000,
  /** a member that waits for a slow one gives up after this */
  waitMs: 12_000,
  /** chat: characters per message, messages kept, one message per this many ms per sender */
  chatMax: 500,
  chatKeep: 60,
  chatEveryMs: 700,
  /** names shown */
  nameMax: 32,
  /** an episode change from another home is honoured only to the next / previous episode, at most this often */
  episodeEveryMs: 45_000,
  /** copies whose runtimes differ by more than this get a note in the chat */
  runtimeWarnSec: 45,
  /** invite lifetime */
  inviteMs: 12 * 3600_000,
} as const;

const b64u = {
  enc(s: string): string {
    const bytes = new TextEncoder().encode(s);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  dec(s: string): string {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  },
};

/** "evsiu-party-1.<base64url json>" */
export function encodeInvite(inv: PartyInvite): string {
  return `evsiu-party-1.${b64u.enc(JSON.stringify(inv))}`;
}

const titleOk = (t: unknown): t is PartyTitle => {
  const x = t as PartyTitle;
  return (
    !!x &&
    (x.kind === 'movie' || x.kind === 'show') &&
    typeof x.id === 'string' &&
    /^[A-Za-z0-9._:-]{1,80}$/.test(x.id) &&
    typeof x.name === 'string' &&
    x.name.length <= 200 &&
    (x.season === undefined || (Number.isInteger(x.season) && x.season >= 0 && x.season < 1000)) &&
    (x.episode === undefined || (Number.isInteger(x.episode) && x.episode >= 0 && x.episode < 10000)) &&
    (x.durationSec === undefined || (typeof x.durationSec === 'number' && x.durationSec >= 0 && x.durationSec < 100_000))
  );
};

/** parse and check an invite (a pasted code, or the fragment of a join link); null when it isn't one or has expired */
export function decodeInvite(code: string, now = Date.now()): PartyInvite | null {
  const raw = code.trim().replace(/^.*#/, '');
  const m = /^evsiu-party-1\.([A-Za-z0-9_-]{10,3000})$/.exec(raw);
  if (!m) return null;
  let inv: PartyInvite;
  try {
    inv = JSON.parse(b64u.dec(m[1])) as PartyInvite;
  } catch {
    return null;
  }
  if (!inv || inv.v !== 1 || typeof inv.r !== 'string' || !/^wss?:\/\/[A-Za-z0-9.-]+(:\d+)?(\/[A-Za-z0-9._~/-]*)?$/.test(inv.r)) return null;
  if (typeof inv.i !== 'string' || !ROOM_ID.test(inv.i)) return null;
  if (typeof inv.k !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(inv.k)) return null;
  if (!titleOk(inv.t) || typeof inv.h !== 'string' || typeof inv.x !== 'number' || inv.x < now) return null;
  return { v: 1, r: inv.r, i: inv.i, k: inv.k, t: inv.t, h: inv.h.slice(0, PARTY.nameMax), x: inv.x };
}

/** an incoming plaintext message is well-formed (anything else is dropped before the engine sees it) */
export function envelopeOk(e: unknown): e is PartyEnvelope {
  const x = e as PartyEnvelope;
  if (!x || x.v !== 1 || typeof x.from !== 'string' || !/^[A-Za-z0-9_-]{8,32}$/.test(x.from)) return false;
  if (typeof x.name !== 'string' || x.name.length > PARTY.nameMax) return false;
  if (!Number.isSafeInteger(x.seq) || x.seq < 0 || !Number.isFinite(x.at)) return false;
  const m = x.m as PartyMsg;
  if (!m || typeof m !== 'object') return false;
  switch (m.k) {
    case 'hello':
      return titleOk(m.title) && typeof m.want === 'boolean' && (m.remote === undefined || typeof m.remote === 'boolean') && (m.ctl === undefined || typeof m.ctl === 'boolean');
    case 'state':
      return typeof m.playing === 'boolean' && typeof m.pos === 'number' && Number.isFinite(m.pos) && m.pos >= 0 && m.pos < 100_000 && titleOk(m.title) && typeof m.ctl === 'boolean';
    case 'chat':
      return typeof m.text === 'string' && m.text.length > 0 && m.text.length <= PARTY.chatMax;
    case 'wait':
    case 'ready':
    case 'bye':
      return true;
    default:
      return false;
  }
}

/** same title (and the same episode of it) */
export function sameTitle(a: PartyTitle, b: PartyTitle): boolean {
  return a.kind === b.kind && a.id === b.id && (a.season ?? -1) === (b.season ?? -1) && (a.episode ?? -1) === (b.episode ?? -1);
}
