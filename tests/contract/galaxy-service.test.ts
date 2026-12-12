// GalaxyService against a fake TMDB: lists every title through date-split discover slices, fetches each once, builds the
// galaxy, serves the file / names / one title's links, refreshes only what changed, and drops titles TMDB stops listing.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GalaxyService, toTitle } from '../../server/src/catalog/galaxy';
import { unpackGalaxy } from '../../shared/galaxy/pack';
import { galaxyKey } from '../../shared/galaxy/types';

type Raw = Record<string, unknown>;

interface Fake {
  id: number;
  kind: 'movie' | 'tv';
  date: string;
  votes: number;
  group: number;
}

function fakeTmdb(items: Fake[]) {
  const calls = { discover: 0, details: 0 };
  return {
    calls,
    tmdb: {
      discover: async (kind: 'movie' | 'tv', p: Record<string, string | number>, page: number) => {
        calls.discover++;
        const dk = kind === 'movie' ? 'primary_release_date' : 'first_air_date';
        const gte = String(p[`${dk}.gte`]), lte = String(p[`${dk}.lte`]);
        const all = items.filter((x) => x.kind === kind && x.votes >= Number(p['vote_count.gte']) && x.date >= gte && x.date <= lte).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
        return { total_results: all.length, total_pages: Math.ceil(all.length / 20), results: all.slice((page - 1) * 20, page * 20).map((x) => ({ id: x.id, vote_count: x.votes })) };
      },
      details: async (kind: 'movie' | 'tv', id: number): Promise<Raw | null> => {
        calls.details++;
        const x = items.find((i) => i.kind === kind && i.id === id);
        if (!x) return null;
        const mates = items.filter((o) => o.kind === kind && o.group === x.group && o.id !== id).slice(0, 8);
        return {
          id,
          [kind === 'movie' ? 'title' : 'name']: `${kind} ${id}`,
          [kind === 'movie' ? 'release_date' : 'first_air_date']: x.date,
          vote_count: x.votes,
          vote_average: 7.1,
          poster_path: `/p${id}.jpg`,
          genres: [{ id: x.group === 1 ? 16 : 28 }],
          original_language: 'en',
          keywords: { [kind === 'movie' ? 'keywords' : 'results']: [{ id: 100 + x.group, name: x.group === 1 ? 'talking animals' : 'heist' }, { id: 200 + (id % 5), name: `kw${id % 5}` }] },
          credits: { cast: [{ id: 9000 + x.group, name: `Actor ${x.group}` }], crew: [{ id: 8000 + (id % 3), job: 'Director', name: `Dir ${id % 3}` }] },
          ...(kind === 'tv' ? { created_by: [{ id: 7000, name: 'Maker' }] } : {}),
          recommendations: { results: mates.map((m) => ({ id: m.id, media_type: kind })) },
        };
      },
    },
  };
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function catalogue(): Fake[] {
  const out: Fake[] = [];
  for (let i = 0; i < 70; i++) out.push({ id: 1000 + i, kind: 'movie', date: `${1990 + (i % 30)}-0${1 + (i % 9)}-15`, votes: 10 + i * 13, group: i % 2 });
  for (let i = 0; i < 20; i++) out.push({ id: 5000 + i, kind: 'tv', date: `${2000 + i}-03-01`, votes: 15 + i, group: 2 });
  out.push({ id: 9999, kind: 'movie', date: '2001-01-01', votes: 3, group: 0 }); // under the vote floor
  return out;
}

describe('GalaxyService', () => {
  it('lists through small date slices, fetches every title once, and builds the galaxy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'galaxy-'));
    dirs.push(dir);
    const items = catalogue();
    const f = fakeTmdb(items);
    let now = Date.UTC(2026, 11, 11);
    const g = new GalaxyService({ dir, tmdb: f.tmdb, rps: 10_000, inline: true, maxPerSlice: 25, now: () => now, today: () => '2026-12-11' });
    await g.ensure();
    expect(g.status()).toMatchObject({ state: 'idle', titles: 90 });
    expect(f.calls.details).toBe(90);
    const file = g.file()!;
    const gal = unpackGalaxy(new Uint8Array(file.body));
    expect(gal.keys.length).toBe(90);
    expect(gal.keys).toContain(galaxyKey('tv', 5003));
    expect(gal.keys).not.toContain(galaxyKey('movie', 9999));
    expect(file.br.length).toBeGreaterThan(0);
    // names line up with the galaxy order
    const names = g.names()!.body.split('\n');
    expect(names[gal.keys.indexOf(galaxyKey('movie', 1004))]).toBe('movie 1004 (1994)');
    // one title: its links, with reasons and labels
    const node = g.node(galaxyKey('movie', 1004))!;
    expect(node).toMatchObject({ kind: 'movie', tmdbId: 1004, titleId: 'tmdb-movie-1004', title: 'movie 1004' });
    expect(node.poster).toContain(encodeURIComponent('/p1004.jpg'));
    expect(node.links.length).toBeGreaterThan(3);
    for (const l of node.links) expect(['fans', 'keyword', 'people', 'franchise', 'genre']).toContain(l.why);
    // the same group only (animation never links to live action)
    for (const l of node.links) expect(items.find((x) => galaxyKey(x.kind, x.id) === l.key)!.group).toBe(0);
    expect(g.node(123)).toBeUndefined();

    // a week later: one new title, one gone; only the new one is fetched (the rest are fresh)
    items.push({ id: 1500, kind: 'movie', date: '2026-12-01', votes: 40, group: 0 });
    items.splice(items.findIndex((x) => x.id === 1069), 1);
    now += 8 * 86_400_000;
    const before = f.calls.details;
    await g.ensure();
    expect(f.calls.details - before).toBe(1);
    const gal2 = unpackGalaxy(new Uint8Array(g.file()!.body));
    expect(gal2.keys).toContain(galaxyKey('movie', 1500));
    // unlisted for less than two weeks: still shown
    expect(gal2.keys).toContain(galaxyKey('movie', 1069));
    now += 15 * 86_400_000;
    await g.ensure();
    expect(unpackGalaxy(new Uint8Array(g.file()!.body)).keys).not.toContain(galaxyKey('movie', 1069));
    g.close();

    // a restart reads the built galaxy from disk, no crawl needed
    const g2 = new GalaxyService({ dir, tmdb: f.tmdb, inline: true, now: () => now });
    expect(g2.status().titles).toBe(90);
    expect(g2.node(galaxyKey('movie', 1500))?.title).toBe('movie 1500');
    g2.close();
  });

  it('ensure() does nothing while the galaxy is younger than a week', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'galaxy-'));
    dirs.push(dir);
    const f = fakeTmdb(catalogue());
    const now = Date.UTC(2026, 11, 11);
    const g = new GalaxyService({ dir, tmdb: f.tmdb, rps: 10_000, inline: true, now: () => now, today: () => '2026-12-11' });
    await g.ensure();
    const calls = f.calls.discover + f.calls.details;
    await g.ensure();
    expect(f.calls.discover + f.calls.details).toBe(calls);
    g.close();
  });

  it('turns TMDB details into the compact title (keywords, makers first, recommendations as keys)', () => {
    const { t, names } = toTitle('tv', {
      id: 1399,
      name: 'Game of Thrones',
      first_air_date: '2011-04-17',
      vote_count: 25000,
      vote_average: 8.456,
      genres: [{ id: 10765 }, { id: 18 }],
      original_language: 'en',
      created_by: [{ id: 9813, name: 'David Benioff' }],
      keywords: { results: [{ id: 6091, name: 'war' }] },
      credits: { cast: [{ id: 22970, name: 'Peter Dinklage' }] },
      recommendations: { results: [{ id: 1402, media_type: 'tv' }, { id: 5, media_type: 'tv', adult: true }] },
    });
    expect(t).toMatchObject({ key: 2799, t: 'Game of Thrones', y: 2011, v: 25000, r: 8.5, g: [10765, 18], kw: [6091], pp: [9813, 22970], rec: [2805] });
    expect(names).toContainEqual([6091, 'war']);
    expect(names).toContainEqual([-9813, 'David Benioff']);
    expect(toTitle('movie', { id: 1, adult: true, title: 'x' }).t).toBeNull();
  });
});
