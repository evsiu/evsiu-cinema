import { describe, expect, it } from 'vitest';
import { encodeInvite, PARTY, type PartyInvite } from '../../shared/party';
import { PAIR, TvPairing } from '../../server/src/party/pairing';

const invite = (): string => {
  const inv: PartyInvite = { v: 1, r: 'wss://party.example.com', i: 'A'.repeat(22), k: 'B'.repeat(43), t: { kind: 'movie', id: 'tmdb-movie-603', name: 'The Matrix' }, h: 'Edison', x: Date.now() + PARTY.inviteMs };
  return encodeInvite(inv);
};
const tv = { owner: 'tv-session', guest: false };
const phone = { owner: 'phone-session', guest: false };
const guest = { owner: 'guest-session', guest: true };

describe('watch party → TV pairing', () => {
  it('a phone sends a party to the code the TV shows; the TV gets it once, then the code is gone', () => {
    const p = new TvPairing();
    const { code } = p.open(tv, 'Living room');
    expect(code).toMatch(/^[A-HJ-NP-Z]{6}$/);
    expect(p.poll(tv, code)).toEqual({ invite: null });
    expect(p.waiting(phone)).toEqual([{ code, name: 'Living room', ageSec: 0 }]);
    p.send(phone, code.toLowerCase(), `https://media.example/together/join#${invite()}`);
    expect(p.waiting(phone)).toEqual([]); // taken
    expect(p.poll(tv, code).invite).toMatch(/^evsiu-party-1\./); // only the code part, never the host page
    expect(() => p.poll(tv, code)).toThrow(/expired/);
  });

  it('only the TV that opened a code can read it', () => {
    const p = new TvPairing();
    const { code } = p.open(tv, 'TV');
    p.send(phone, code, invite());
    expect(() => p.poll(phone, code)).toThrow();
    expect(p.poll(tv, code).invite).toBeTruthy();
  });

  it('refuses junk and expired links, wrong codes, and guessing', () => {
    const p = new TvPairing();
    const { code } = p.open(tv, 'TV');
    expect(() => p.send(phone, code, 'hello')).toThrow(/party link/);
    expect(() => p.send(phone, code, 'evsiu-party-1.' + 'x'.repeat(5000))).toThrow(/party link/);
    for (let i = 0; i < PAIR.misses; i++) expect(() => p.send(phone, 'ZZZZZZ', invite())).toThrow(/No TV/);
    expect(() => p.send(phone, code, invite())).toThrow(/Too many/); // even the right code, for a while
    p.send({ owner: 'someone-else', guest: false }, code, invite());
  });

  it('codes expire, and a TV asking again replaces its old code', () => {
    let t = 1_000_000;
    const p = new TvPairing(() => t);
    const a = p.open(tv, 'TV').code;
    const b = p.open(tv, 'TV').code;
    expect(() => p.poll(tv, a)).toThrow();
    t += PAIR.ttlMs + 1;
    expect(() => p.poll(tv, b)).toThrow(/expired/);
    expect(p.waiting(phone)).toEqual([]);
  });

  it('guests see only their own waiting TVs; the household never sees a guest’s', () => {
    const p = new TvPairing();
    p.open(tv, 'Household TV');
    p.open(guest, 'Guest TV');
    expect(p.waiting(phone).map((x) => x.name)).toEqual(['Household TV']);
    expect(p.waiting(guest).map((x) => x.name)).toEqual(['Guest TV']);
    expect(p.waiting({ owner: 'other-guest', guest: true })).toEqual([]);
  });

  it('names are cleaned', () => {
    const p = new TvPairing();
    p.open(tv, '\u0007' + 'n'.repeat(90));
    expect(p.waiting(phone)[0].name).toHaveLength(PAIR.nameMax);
    p.open(tv, '   ');
    expect(p.waiting(phone)[0].name).toBe('TV');
  });
});
