// Watch party across homes: every message is sealed with AES-256-GCM under the room key from the invite, with the room
// id as associated data (a frame can't be moved to another room). The relay only ever sees the sealed text.
import { envelopeOk, type PartyEnvelope } from '../../../shared/party';

const toB64u = (b: Uint8Array): string => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64u = (s: string): Uint8Array => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** a fresh room key (32 random bytes), base64url */
export function newRoomKey(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return toB64u(b);
}
/** a fresh room id (16 random bytes, base64url: 22 characters) */
export function newRoomId(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return toB64u(b);
}
/** a sender id for one join (12 random bytes) */
export function newSenderId(): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return toB64u(b);
}

/** WebCrypto's AES is offered only on secure pages (https, localhost); TV web views open the home server over plain http */
export function subtleAvailable(): boolean {
  return typeof crypto !== 'undefined' && !!crypto.subtle && typeof crypto.subtle.importKey === 'function';
}
/** random numbers are what the party really needs: they exist on plain-http pages too; AES then comes from a small,
 *  audited library (@noble/ciphers), loaded only on those screens */
export function partyCryptoAvailable(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function';
}

type Aead = { seal(iv: Uint8Array, pt: Uint8Array): Promise<Uint8Array>; open(iv: Uint8Array, ct: Uint8Array): Promise<Uint8Array> };

async function subtleAead(raw: Uint8Array, aad: Uint8Array): Promise<Aead> {
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return {
    seal: async (iv, pt) => new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource }, key, pt as BufferSource)),
    open: async (iv, ct) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource }, key, ct as BufferSource)),
  };
}
async function nobleAead(raw: Uint8Array, aad: Uint8Array): Promise<Aead> {
  const { gcm } = await import('@noble/ciphers/aes.js');
  // the same AES-256-GCM (ciphertext followed by the 16-byte tag), so both kinds of screen read each other's frames
  return {
    seal: async (iv, pt) => gcm(raw, iv, aad).encrypt(pt),
    open: async (iv, ct) => gcm(raw, iv, aad).decrypt(ct),
  };
}

export class Sealer {
  private constructor(private aead: Aead) {}
  /** `engine` is for tests: force one implementation */
  static async create(keyB64u: string, roomId: string, engine: 'auto' | 'subtle' | 'noble' = 'auto'): Promise<Sealer> {
    const raw = fromB64u(keyB64u);
    if (raw.length !== 32) throw new Error('bad party key');
    const aad = new TextEncoder().encode(`evsiu-party-1:${roomId}`);
    const useSubtle = engine === 'subtle' || (engine === 'auto' && subtleAvailable());
    return new Sealer(useSubtle ? await subtleAead(raw, aad) : await nobleAead(raw, aad));
  }
  async seal(e: PartyEnvelope): Promise<string> {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ct = await this.aead.seal(iv, new TextEncoder().encode(JSON.stringify(e)));
    const out = new Uint8Array(iv.length + ct.length);
    out.set(iv);
    out.set(ct, iv.length);
    return toB64u(out);
  }
  /** null for anything that isn't a well-formed message sealed under this room's key */
  async open(d: string): Promise<PartyEnvelope | null> {
    try {
      const b = fromB64u(d);
      if (b.length < 12 + 16 + 2 || b.length > 4096) return null;
      const pt = await this.aead.open(b.subarray(0, 12), b.subarray(12));
      const e = JSON.parse(new TextDecoder().decode(pt)) as unknown;
      return envelopeOk(e) ? e : null;
    } catch {
      return null;
    }
  }
}

/** a short link's sealed invite (shared/partyLink.ts): the same AES-256-GCM, bound to the link's id */
export async function sealLinkText(keyB64u: string, id: string, text: string): Promise<string> {
  const raw = fromB64u(keyB64u);
  const aad = new TextEncoder().encode(`evsiu-link-1:${id}`);
  const aead = subtleAvailable() ? await subtleAead(raw, aad) : await nobleAead(raw, aad);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await aead.seal(iv, new TextEncoder().encode(text));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return toB64u(out);
}
/** null when the blob isn't sealed under that key and id */
export async function openLinkText(keyB64u: string, id: string, blob: string): Promise<string | null> {
  try {
    const raw = fromB64u(keyB64u);
    const aad = new TextEncoder().encode(`evsiu-link-1:${id}`);
    const aead = subtleAvailable() ? await subtleAead(raw, aad) : await nobleAead(raw, aad);
    const b = fromB64u(blob);
    return new TextDecoder().decode(await aead.open(b.subarray(0, 12), b.subarray(12)));
  } catch {
    return null;
  }
}
