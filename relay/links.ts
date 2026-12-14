// Short party links on the relay (shared/partyLink.ts): PUT /link/<id> files a sealed invite once, GET /link/<id> hands it
// back until it expires, and /<code> is the landing page a friend's link opens. The relay can't open what it keeps: the
// key comes from the code, which is only in the link.
import { LANDING_CSP } from './landing';
import { LINK_BLOB, LINK_CODE, LINK_ID, LINK_MAX_MS } from '../shared/partyLink';

export interface LinkEntry {
  /** expires (ms since epoch) */
  x: number;
  /** the sealed invite */
  c: string;
}
export interface LinkStore {
  get(): Promise<LinkEntry | undefined>;
  /** keep until `x`, then forget */
  put(e: LinkEntry): Promise<void>;
}
export interface LinkReply {
  status: number;
  body: string;
  type?: string;
}

const CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, PUT, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '86400',
};
export const linkCors = CORS;
/** the landing page's headers: its own strict CSP, never cached, never framed, no referrer */
export const LANDING_CSP_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': LANDING_CSP,
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
};

/** /link/<id> → the id, or null for any other path */
export const linkPath = (path: string): string | null => {
  const m = /^\/link\/([^/]+)$/.exec(path);
  return m && LINK_ID.test(m[1]) ? m[1] : null;
};
/** /<code> (a friend opening a short link) */
export const isLandingPath = (path: string): boolean => LINK_CODE.test(path.replace(/^\/+|\/+$/g, ''));

export async function handleLink(method: string, body: string, store: LinkStore, now = Date.now()): Promise<LinkReply> {
  if (method === 'GET') {
    const e = await store.get();
    if (!e || e.x < now) return { status: 404, body: 'gone' };
    return { status: 200, body: JSON.stringify(e), type: 'application/json' };
  }
  if (method !== 'PUT') return { status: 405, body: 'method' };
  if (body.length > 4500) return { status: 413, body: 'size' };
  let e: LinkEntry;
  try {
    e = JSON.parse(body) as LinkEntry;
  } catch {
    return { status: 400, body: 'json' };
  }
  if (!e || typeof e.c !== 'string' || !LINK_BLOB.test(e.c) || typeof e.x !== 'number' || !Number.isFinite(e.x) || e.x <= now || e.x > now + LINK_MAX_MS) return { status: 400, body: 'bad' };
  // write once: nobody can swap the party behind a link that is already out
  const had = await store.get();
  if (had && had.x >= now) return { status: 409, body: 'taken' };
  await store.put({ x: Math.round(e.x), c: e.c });
  return { status: 201, body: 'ok' };
}
