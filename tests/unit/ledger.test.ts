// Round 5 · the progress ledger: conflict rules (property-tested), keys, export/import, the SQLite store, nightly
// backups, and the keep-while-watching rules Maintainerr gets.
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { episodeKey, episodeKeys, exportRows, importEvents, mergeProgress, movieKey, needsWriteBack, parseKey, resumable, resumeCaption, titleKeyOf, userDataFor, type LedgerEvent, type LedgerRow } from '../../shared/ledger';
import { keepOptionsFromEnv, keepSet, keptBy, nextEpisode, protectedTitles } from '../../shared/protect';
import { StateDb } from '../../server/src/state';

const K = movieKey(42);
const D = 7200;
const ev = (at: number, positionSec?: number, extra: Partial<LedgerEvent> = {}): LedgerEvent => ({ key: K, kind: 'movie', tmdb: 42, at, positionSec, durationSec: D, source: 'report', ...extra });
const fold = (evs: LedgerEvent[]) => evs.reduce<LedgerRow | undefined>((row, e) => mergeProgress(row, 'p1', e), undefined)!;

describe('keys never use Jellyfin item ids', () => {
  it('movie / episode keys, TVDB alias, parse round trip', () => {
    expect(movieKey(603)).toBe('movie:tmdb:603');
    expect(episodeKey({ tmdb: 1399, tvdb: 121361 }, 2, 4)).toBe('ep:tmdb:1399:s2e4');
    expect(episodeKey({ tvdb: 121361 }, 2, 4)).toBe('ep:tvdb:121361:s2e4');
    expect(episodeKey({}, 1, 1)).toBeNull();
    expect(episodeKeys({ tmdb: 1, tvdb: 2 }, 1, 3)).toEqual(['ep:tmdb:1:s1e3', 'ep:tvdb:2:s1e3']);
    expect(parseKey('ep:tmdb:1399:s2e4')).toEqual({ kind: 'episode', db: 'tmdb', id: 1399, season: 2, episode: 4 });
    expect(parseKey('jf:abc')).toBeNull();
    expect(titleKeyOf('ep:tmdb:1399:s2e4')).toBe('ep:tmdb:1399');
  });
});

describe('conflict rules (fast-check)', () => {
  const event = fc.record({ at: fc.integer({ min: 1, max: 1e6 }), pos: fc.integer({ min: 0, max: D }) });
  it('latest timestamp wins, whatever order the events arrive in', () => {
    fc.assert(
      fc.property(fc.array(event, { minLength: 1, maxLength: 12 }), fc.integer(), (es, seed) => {
        const evs = es.map((e) => ev(e.at, e.pos));
        const shuffled = [...evs].sort((a, b) => ((a.at * 7919 + seed) % 97) - ((b.at * 7919 + seed) % 97));
        const latest = Math.max(...evs.map((e) => e.at));
        // with equal timestamps the first one stored is kept; compare against "the first event at the latest time"
        const r1 = fold(evs);
        const r2 = fold(shuffled);
        expect(r1.updatedAt).toBe(latest);
        expect(r2.updatedAt).toBe(latest);
        const atLatest = new Set(evs.filter((e) => e.at === latest).map((e) => (e.positionSec! / D > 0.9 ? 0 : e.positionSec)));
        expect(atLatest.has(r1.positionSec)).toBe(true);
        expect(atLatest.has(r2.positionSec)).toBe(true);
      }),
    );
  });
  it('idempotent: delivering the same event twice changes nothing', () => {
    fc.assert(
      fc.property(fc.array(event, { minLength: 1, maxLength: 8 }), (es) => {
        const evs = es.map((e) => ev(e.at, e.pos));
        expect(fold([...evs, ...evs])).toEqual(fold(evs));
      }),
    );
  });
  it('"played" is sticky: later position updates (a rewatch) never clear it; an explicit newer unplayed does', () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 8 }), fc.integer({ min: 1, max: 1e6 }), (es, playedAt) => {
        const r = fold([ev(playedAt, undefined, { played: true }), ...es.map((e) => ev(e.at, e.pos))]);
        expect(r.played).toBe(true);
        // an explicit "unplayed" newer than the last time it was finished clears it; an older one doesn't
        const last = r.playedAt!;
        expect(mergeProgress(r, 'p1', ev(last + 1, undefined, { played: false, explicit: true })).played).toBe(false);
        expect(mergeProgress(r, 'p1', ev(last - 1, undefined, { played: false, explicit: true })).played).toBe(true);
      }),
    );
  });
  it('finishing (> 90 %) marks played and resets the position; an older played flag never rewinds a newer rewatch', () => {
    const done = fold([ev(10, 3000), ev(20, 6900)]);
    expect(done.played).toBe(true);
    expect(done.positionSec).toBe(0);
    const rewatch = fold([ev(10, 6900), ev(30, 1200), ev(20, undefined, { played: true, source: 'jellyfin' })]);
    expect(rewatch.played).toBe(true);
    expect(rewatch.positionSec).toBe(1200);
  });
  it('hidden from Continue Watching until the next real progress', () => {
    const r = fold([ev(10, 1200), ev(11, undefined, { hide: true })]);
    expect(r.hidden).toBe(true);
    expect(resumable(r)).toBe(false);
    expect(fold([ev(10, 1200), ev(11, undefined, { hide: true }), ev(12, 1300)]).hidden).toBe(false);
  });
  it('write-back needs: positions > 5 s apart or played differs', () => {
    const r = fold([ev(10, 1200)]);
    expect(needsWriteBack(r, { positionSec: 1203, played: false })).toBe(false);
    expect(needsWriteBack(r, { positionSec: 0, played: false })).toBe(true);
    expect(needsWriteBack(r, undefined)).toBe(true);
    expect(userDataFor(r)).toEqual({ PlaybackPositionTicks: 1200 * 10_000_000, Played: false, LastPlayedDate: new Date(10).toISOString() });
  });
  it('captions: "Resume S2 · E4 · 31 min left · Get"', () => {
    expect(resumeCaption({ season: 2, episode: 4, positionSec: 19 * 60, durationSec: 50 * 60 }, false)).toBe('Resume · S2 · E4 · 31 min left · Get');
    expect(resumeCaption({ positionSec: 600, durationSec: 7200 }, true)).toBe('Resume · 110 min left');
  });
});

describe('export / import', () => {
  it('round trip through the JSON format, merging with the normal rules', () => {
    const rows = [fold([ev(10, 1200)]), mergeProgress(undefined, 'p1', { key: 'ep:tmdb:9:s1e2', kind: 'episode', tmdb: 9, season: 1, episode: 2, at: 50, played: true, source: 'report' })];
    const exp = exportRows('p1', rows, 'Edison', 1000);
    expect(exp.format).toBe('evsiu-ledger');
    const evs = importEvents(JSON.parse(JSON.stringify(exp)));
    const back = new Map<string, LedgerRow>();
    for (const e of evs) back.set(e.key, mergeProgress(back.get(e.key), 'p2', e));
    expect(back.get(K)!.positionSec).toBe(1200);
    expect(back.get('ep:tmdb:9:s1e2')!.played).toBe(true);
    expect(() => importEvents({ rows: [] })).toThrow(/evsiu-ledger/);
  });
});

describe('StateDb (node:sqlite)', () => {
  it('records, lists, hides, exports, imports, deletes', () => {
    const db = new StateDb(':memory:');
    db.ledger.record('a', ev(100, 1500, { itemId: 'item1' }));
    db.ledger.record('a', { key: 'ep:tmdb:9:s1e1', kind: 'episode', tmdb: 9, season: 1, episode: 1, at: 200, positionSec: 300, durationSec: 3000, source: 'report' });
    db.ledger.record('b', ev(150, 600));
    expect(db.ledger.list('a').map((r) => r.key)).toEqual(['ep:tmdb:9:s1e1', K]);
    expect(db.ledger.byKey(K).map((r) => r.profile).sort()).toEqual(['a', 'b']);
    expect(db.ledger.byTitle('ep:tmdb:9')).toHaveLength(1);
    expect(db.ledger.get('a', K)!.itemId).toBe('item1');
    db.ledger.markSynced('a', K, 'item2', 999);
    expect(db.ledger.get('a', K)).toMatchObject({ itemId: 'item2', syncedAt: 999 });
    expect(db.ledger.hide('a', 'ep:tmdb:9')).toBe(1);
    const exp = db.ledger.export('a', 'A');
    expect(exp.rows).toHaveLength(2);
    const db2 = new StateDb(':memory:');
    expect(db2.ledger.import('a', exp).applied).toBeGreaterThanOrEqual(2);
    expect(db2.ledger.get('a', K)!.positionSec).toBe(1500);
    expect(db.ledger.deleteProfile('a')).toBe(2);
    expect(db.ledger.profiles()).toEqual(['b']);
  });
  it('nightly backup: VACUUM INTO a dated copy, keep the newest N', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-state-'));
    const db = new StateDb(join(dir, 'state.db'));
    db.ledger.record('a', ev(100, 1500));
    const backups = join(dir, 'backups');
    for (let d = 1; d <= 5; d++) db.backup(backups, 3, new Date(Date.UTC(2026, 9, d, 3, 30)));
    writeFileSync(join(backups, 'unrelated.txt'), 'x');
    const files = readdirSync(backups).filter((f) => f.endsWith('.db')).sort();
    expect(files).toEqual(['evsiu-state-20261003-033000.db', 'evsiu-state-20261004-033000.db', 'evsiu-state-20261005-033000.db']);
    const copy = new StateDb(join(backups, files[2]));
    expect(copy.ledger.get('a', K)!.positionSec).toBe(1500);
    const stop = db.scheduleNightly(backups, '03:30');
    stop();
  });
  it('invites: hashed codes, atomic uses, expiry, revoke', () => {
    const db = new StateDb(':memory:');
    db.addInvite({ id: 'i1', createdAt: 1, expiresAt: 10_000, maxUses: 2 }, 'ABCD-EFGH-JKLM');
    expect(db.inviteByCode('abcd efgh jklm')?.id).toBe('i1');
    expect(db.db.prepare('SELECT code_hash FROM invites').get()).not.toMatchObject({ code_hash: 'ABCDEFGHJKLM' });
    expect(db.useInvite('i1', 5)).toBe(true);
    expect(db.useInvite('i1', 5)).toBe(true);
    expect(db.useInvite('i1', 5)).toBe(false);
    db.releaseInvite('i1');
    expect(db.useInvite('i1', 20_000)).toBe(false); // expired
    db.revokeInvite('i1');
    expect(db.inviteByCode('ABCD-EFGH-JKLM')?.revoked).toBe(true);
  });
  it('audit log: append-only, newest first, prune', () => {
    const db = new StateDb(':memory:');
    db.audit.add({ actor: 'a', action: 'login', ip: '192.168.1.5' }, 1000);
    db.audit.add({ actor: 'a', action: 'profile.create', target: 'x', detail: { name: 'Mia' } }, 2000);
    expect(db.audit.list().map((e) => e.action)).toEqual(['profile.create', 'login']);
    expect(db.audit.prune(1, 2000 + 86_400_000 + 1)).toBe(2);
  });
});

describe('keep-while-watching (Maintainerr)', () => {
  const now = Date.UTC(2026, 9, 13);
  const day = 86_400_000;
  const row = (profile: string, key: string, at: number, x: Partial<LedgerRow> = {}): LedgerRow => {
    const pk = parseKey(key)!;
    return { profile, key, kind: pk.kind, tmdb: pk.id, season: pk.season, episode: pk.episode, positionSec: 600, durationSec: 3000, played: false, updatedAt: at, source: 'report', hidden: false, ...x };
  };
  it('mid-way within 60 days → protected; everyone finished and nothing for 30 days → evictable', () => {
    const list = protectedTitles(
      [
        row('a', 'movie:tmdb:1', now - 45 * day), // mid-way, 45 days idle → still protected (abandon = 60)
        row('a', 'movie:tmdb:2', now - 61 * day), // abandoned
        row('a', 'movie:tmdb:3', now - 40 * day, { played: true, positionSec: 0, playedAt: now - 40 * day }), // finished long ago
        row('b', 'movie:tmdb:4', now - 3 * day, { played: true, positionSec: 0, playedAt: now - 3 * day }), // finished 3 days ago → recent
      ],
      { now },
    );
    expect(list.map((p) => p.id).sort()).toEqual([1, 4]);
    expect(list.find((p) => p.id === 1)!.viewers[0].state).toBe('watching');
    expect(list.find((p) => p.id === 4)!.reason).toMatch(/30 days/);
  });
  it('series: the episode in progress plus the next one (rolling into the next season); nextEpisodes: 2 is still available', () => {
    const counts = { 'ep:tmdb:9': { 1: 6, 2: 8 } };
    const rows = [row('a', 'ep:tmdb:9:s1e5', now - day, { played: true, positionSec: 0 }), row('a', 'ep:tmdb:9:s1e6', now - day / 2, { positionSec: 900 })];
    expect(protectedTitles(rows, { now, episodeCounts: counts })[0].keepEpisodes).toEqual([{ season: 1, episode: 6 }, { season: 2, episode: 1 }]);
    const [p] = protectedTitles(rows, { now, episodeCounts: counts, nextEpisodes: 2 });
    expect(p.kind).toBe('series');
    expect(p.keepEpisodes).toEqual([{ season: 1, episode: 6 }, { season: 2, episode: 1 }, { season: 2, episode: 2 }]);
    expect(nextEpisode(2, 8, counts['ep:tmdb:9'])).toBeNull();
    expect(nextEpisode(3, 4)).toEqual({ season: 3, episode: 5, assumed: true });
  });
  it('one profile finished, another still watching → protected until the other one is done', () => {
    const counts = { 'ep:tmdb:7': { 1: 2 } };
    const [p] = protectedTitles([row('a', 'ep:tmdb:7:s1e2', now - 50 * day, { played: true, positionSec: 0 }), row('b', 'ep:tmdb:7:s1e1', now - 50 * day, { positionSec: 300 })], { now, episodeCounts: counts });
    expect(p.viewers.map((v) => `${v.profile}:${v.state}`).sort()).toEqual(['a:finished', 'b:watching']);
  });
});

describe('keep set (phase 2, item 8): the viewer\'s actual place, short rules', () => {
  const now = Date.UTC(2026, 9, 13);
  const row = (profile: string, key: string, at: number, x: Partial<LedgerRow> = {}): LedgerRow => {
    const pk = parseKey(key)!;
    return { profile, key, kind: pk.kind, tmdb: pk.id, season: pk.season, episode: pk.episode, positionSec: 600, durationSec: 3000, played: false, updatedAt: at, source: 'report', hidden: false, ...x };
  };
  const H = 3_600_000;
  const opts = { now, ...keepOptionsFromEnv({}) };
  const eps = { 'ep:tmdb:5': { 1: 10 } };
  it('keys off the row touched last, not the highest-numbered episode (skip-around, finale first)', () => {
    // played E10 (the finale) long ago, then went back to E2 and is part-way through it
    const rows = [row('a', 'ep:tmdb:5:s1e10', now - 5 * H, { played: true, positionSec: 0 }), row('a', 'ep:tmdb:5:s1e2', now - H, { positionSec: 600 })];
    const [k] = keepSet(rows, { ...opts, episodeCounts: eps });
    expect(k.episodes).toEqual([{ season: 1, episode: 2 }, { season: 1, episode: 3 }]);
    expect(k.profiles).toEqual(['a']);
  });
  it('the finale played earlier never marks the series done; finishing the finale last does', () => {
    const early = [row('a', 'ep:tmdb:5:s1e10', now - 5 * H, { played: true, positionSec: 0 }), row('a', 'ep:tmdb:5:s1e4', now - H, { positionSec: 300 })];
    expect(protectedTitles(early, { now, ...keepOptionsFromEnv({}), episodeCounts: eps })[0].viewers[0].state).toBe('watching');
    const last = [row('a', 'ep:tmdb:5:s1e4', now - 5 * H, { played: true, positionSec: 0 }), row('a', 'ep:tmdb:5:s1e10', now - H, { played: true, positionSec: 0 })];
    expect(keepSet(last, { ...opts, episodeCounts: eps })).toEqual([]);
  });
  it('a Played episode being rewatched (position inside the resume window) is in progress and is kept', () => {
    const [k] = keepSet([row('a', 'ep:tmdb:5:s1e3', now - H, { played: true, positionSec: 900 })], { ...opts, episodeCounts: eps });
    expect(k.episodes).toEqual([{ season: 1, episode: 3 }, { season: 1, episode: 4 }]);
  });
  it('a finished episode keeps only the queued next one, and only while the viewer is active (12 h)', () => {
    const rows = (at: number) => [row('a', 'ep:tmdb:5:s1e3', at, { played: true, positionSec: 0 })];
    expect(keepSet(rows(now - H), { ...opts, episodeCounts: eps })[0].episodes).toEqual([{ season: 1, episode: 4 }]);
    expect(keepSet(rows(now - 13 * H), { ...opts, episodeCounts: eps })).toEqual([]);
  });
  it('a movie: kept while part-way and active; finished (> 90 %) or idle for 12 h it is not', () => {
    const m = (pos: number, at: number) => [row('a', 'movie:tmdb:7', at, { positionSec: pos })];
    expect(keepSet(m(1800, now - H), opts).map((k) => k.titleKey)).toEqual(['movie:tmdb:7']);
    expect(keepSet(m(3300, now - H), opts)).toEqual([]);
    expect(keepSet(m(1800, now - 13 * H), opts)).toEqual([]);
  });
  it('keptBy answers for an episode file, a whole series and a movie', () => {
    const set = keepSet([row('a', 'ep:tmdb:5:s1e3', now - H, { positionSec: 600 }), row('b', 'movie:tmdb:7', now - H, { positionSec: 1800 })], { ...opts, episodeCounts: eps });
    expect(keptBy(set, { kind: 'episode', tmdbId: 5, season: 1, episodes: [3] })).toBeTruthy();
    expect(keptBy(set, { kind: 'episode', tmdbId: 5, season: 1, episodes: [4] })).toBeTruthy();
    expect(keptBy(set, { kind: 'episode', tmdbId: 5, season: 1, episodes: [1, 2] })).toBeUndefined();
    expect(keptBy(set, { kind: 'series', tmdbId: 5 })).toBeTruthy();
    expect(keptBy(set, { kind: 'movie', tmdbId: 7 })).toBeTruthy();
    expect(keptBy(set, { kind: 'movie', tmdbId: 8 })).toBeUndefined();
  });
});
