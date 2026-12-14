// Short party links (shared/partyLink.ts): https://party.example/Ab3dE9xYz12Q instead of a 600-character invite. The
// screen sharing the link seals the invite on the relay under the link's id; the link opens the relay's landing page,
// which sends a friend on to their own evsiu Media. If the relay can't be reached, the long link still works.
import { useEffect, useState } from 'react';
import { decodeInvite } from '../../../shared/party';
import { LINK_BLOB, linkKeys, newLinkCode, relayHttp } from '../../../shared/partyLink';
import { openLinkText, sealLinkText } from './crypto';
import { partyLinkBase, partyRelay } from './session';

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
