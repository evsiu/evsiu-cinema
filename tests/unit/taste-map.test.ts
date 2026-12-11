import { describe, expect, it } from 'vitest';
import { rankRelatedScored, type RelatedHit, type RelatedInput } from '../../shared/catalog/related';
import { buildTasteMap, MAX_PICKS_PER_SEED, pickSeeds, seedWeight, whyLabel, type TasteSeed } from '../../shared/catalog/taste-map';
import { isMoodTag } from '../../shared/catalog/mood';
import type { Candidate } from '../../shared/catalog/merge';

const NOW = Date.UTC(2026, 11, 11);
const DAY = 86_400_000;
const C = (id: number, o: Partial<Candidate> = {}): Candidate => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `T${id}`, date: '2010-01-01', voteCount: 2000, voteAverage: 7, language: 'en', hasPoster: true, genreIds: [28, 53], ...o });
const S = (id: number, o: Partial<TasteSeed> = {}): TasteSeed => ({ key: `movie:${id}`, kind: 'movie', tmdbId: id, title: `S${id}`, signal: 'finished', at: NOW, ...o });
const hits = (...xs: [number, number][]): RelatedHit[] => xs.map(([id, s]) => ({ c: C(id), s, why: { kind: 'fans' } }));

describe('rankRelatedScored reasons', () => {
  const base = (o: Partial<RelatedInput> = {}): RelatedInput => ({
    src: { tmdbId: 1, kind: 'movie', genreIds: [28, 53, 80], language: 'en', year: 2008 },
    recs: [], similar: [], franchise: [], keywords: [], catalogSize: 20000, people: [], sameLanguage: [], ...o,
  });
  it('names the rarest shared keyword, the franchise and the people, and only real ones', () => {
    const heist = C(10);
    const out = rankRelatedScored(base({
      franchise: [C(11, { date: '2012-01-01' })],
      keywords: [{ total: 12, items: [heist], name: 'heist' }, { total: 5000, items: [heist], name: 'based on novel or book' }],
      people: [C(12)],
      recs: [C(13)],
    }));
    const by = new Map(out.map((h) => [h.c.tmdbId, h.why]));
    expect(by.get(11)).toEqual({ kind: 'franchise' });
    expect(by.get(10)).toEqual({ kind: 'keyword', keyword: 'heist' });
    expect(by.get(12)).toEqual({ kind: 'people' });
    expect(by.get(13)).toEqual({ kind: 'fans' });
    expect(out[0]!.c.tmdbId).toBe(11);
    expect(whyLabel({ kind: 'keyword', keyword: 'heist' }, 'movie')).toBe('Heist');
  });
});

describe('seed weights', () => {
  it('favourite = finished > watching > My List > started, and a year halves a play', () => {
    const w = (signal: TasteSeed['signal']) => seedWeight(S(1, { signal }), NOW);
    expect(w('favourite')).toBe(w('finished'));
    expect(w('finished')).toBeGreaterThan(w('watching'));
    expect(w('watching')).toBeGreaterThan(w('list'));
    expect(w('list')).toBeGreaterThan(w('started'));
    expect(seedWeight(S(1, { at: NOW - 365 * DAY }), NOW)).toBeCloseTo(0.5, 5);
    expect(seedWeight(S(1, { at: NOW - 3650 * DAY }), NOW)).toBe(0.25);
  });
  it('one title seen several ways keeps its strongest signal', () => {
    const out = pickSeeds([S(1, { signal: 'list' }), S(1, { signal: 'favourite' }), S(2, { signal: 'started' })], NOW);
    expect(out.map((s) => [s.key, s.signal])).toEqual([['movie:1', 'favourite'], ['movie:2', 'started']]);
  });
});

describe('buildTasteMap', () => {
  it('a title several of yours point at beats one that only one points at more strongly', () => {
    const related = new Map([
      ['movie:1', hits([100, 0.9], [200, 1])],
      ['movie:2', hits([100, 0.9], [300, 1])],
      ['movie:3', hits([100, 0.9], [400, 1])],
    ]);
    const m = buildTasteMap({ seeds: [S(1), S(2), S(3)], related, exclude: new Set(), now: NOW });
    const picks = m.nodes.filter((n) => n.role === 'pick');
    expect(picks[0]!.tmdbId).toBe(100);
    expect(picks[0]!.via).toHaveLength(3);
    expect(picks[0]!.score).toBe(1);
  });

  it('never picks what you watched, kept or rated down, nor one of your own titles; your related titles get a line instead', () => {
    const related = new Map([['movie:1', hits([2, 1], [50, 0.9], [60, 0.8])]]);
    const m = buildTasteMap({ seeds: [S(1), S(2)], related, exclude: new Set(['movie:50']), now: NOW });
    expect(m.nodes.filter((n) => n.role === 'pick').map((n) => n.tmdbId)).toEqual([60]);
    expect(m.edges.some((e) => e.a === 0 && e.b === 1)).toBe(true);
  });

  it(`one binge can't fill the map: at most ${MAX_PICKS_PER_SEED} picks led by one seed`, () => {
    const related = new Map([
      ['movie:1', hits(...Array.from({ length: 20 }, (_, i) => [100 + i, 1 - i / 40] as [number, number]))],
      ['movie:2', hits([900, 0.2])],
    ]);
    const m = buildTasteMap({ seeds: [S(1), S(2, { signal: 'started' })], related, exclude: new Set(), now: NOW });
    const picks = m.nodes.filter((n) => n.role === 'pick');
    expect(picks.filter((p) => p.via![0] === 0)).toHaveLength(MAX_PICKS_PER_SEED);
    expect(picks.map((p) => p.tmdbId)).toContain(900);
  });

  it('every one of your titles with a match gets at least one pick, even when strong seeds fill the top (live data, 11 Dec)', () => {
    // seeds 1-8 share 40 strong picks; seeds 9-12 are films you only started, each with its own weaker matches
    const strong = Array.from({ length: 40 }, (_, i) => [100 + i, 1 - i / 80] as [number, number]);
    const related = new Map<string, RelatedHit[]>();
    for (let k = 1; k <= 8; k++) related.set(`movie:${k}`, hits(...strong));
    for (let k = 9; k <= 12; k++) related.set(`movie:${k}`, hits([k * 1000, 0.9], [k * 1000 + 1, 0.5]));
    const seeds = Array.from({ length: 12 }, (_, i) => S(i + 1, { signal: i < 8 ? 'finished' : 'started' }));
    const m = buildTasteMap({ seeds, related, exclude: new Set(), now: NOW });
    const linked = new Set(m.edges.map((e) => e.a));
    for (let si = 0; si < 12; si++) expect(linked.has(si)).toBe(true);
    for (let k = 9; k <= 12; k++) expect(m.nodes.some((n) => n.tmdbId === k * 1000 && n.role === 'pick')).toBe(true);
    const picks = m.nodes.filter((n) => n.role === 'pick');
    expect(picks.map((p) => p.score)).toEqual([...picks.map((p) => p.score)].sort((a, b) => b - a));
  });

  it('a reason names a subject, not a mood tag', () => {
    for (const w of ['awestruck', 'suspenseful', 'lighthearted', 'admiring', 'playful']) expect(isMoodTag(w)).toBe(true);
    for (const w of ['hero', 'space', 'superhero team', 'time travel', 'heist', 'social satire', 'detective']) expect(isMoodTag(w)).toBe(false);
    expect(whyLabel({ kind: 'keyword', keyword: 'awestruck' }, 'tv')).toBe('Same feel');
    expect(whyLabel({ kind: 'keyword', keyword: 'space' }, 'movie')).toBe('Space');
    const c = C(10);
    const out = rankRelatedScored({
      src: { tmdbId: 1, kind: 'movie', genreIds: [28], language: 'en', year: 2008 },
      recs: [], similar: [], franchise: [], people: [], sameLanguage: [], catalogSize: 20000,
      keywords: [{ total: 3, items: [c], name: 'awestruck' }, { total: 40, items: [c], name: 'greek mythology' }],
    });
    expect(out.find((h) => h.c.tmdbId === 10)!.why).toEqual({ kind: 'keyword', keyword: 'greek mythology' });
  });

  it('every line joins two nodes that exist and carries a reason; picks hang on the seeds that vote for them', () => {
    const related = new Map([['movie:1', hits([100, 1])], ['movie:2', hits([100, 0.5])]]);
    const m = buildTasteMap({ seeds: [S(1), S(2)], related, exclude: new Set(), now: NOW });
    for (const e of m.edges) {
      expect(m.nodes[e.a]).toBeDefined();
      expect(m.nodes[e.b]).toBeDefined();
      expect(e.why.kind).toBeTruthy();
      expect(e.w).toBeGreaterThan(0);
      expect(e.w).toBeLessThanOrEqual(1);
    }
  });

  // property test: random libraries and graphs, the rules hold every time
  it('holds its rules on 200 random maps (no seed or excluded title picked, stable, inside the sphere, linked titles nearer)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    let nearer = 0, total = 0;
    for (let t = 0; t < 200; t++) {
      const nSeeds = 1 + Math.floor(rnd() * 30);
      const seeds = Array.from({ length: nSeeds }, (_, i) => S(1 + Math.floor(rnd() * 60), { signal: (['favourite', 'finished', 'watching', 'list', 'started'] as const)[i % 5], at: NOW - Math.floor(rnd() * 900) * DAY }));
      const related = new Map<string, RelatedHit[]>();
      for (const s of seeds) related.set(s.key, hits(...Array.from({ length: Math.floor(rnd() * 24) }, () => [1 + Math.floor(rnd() * 200), rnd()] as [number, number])));
      const exclude = new Set(Array.from({ length: 10 }, () => `movie:${1 + Math.floor(rnd() * 200)}`));
      const inp = { seeds, related, exclude, now: NOW };
      const m = buildTasteMap(inp);
      const seedKeys = new Set(seeds.map((s) => s.key));
      const picks = m.nodes.filter((n) => n.role === 'pick');
      expect(picks.some((p) => seedKeys.has(p.key) || exclude.has(p.key))).toBe(false);
      expect(new Set(m.nodes.map((n) => n.key)).size).toBe(m.nodes.length);
      for (const n of m.nodes) expect(Math.hypot(...n.pos)).toBeLessThanOrEqual(1.002);
      for (let i = 1; i < picks.length; i++) expect(picks[i]!.score).toBeLessThanOrEqual(picks[i - 1]!.score);
      expect(JSON.stringify(buildTasteMap(inp))).toBe(JSON.stringify(m));
      if (m.edges.length && m.nodes.length > 4) {
        const d = (a: number, b: number) => Math.hypot(...[0, 1, 2].map((k) => m.nodes[a]!.pos[k]! - m.nodes[b]!.pos[k]!));
        const linked = m.edges.reduce((s, e) => s + d(e.a, e.b), 0) / m.edges.length;
        let all = 0, c = 0;
        for (let i = 0; i < m.nodes.length; i++) for (let j = i + 1; j < m.nodes.length; j++) { all += d(i, j); c++; }
        total++;
        if (linked < all / c) nearer++;
      }
    }
    // the layout's job: titles with a link sit closer than titles without one, on (nearly) every map
    expect(nearer / total).toBeGreaterThan(0.95);
  });
});
