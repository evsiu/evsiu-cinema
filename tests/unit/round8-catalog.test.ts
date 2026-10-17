// Round 8 · catalog engine units: kids certification gating in the planner, the "Popular on" diversity cap, the
// Netflix service page split, chart ranks kept through gaps, Netflix title matching with season / week / provider
// hints, current service names, the snapshot backend's scopes.
import { describe, expect, it } from 'vitest';
import { chart, PagePlanner, type Candidate } from '../../shared/catalog/merge';
import { matchTitle, type MatchCandidate } from '../../shared/catalog/netflix';
import { kidsCertOk, planHome, planService, type CatalogBackend, type DiscoverQuery } from '../../shared/catalog/plan';
import { resolveProviders, SERVICES } from '../../shared/catalog/services';
import { allowedForProfile } from '../../shared/filters';
import { SnapshotBackend } from '../../web/src/data/mock/realtitles';

const NOW = new Date('2026-10-13T12:00:00Z');
const c = (key: string, o: Partial<Candidate> = {}): Candidate => ({ key, kind: 'movie', title: key, hasPoster: true, voteCount: 900, language: 'en', genreIds: [16], ...o });

class KidsBackend implements CatalogBackend {
  calls: DiscoverQuery[] = [];
  async discover(q: DiscoverQuery): Promise<Candidate[]> {
    this.calls.push(q);
    return Array.from({ length: 20 }, (_, i) => c(`${q.kind}:${(q.providers?.[0] ?? 0) * 100 + i + (q.page ?? 1) * 1000 + Number((q.genres ?? '0').split('|')[0])}`, { kind: q.kind, genreIds: q.genres ? q.genres.split('|').map(Number) : [16] }));
  }
  async trending(): Promise<Candidate[]> {
    // adult animation trending, uncertified, next to two rated family films
    return [c('movie:t1', { title: 'Uncertified Anime' }), c('tv:t2', { kind: 'tv', title: 'TV-MA Cartoon', cert: 'TV-MA' }), c('movie:t3', { cert: 'PG', genreIds: [16, 10751] }), c('movie:t4', { cert: 'G', genreIds: [10751] })];
  }
  async netflix() {
    return { week: '2026-10-04', films: [c('movie:n1', { cert: 'R' }), c('movie:n2')], tv: [c('tv:n3', { kind: 'tv' })], nonEnglish: [] };
  }
}

describe('kids: only certified titles from un-filtered lists', () => {
  it('kidsCertOk: known and within the ceiling; unknown never', () => {
    const ok = kidsCertOk({ kids: true, kidsMaxCert: 'PG' });
    expect([ok(c('a', { cert: 'PG' })), ok(c('b', { cert: 'TV-Y7' })), ok(c('c', { cert: 'PG-13' })), ok(c('d', { cert: 'TV-MA' })), ok(c('e'))]).toEqual([true, true, false, false, false]);
    expect(kidsCertOk({ kids: false })(c('e'))).toBe(true);
  });
  it('allowedForProfile: a limited profile never sees an unknown certification (even with a PG-13 ceiling)', () => {
    expect(allowedForProfile({ cert: undefined }, { maxCert: 'PG-13' })).toBe(false);
    expect(allowedForProfile({ cert: '' }, { maxCert: 'R' })).toBe(false);
    expect(allowedForProfile({ cert: 'TV-14' }, { maxCert: 'PG-13' })).toBe(true);
    expect(allowedForProfile({ cert: undefined }, null)).toBe(true);
  });
  it('planHome(kids): trending / charts contribute only certified titles; the Netflix chart is not even fetched', async () => {
    const b = new KidsBackend();
    let nfCalls = 0;
    const nf = b.netflix.bind(b);
    b.netflix = async () => (nfCalls++, nf());
    const rows = await planHome(b, { netflix: [8], hulu: [15] }, { now: NOW, kids: true });
    const keys = new Set(rows.flatMap((r) => r.items.map((m) => m.key)));
    expect(keys.has('movie:t1')).toBe(false);
    expect(keys.has('tv:t2')).toBe(false);
    expect(nfCalls).toBe(0);
    expect(rows.some((r) => r.id === 'trending')).toBe(false); // only 2 certified trending titles → below the row minimum
  });
});

describe('"Popular on" rows: capped, hidden without ≥ 4 fresh titles', () => {
  it('takeFresh never pushes a title into a third row group and drops a row of repeats', () => {
    const p = new PagePlanner(2, 4);
    const a = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}` }));
    p.take(a, 20, 'top10');
    p.take(a, 20);
    expect(p.takeFresh(a, 20)).toBeNull(); // 20/20 repeats (the audit's "Popular on Netflix")
    const mixed = [...a.slice(0, 10), ...Array.from({ length: 5 }, (_, i) => ({ key: `f${i}` }))];
    expect(p.takeFresh(mixed, 20)!.map((x) => x.key)).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
  });
});

describe('Netflix service page', () => {
  it('official films and shows rows (published order, ranks kept through a gap); other services a popularity Top 10', async () => {
    const b = new KidsBackend();
    b.netflix = async () => ({ week: '2026-10-04', films: [c('movie:n1', { chartRank: 1 }), c('movie:n3', { chartRank: 3 }), c('movie:n4', { chartRank: 4 }), c('movie:n5', { chartRank: 5 })], tv: [c('tv:a', { kind: 'tv', chartRank: 1 }), c('tv:b', { kind: 'tv', chartRank: 2 }), c('tv:c', { kind: 'tv', chartRank: 3 }), c('tv:d', { kind: 'tv', chartRank: 4 })], nonEnglish: [] });
    const rows = await planService(b, { netflix: [8], hulu: [15] }, 'netflix', { now: NOW });
    expect(rows.slice(0, 2).map((r) => [r.id, r.title, r.note])).toEqual([
      ['netflix-top10-movie', 'Top 10 Films on Netflix', 'Official · US · week of 2026-10-04'],
      ['netflix-top10-tv', 'Top 10 Shows on Netflix', 'Official · US · week of 2026-10-04'],
    ]);
    expect(rows[0].items.map((m) => m.official.netflix)).toEqual([1, 3, 4, 5]); // No. 2 unmatched: No. 3 stays No. 3
    expect(rows.some((r) => r.id === 'netflix-top10')).toBe(false);
    const hulu = await planService(b, { netflix: [8], hulu: [15] }, 'hulu', { now: NOW });
    expect(hulu[0]).toMatchObject({ id: 'hulu-top10', title: 'Top 10 on Hulu', note: 'Ranked by popularity · TMDB watch providers' });
  });
  it('chart() keeps published ranks', () => {
    expect(chart('x', 'netflix', [c('a', { chartRank: 2 }), c('b', { chartRank: 5 })]).map((m) => m.official.netflix)).toEqual([2, 5]);
    expect(chart('x', 'netflix', [c('a'), c('b')]).map((m) => m.official.netflix)).toEqual([1, 2]);
  });
});

describe('Netflix title matching uses the season label, the chart week and the provider', () => {
  const m = (id: number, title: string, date: string, popularity: number, o: Partial<MatchCandidate> = {}): MatchCandidate => ({ id, kind: 'tv', title, date, popularity, ...o });
  it('"East of Eden: Limited Series" (week 2026-10-04) → the new series, not the more popular 1981 one', () => {
    const r = [m(1, 'East of Eden', '1981-02-08', 50), m(2, 'East of Eden', '2026-09-25', 20)];
    expect(matchTitle({ title: 'East of Eden', kind: 'tv', season: 'Limited Series', week: '2026-10-04' }, r)?.id).toBe(2);
  });
  it('films: a recent release wins over an old namesake; on-service beats both', () => {
    const r: MatchCandidate[] = [
      { id: 10, kind: 'movie', title: 'The Mummy', date: '1999-05-07', popularity: 90 },
      { id: 11, kind: 'movie', title: 'The Mummy', date: '2026-04-17', popularity: 40 },
      { id: 12, kind: 'movie', title: 'The Mummy', date: '2017-06-09', popularity: 30 },
    ];
    expect(matchTitle({ title: 'The Mummy', kind: 'movie', week: '2026-10-04' }, r)?.id).toBe(11);
    expect(matchTitle({ title: 'The Mummy', kind: 'movie', week: '2026-10-04' }, r.map((x) => (x.id === 12 ? { ...x, onService: true } : x)))?.id).toBe(12);
    expect(matchTitle({ title: 'The Mummy', kind: 'movie' }, r)?.id).toBe(10); // no hints → popularity, as before
  });
  it('"Season 4" prefers a show that premiered years ago; media type is never crossed', () => {
    const r = [m(20, 'Raw', '2016-03-10', 80, { kind: 'movie' }), m(21, 'The Bear', '2025-06-01', 99), m(22, 'The Bear', '2022-06-23', 60)];
    expect(matchTitle({ title: 'The Bear', kind: 'tv', season: 'Season 4', week: '2026-10-04' }, r)?.id).toBe(22);
    expect(matchTitle({ title: 'Raw', kind: 'tv', season: 'September 28, 2026', week: '2026-10-04' }, r)).toBeUndefined();
  });
});

describe('service names (verified Oct 2026)', () => {
  it('"HBO Max" (renamed from "Max" July 2025) and "Apple TV" (from "Apple TV+" Oct 2025); TMDB names of either era resolve', () => {
    expect(SERVICES.find((s) => s.id === 'max')!.label).toBe('HBO Max');
    expect(SERVICES.find((s) => s.id === 'appletv')!.label).toBe('Apple TV');
    expect(resolveProviders([[{ id: 1899, name: 'HBO Max' }]]).max).toEqual([1899]);
    expect(resolveProviders([[{ id: 1899, name: 'Max' }]]).max).toEqual([1899]);
    expect(resolveProviders([[{ id: 350, name: 'Apple TV Plus' }, { id: 2, name: 'Apple TV' }]]).appletv).toEqual([350]);
  });
});

describe('demo snapshot backend', () => {
  it('service-popularity queries are Netflix-only; Home categories see every real title; the Netflix page only Netflix titles', async () => {
    const all = new SnapshotBackend('all');
    const nf = new SnapshotBackend('netflix');
    const pop = await all.discover({ kind: 'movie', providers: [8], sortBy: 'popularity.desc', region: 'US' });
    expect(pop.every((x) => (x.data as { providers?: string[]; official?: unknown }).providers?.includes('netflix'))).toBe(true);
    const horrorAll = await all.discover({ kind: 'movie', providers: [8], genres: '27', sortBy: 'popularity.desc', region: 'US' });
    const horrorNf = await nf.discover({ kind: 'movie', providers: [8], genres: '27', sortBy: 'popularity.desc', region: 'US' });
    expect(horrorAll.map((x) => x.title)).toContain('Sinners');
    expect(horrorNf.map((x) => x.title)).not.toContain('Sinners');
  });
  it('kids ceiling: titles without a US certification never match; anime keyword = Japanese animation', async () => {
    const all = new SnapshotBackend('all');
    const kids = await all.discover({ kind: 'tv', genres: '16', certLte: 'TV-PG', sortBy: 'popularity.desc', region: 'US' });
    expect(kids.length).toBeGreaterThan(4);
    expect(kids.every((x) => !!x.cert)).toBe(true);
    expect(kids.map((x) => x.title)).not.toContain('Rick and Morty');
    expect(kids.map((x) => x.title)).not.toContain('LEGO ONE PIECE'); // no known rating
    const anime = await all.discover({ kind: 'tv', genres: '16', keywords: '210024', sortBy: 'popularity.desc', region: 'US' });
    expect(anime.every((x) => x.language === 'ja')).toBe(true);
    const p2 = await all.discover({ kind: 'movie', genres: '18', sortBy: 'popularity.desc', region: 'US', page: 2 });
    const p1 = await all.discover({ kind: 'movie', genres: '18', sortBy: 'popularity.desc', region: 'US', page: 1 });
    expect(p1.length).toBe(20);
    expect(p2.some((x) => p1.some((y) => y.key === x.key))).toBe(false);
  });
});
