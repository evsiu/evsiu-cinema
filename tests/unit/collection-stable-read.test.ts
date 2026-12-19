// 19 Dec 2026 live: TMDB's popularity pages shuffle while a long list is read (Toho: 457 results, 435 distinct over every page; A Whisker
// Away, Throne of Blood never came back). A popularity read that reaches the end of its list is read again newest-first and merged.
import { describe, expect, it } from 'vitest';
import { planCollection, type CollectionBackend } from '../../shared/catalog/collections-plan';
import type { Candidate } from '../../shared/catalog/merge';
import type { DiscoverQuery } from '../../shared/catalog/plan';

const now = new Date('2026-12-19T12:00:00Z');
const N = 130; // films the studio has; series none
const cand = (id: number): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, hasPoster: true, voteCount: 500 - id, popularity: 1000 - id, language: 'en', date: `20${String(10 + (id % 15)).padStart(2, '0')}-0${1 + (id % 9)}-1${id % 9}`, genreIds: [18] });

class Shuffling implements CollectionBackend {
  queries: DiscoverQuery[] = [];
  constructor(private lost: Set<number>) {}
  orCompanies() { return true; }
  async company() { return 41077; }
  async trending() { return []; }
  async netflix() { return null; }
  async discover(q: DiscoverQuery) {
    this.queries.push(q);
    if (q.kind !== 'movie' || q.voteCountGte === 0) return [];
    const all = Array.from({ length: N }, (_, i) => cand(i + 1));
    // popularity pages lose the titles that moved across a page edge while being read; the newest-first order is stable
    const list = q.sortBy === 'date.desc' ? all.slice().sort((a, b) => (b.date! > a.date! ? 1 : -1)) : all.filter((c) => !this.lost.has(c.tmdbId!));
    const p = q.page ?? 1;
    return list.slice((p - 1) * 40, p * 40);
  }
}

describe('a whole studio list is the whole list, whatever the popularity paging drops', () => {
  it('a read that reaches the end of the list is completed by a newest-first read', async () => {
    const b = new Shuffling(new Set([7, 55, 101]));
    const row = await planCollection(b, 'a24', { now, limit: 5000, pages: 8 });
    const ids = new Set(row!.items.map((c) => c.tmdbId));
    for (const id of [7, 55, 101]) expect(ids.has(id), `title ${id}`).toBe(true);
    expect(ids.size).toBe(N);
    expect(b.queries.some((q) => q.sortBy === 'date.desc')).toBe(true);
  });
  it('a row of the most popular titles (a read that stops short of the end) costs no second read', async () => {
    const b = new Shuffling(new Set());
    await planCollection(b, 'a24', { now, limit: 40, pages: 1 });
    expect(b.queries.some((q) => q.sortBy === 'date.desc')).toBe(false);
  });
  it('a page that fails is asked once more', async () => {
    const b = new Shuffling(new Set());
    let failed = false;
    const orig = b.discover.bind(b);
    b.discover = async (q) => { if (!failed && q.kind === 'movie' && q.page === 2 && q.sortBy === 'popularity.desc') { failed = true; throw new Error('timeout'); } return orig(q); };
    const row = await planCollection(b, 'a24', { now, limit: 5000, pages: 8 });
    expect(new Set(row!.items.map((c) => c.tmdbId)).size).toBe(N);
  });
});
