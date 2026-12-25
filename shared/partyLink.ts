// Short watch-party links (https://party.example/Ab3dE9xYz12Q). The full invite (relay, room id, room key, title...) is
// long, so the inviting screen seals it under a key derived from a 12-character random code and leaves only that sealed
// text on the relay, under an id that is also derived from the code. The code itself is never stored anywhere: the
// relay keeps a blob it cannot open, deleted when the invite expires. Opening the link (the relay's own landing page, or
// a home server's "Join with a link") derives the same id and key, fetches the blob and opens it.

/** 12 characters of base64url: 72 random bits. Guessing one online is hopeless (each guess is a request), and an invite
 *  lives 12 hours at most */
export const LINK_CODE = /^[A-Za-z0-9_-]{12}$/;
/** the id the relay files a sealed invite under (22 characters: 128 bits of SHA-256) */
export const LINK_ID = /^[A-Za-z0-9_-]{22}$/;
/** a sealed invite: 12-byte nonce + AES-256-GCM text + tag, base64url (a long invite is ~600 bytes) */
export const LINK_BLOB = /^[A-Za-z0-9_-]{40,4000}$/;
/** the relay keeps a link at most this long (an invite lives 12 h) */
export const LINK_MAX_MS = 13 * 3600_000;

const b64u = (b: Uint8Array): string => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

/** a fresh link code */
export function newLinkCode(): string {
  const b = new Uint8Array(9);
  crypto.getRandomValues(b);
  return b64u(b);
}

/** the code a pasted link carries: a bare code, https://host/<code> or https://host/#<code> (null when there is none) */
export function linkCodeOf(text: string): string | null {
  const t = text.trim();
  if (LINK_CODE.test(t)) return t;
  const m = /^https?:\/\/[^/\s]+\/#?([A-Za-z0-9_-]{12})\/?$/.exec(t);
  return m ? m[1] : null;
}

/** the relay's id for a code, and the key that seals the invite (base64url, 32 bytes) */
export function linkKeys(code: string): { id: string; key: string } {
  const id = sha256(new TextEncoder().encode(`evsiu-link-id:${code}`)).subarray(0, 16);
  const key = sha256(new TextEncoder().encode(`evsiu-link-key:${code}`));
  return { id: b64u(id), key: b64u(key) };
}

/** the https address of a relay named wss://… (where its short links and landing page live) */
export function relayHttp(relay: string): string {
  const u = new URL(relay);
  return `${u.protocol === 'ws:' ? 'http:' : 'https:'}//${u.host}`;
}

/** SHA-256 (FIPS 180-4), small and synchronous: TV web views open the home server over plain http, where WebCrypto's
 *  digest is missing, and both ends of a link must derive the same id and key */
export function sha256(msg: Uint8Array): Uint8Array {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(len / 0x20000000));
  dv.setUint32(padded.length - 4, (len << 3) >>> 0);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + W[t]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] += a;
    H[1] += b;
    H[2] += c;
    H[3] += d;
    H[4] += e;
    H[5] += f;
    H[6] += g;
    H[7] += h;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i]);
  return out;
}

/** the ticket a same-home party link carries (https://home/party/<ticket>; server/src/security/guest.ts); null when it isn't one */
export function partyTicketOf(text: string): string | null {
  const m = /^(?:https?:\/\/[^/\s]+(?:\/[^/\s]+)*?)?\/party\/([^/?#\s]{8,4000})\/?$/.exec(text.trim());
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}
