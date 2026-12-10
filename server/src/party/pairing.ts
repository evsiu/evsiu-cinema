// Watch party → TV, without typing on a remote. The TV shows a 6-letter code (and a QR code of a link with it); a
// phone signed in to the same server sends the party link to that code; the TV, polling for it, joins.
// The party link (with its key) only passes through this home's own server, and is dropped as soon as the TV has it.
import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { API } from '../../../shared/api';
import { decodeInvite } from '../../../shared/party';
import { HttpError } from '../errors';

/** no I or O: read off a TV across the room */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const PAIR = { codeLen: 6, ttlMs: 10 * 60_000, max: 200, misses: 10, missWindowMs: 10 * 60_000, nameMax: 40 } as const;

/** who is asking: the server session (`guest`: came in through the guest entrance) */
export interface PairCaller {
  owner: string;
  guest: boolean;
}

interface Pairing {
  code: string;
  owner: string;
  guest: boolean;
  name: string;
  at: number;
  invite: string | null;
}

export class TvPairing {
  private list = new Map<string, Pairing>();
  private misses = new Map<string, number[]>();
  constructor(private now: () => number = Date.now) {}

  private sweep() {
    const t = this.now();
    for (const [k, p] of this.list) if (t - p.at > PAIR.ttlMs) this.list.delete(k);
  }
  private newCode(): string {
    for (;;) {
      let c = '';
      for (let i = 0; i < PAIR.codeLen; i++) c += ALPHABET[randomInt(ALPHABET.length)];
      if (!this.list.has(c)) return c;
    }
  }

  /** a TV asks for a code (a new one replaces this TV's earlier one) */
  open(who: PairCaller, name: string): { code: string; expiresAt: number } {
    this.sweep();
    for (const [k, p] of this.list) if (p.owner === who.owner) this.list.delete(k);
    if (this.list.size >= PAIR.max) this.list.delete(this.list.keys().next().value!);
    const code = this.newCode();
    const at = this.now();
    this.list.set(code, { code, owner: who.owner, guest: who.guest, name: name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, PAIR.nameMax) || 'TV', at, invite: null });
    return { code, expiresAt: at + PAIR.ttlMs };
  }

  /** the TV polls its own code: the party link once (then the code is gone) */
  poll(who: PairCaller, code: string): { invite: string | null } {
    this.sweep();
    const p = this.list.get(code.toUpperCase());
    if (!p || p.owner !== who.owner) throw new HttpError(404, 'That code has expired. A new one is on its way.');
    if (p.invite) this.list.delete(p.code);
    return { invite: p.invite };
  }

  /** TVs waiting for a party that this caller may send to: the household sees the household's; a guest, only its own */
  waiting(who: PairCaller): { code: string; name: string; ageSec: number }[] {
    this.sweep();
    const t = this.now();
    return [...this.list.values()]
      .filter((p) => !p.invite && (who.guest ? p.owner === who.owner : !p.guest))
      .map((p) => ({ code: p.code, name: p.name, ageSec: Math.round((t - p.at) / 1000) }));
  }

  /** a phone sends a party link to a code (typed, scanned or picked from the list) */
  send(who: PairCaller, code: string, invite: string): void {
    this.sweep();
    const t = this.now();
    const recent = (this.misses.get(who.owner) ?? []).filter((x) => t - x < PAIR.missWindowMs);
    if (recent.length >= PAIR.misses) throw new HttpError(429, 'Too many wrong codes. Try again in a few minutes.');
    if (typeof invite !== 'string' || invite.length > 4096 || !decodeInvite(invite)) throw new HttpError(400, 'That isn’t a party link, or it has expired');
    const p = this.list.get(String(code ?? '').trim().toUpperCase());
    if (!p || p.invite) {
      recent.push(t);
      this.misses.set(who.owner, recent);
      if (this.misses.size > 2000) this.misses.delete(this.misses.keys().next().value!);
      throw new HttpError(404, 'No TV is showing that code. Check the code on the TV.');
    }
    p.invite = invite.trim().replace(/^.*#/, '');
  }
}

export function registerPairing(app: FastifyInstance, store: TvPairing, who: (req: FastifyRequest) => PairCaller): void {
  app.post<{ Body: { name?: string } }>(API.partyTv, async (req) => store.open(who(req), typeof req.body?.name === 'string' ? req.body.name : 'TV'));
  app.get(API.partyTvs, async (req) => ({ tvs: store.waiting(who(req)) }));
  app.get<{ Params: { code: string } }>(`${API.partyTv}/:code`, async (req) => store.poll(who(req), req.params.code));
  app.post<{ Params: { code: string }; Body: { invite?: string } }>(`${API.partyTv}/:code`, async (req) => {
    store.send(who(req), req.params.code, String(req.body?.invite ?? ''));
    return { ok: true };
  });
}
