// The demo / mock Map galaxy: the mock catalogue's titles plus a few thousand look-alikes around them, built with the same
// engine as the server (shared/galaxy). Its own chunk: only the Map's mock path loads it (and d3-force-3d with it).
import { buildGalaxy } from '../../../../shared/galaxy/build';
import { GENRE_NAMES } from '../../../../shared/galaxy/regions';
import { galaxyKey, keyKind, keyTmdbId, type GLink, type GTitle, type Galaxy, type GalaxyNode } from '../../../../shared/galaxy/types';
import { mulberry32 } from '../../../../shared/galaxy/layout';
import { similarTitles } from '../../../../shared/rows';
import type { TitleSummary } from '../../../../shared/types';

const GENRE_ID = new Map(Object.entries(GENRE_NAMES).map(([id, name]) => [name.toLowerCase(), Number(id)]));
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export interface MockGalaxy {
  galaxy: Galaxy;
  links: GLink[][];
  titles: GTitle[];
  byKey: Map<number, number>;
  idOf: Map<number, string>;
}

export function buildMockGalaxy(all: TitleSummary[], filler = 1200): MockGalaxy {
  const mk = (t: TitleSummary) => (t.kind === 'show' ? 'tv' : 'movie') as 'movie' | 'tv';
  const real = all.filter((t) => t.tmdbId);
  const keyOf = (t: TitleSummary) => galaxyKey(mk(t), t.tmdbId!);
  const titles: GTitle[] = real.map((t) => ({
    key: keyOf(t),
    t: t.title,
    y: t.year ?? 0,
    v: 200 + (hash(t.id) % 20000),
    r: 7,
    g: (t.genres ?? []).map((g) => GENRE_ID.get(String(g).toLowerCase()) ?? 30000 + (hash(String(g)) % 1000)),
    kw: (t.genres ?? []).map((g) => 50000 + (hash(String(g)) % 4000)),
    pp: [],
    rec: similarTitles(t, real.filter((c) => mk(c) === mk(t)), 12).map(keyOf),
    ...(t.collection ? { c: hash(t.collection) % 100000 } : {}),
  }));
  // look-alikes: every one copies a real title's facts, so they gather around it like the long tail of a real galaxy
  const rnd = mulberry32(5);
  for (let i = 0; i < filler && titles.length; i++) {
    const src = titles[Math.floor(rnd() * real.length)]!;
    titles.push({ ...src, key: galaxyKey(rnd() < 0.2 ? 'tv' : 'movie', 2_000_000 + i), t: `${src.t} (look-alike ${i + 1})`, v: 10 + Math.floor(rnd() * 400), rec: [src.key], c: undefined });
  }
  const names: Record<number, string> = {};
  for (const t of real) for (const g of t.genres ?? []) names[50000 + (hash(String(g)) % 4000)] = String(g);
  const { galaxy, links } = buildGalaxy(titles, (id) => names[id], { now: Date.UTC(2026, 11, 7), ticks: 60 });
  const byKey = new Map<number, number>();
  galaxy.keys.forEach((k, i) => byKey.set(k, i));
  const idOf = new Map(real.map((t) => [keyOf(t), t.id]));
  const sorted = [...titles].sort((a, b) => a.key - b.key);
  return { galaxy, links, titles: sorted, byKey, idOf };
}

export function mockGalaxyNode(m: MockGalaxy, key: number): GalaxyNode | null {
  const i = m.byKey.get(key);
  if (i === undefined) return null;
  const t = m.titles[i]!;
  const kind = keyKind(key);
  return {
    key,
    kind,
    tmdbId: keyTmdbId(key),
    titleId: m.idOf.get(key) ?? m.idOf.get(t.rec[0] ?? -1) ?? '',
    title: t.t,
    year: t.y,
    votes: t.v,
    rating: t.r,
    region: m.galaxy.region[i]!,
    links: m.links[i]!.map((l) => ({ key: m.titles[l.to]!.key, title: m.titles[l.to]!.t, year: m.titles[l.to]!.y, why: l.why, w: l.w })),
  };
}
