// A server restart (deploy, a friend's auto-update) under a playing live channel: its play token keeps the channel (15 Dec 2026: the
// relay answered 401 "Stream link expired" for ~50 s after the 06:17Z deploy, until the player started a new session).
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { playExtraFrom, playExtraOf, type PlayToken } from '../../server/src/catalog/catalog';
import { PlayTokenStore, type StoredPlayToken } from '../../server/src/security/sessions';
import { LIVE_LOAD_POLICIES, liveHlsConfig } from '../../web/src/player/liveStart';

type T = StoredPlayToken & Pick<PlayToken, 'multi' | 'subs' | 'liveUrl' | 'liveName' | 'livePreview' | 'liveCap' | 'liveRewind' | 'liveHevcOk'>;
const live = { liveUrl: 'https://cdn.example/espn/master.m3u8?k=secretkey', liveName: 'ESPN', liveRewind: true, liveHevcOk: true, liveCap: { maxHeight: 720, maxBw: 6_000_000 } };

function stores() {
  const db = new DatabaseSync(':memory:');
  const secret = randomBytes(32);
  const mk = () => {
    const s = new PlayTokenStore<T>(db, secret, 3_600_000);
    s.hydrate = (t) => ({ ...t, ...playExtraFrom(t.extra) });
    s.extraOf = (t) => playExtraOf(t);
    return s;
  };
  return { db, mk };
}

describe('live play tokens survive a restart', () => {
  it('the restarted server still knows the channel, cap, rewind and HEVC choice of the token', () => {
    const { mk } = stores();
    const a = mk();
    const tok = a.issue({ sid: 's1', itemId: 'ch1', playSessionId: 'p', ...live });
    const b = mk(); // the restarted BFF: nothing in memory
    const pt = b.get(tok, true)!;
    expect(pt.sid).toBe('s1');
    expect(pt.liveUrl).toBe(live.liveUrl);
    expect(pt.liveName).toBe('ESPN');
    expect(pt.liveRewind).toBe(true);
    expect(pt.liveHevcOk).toBe(true);
    expect(pt.liveCap).toEqual({ maxHeight: 720, maxBw: 6_000_000 });
    expect(pt.livePreview).toBeUndefined();
  });
  it('a preview token stays a preview (never a screen, never rewind)', () => {
    const { mk } = stores();
    const tok = mk().issue({ sid: 's1', itemId: 'ch1', playSessionId: 'p', liveUrl: live.liveUrl, livePreview: true });
    const pt = mk().get(tok)!;
    expect(pt.livePreview).toBe(true);
    expect(pt.liveRewind).toBeUndefined();
  });
  it('a later persist (audio/subtitle details) keeps the live part', () => {
    const { mk } = stores();
    const a = mk();
    const tok = a.issue({ sid: 's1', itemId: 'ch1', playSessionId: 'p', ...live });
    a.persist(tok, playExtraOf(a.get(tok)!));
    expect(mk().get(tok)?.liveUrl).toBe(live.liveUrl);
  });
  it('the stored row is sealed under the token: no upstream URL or key in the DB, and another token cannot open it', () => {
    const { db, mk } = stores();
    const a = mk();
    const tok = a.issue({ sid: 's1', itemId: 'ch1', playSessionId: 'p', ...live });
    const rows = db.prepare('SELECT * FROM play_tokens').all() as { extra: string; tok_hash: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].extra.startsWith('x1.')).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('secretkey');
    expect(JSON.stringify(rows)).not.toContain('cdn.example');
    // a different token never finds it (hash) and a moved row never opens (AAD = token)
    const other = mk().issue({ sid: 's2', itemId: 'ch2', playSessionId: 'q' });
    db.prepare('UPDATE play_tokens SET extra = ? WHERE tok_hash != ?').run(rows[0].extra, rows[0].tok_hash);
    const b = mk();
    expect(b.get(other)?.liveUrl).toBeUndefined();
    expect(b.get(tok)?.liveUrl).toBe(live.liveUrl);
  });
  it('a film token writes no extra at issue; rows written before the seal (plain JSON) still read', () => {
    const { db, mk } = stores();
    const a = mk();
    const tok = a.issue({ sid: 's1', itemId: 'film', playSessionId: 'p' });
    expect((db.prepare('SELECT extra FROM play_tokens').get() as { extra: string | null }).extra).toBeNull();
    db.prepare('UPDATE play_tokens SET extra = ?').run(JSON.stringify({ live: { liveUrl: 'https://x.example/a.m3u8' } }));
    expect(mk().get(tok)?.liveUrl).toBe('https://x.example/a.m3u8');
  });
  it('junk in the live part is dropped, not trusted', () => {
    expect(playExtraFrom(JSON.stringify({ live: { liveUrl: 'javascript:alert(1)' } })).liveUrl).toBeUndefined();
    expect(playExtraFrom(JSON.stringify({ live: { liveUrl: 'https://a/b', liveRewind: 'yes', liveCap: { maxHeight: 'x' } } }))).toEqual({ liveUrl: 'https://a/b' });
  });
});

describe('live player rides over a server restart', () => {
  type Retry = { maxNumRetry: number; retryDelayMs: number; maxRetryDelayMs: number; shouldRetry: (c: { maxNumRetry: number }, n: number, t: boolean, r: { code?: number } | undefined, retry: boolean) => boolean };
  const pol = LIVE_LOAD_POLICIES as unknown as Record<'playlistLoadPolicy' | 'fragLoadPolicy', { default: { errorRetry: Retry } }>;
  it('no server (status 0) is retried, 2 s apart at most, for about a minute of playlist polls', () => {
    const r = pol.playlistLoadPolicy.default.errorRetry;
    expect(r.shouldRetry(r, 0, false, { code: 0 }, false)).toBe(true);
    expect(r.shouldRetry(r, r.maxNumRetry, false, { code: 0 }, false)).toBe(false);
    expect(r.maxRetryDelayMs).toBeLessThanOrEqual(2000);
    expect(r.maxNumRetry * r.maxRetryDelayMs).toBeGreaterThanOrEqual(55_000);
    const f = pol.fragLoadPolicy.default.errorRetry;
    expect(f.shouldRetry(f, 0, false, { code: 0 }, false)).toBe(true);
  });
  it('a real refusal (4xx) or a parse error still ends at once; 5xx keeps hls.js own answer', () => {
    const r = pol.playlistLoadPolicy.default.errorRetry;
    expect(r.shouldRetry(r, 0, false, { code: 401 }, false)).toBe(false);
    expect(r.shouldRetry(r, 0, false, undefined, false)).toBe(false);
    expect(r.shouldRetry(r, 0, false, { code: 502 }, true)).toBe(true);
  });
  it('the live config carries the policies', () => {
    const c = liveHlsConfig({}) as Record<string, unknown>;
    expect(c.playlistLoadPolicy).toBe((LIVE_LOAD_POLICIES as Record<string, unknown>).playlistLoadPolicy);
    expect(c.fragLoadPolicy).toBe((LIVE_LOAD_POLICIES as Record<string, unknown>).fragLoadPolicy);
  });
});
