import { describe, expect, it } from 'vitest';
import { LEAGUES } from '../../shared/sports';
import { SPORTARR_LEAGUES, SportsReplay, normName, pickEvent, pickTeam, rankReleases, sameTeam, seasonsFor, type SpEvent } from '../../server/src/sports/replay';
import type { ReplayState } from '../../shared/replay';

describe('Watch replay: matching an ESPN game to a Sportarr event', () => {
  it('normalises team names (accents, club filler words)', () => {
    expect(normName('CF Montréal')).toBe('montreal');
    expect(normName('FC Dallas')).toBe('dallas');
    expect(sameTeam('Portland Timbers', 'Timbers')).toBe(true);
    expect(sameTeam('Los Angeles Lakers', 'LA Lakers')).toBe(true);
    expect(sameTeam('LA Galaxy', 'LAFC')).toBe(false);
    expect(sameTeam('New York Rangers', 'New York Islanders')).toBe(false);
  });

  it('finds a team by its full, short or alternate name', () => {
    const teams = [{ idTeam: 'tm-1', strTeam: 'Atlanta United', strTeamShort: 'ATL' }, { idTeam: 'tm-2', strTeam: 'CF Montréal', strTeamShort: 'MTL' }];
    expect(pickTeam(teams, 'CF Montreal')?.idTeam).toBe('tm-2');
    expect(pickTeam(teams, 'Atlanta United FC')?.idTeam).toBe('tm-1');
    expect(pickTeam(teams, 'Orlando City')).toBeUndefined();
  });

  it('a team game: both sides in either order, closest to the start, never another day', () => {
    const evs: SpEvent[] = [
      { id: 1, title: 'Portland Timbers vs FC Dallas', eventDate: '2026-11-29T03:30:00Z', homeTeamName: 'Portland Timbers', awayTeamName: 'FC Dallas' },
      { id: 2, title: 'FC Dallas vs Portland Timbers', eventDate: '2026-08-01T01:00:00Z', homeTeamName: 'FC Dallas', awayTeamName: 'Portland Timbers' },
      { id: 3, title: 'Seattle Sounders vs FC Dallas', eventDate: '2026-11-29T03:00:00Z', homeTeamName: 'Seattle Sounders FC', awayTeamName: 'FC Dallas' },
    ];
    expect(pickEvent(evs, { league: 'usa.1', id: '1', start: '2026-11-29T03:30Z', name: 'FC Dallas at Portland Timbers', sides: ['FC Dallas', 'Portland Timbers'] })?.id).toBe(1);
    expect(pickEvent(evs, { league: 'usa.1', id: '2', start: '2026-10-01T03:30Z', name: 'x', sides: ['FC Dallas', 'Portland Timbers'] })).toBeUndefined();
  });

  it('a race weekend: the session starting with the ESPN event (the race, not practice or qualifying)', () => {
    const evs: SpEvent[] = [
      { id: 165, title: 'Abu Dhabi Grand Prix - Practice 1', eventDate: '2026-12-04T09:30:00Z' },
      { id: 168, title: 'Abu Dhabi Grand Prix - Qualifying', eventDate: '2026-12-05T14:00:00Z' },
      { id: 169, title: 'Abu Dhabi Grand Prix - Race', eventDate: '2026-12-06T13:00:00Z' },
      { id: 160, title: 'Qatar Grand Prix - Race', eventDate: '2026-11-29T16:00:00Z' },
    ];
    expect(pickEvent(evs, { league: 'f1', id: '9', start: '2026-12-06T13:00Z', name: 'Abu Dhabi Grand Prix' })?.id).toBe(169);
    // what ESPN really sends (live 12 Dec): the weekend's first session and a sponsor in the name
    expect(pickEvent(evs, { league: 'f1', id: '401839143', start: '2026-12-04T09:30Z', name: 'Etihad Airways Abu Dhabi Grand Prix' })?.id).toBe(169);
    const sprint: SpEvent[] = [
      { id: 1, title: 'Qatar Grand Prix - Sprint Qualifying', eventDate: '2026-11-27T17:30:00Z' },
      { id: 2, title: 'Qatar Grand Prix - Sprint', eventDate: '2026-11-28T14:00:00Z' },
      { id: 3, title: 'Qatar Grand Prix - Race', eventDate: '2026-11-29T16:00:00Z' },
    ];
    expect(pickEvent(sprint, { league: 'f1', id: '401839138', start: '2026-11-27T13:30Z', name: 'Qatar Airways Qatar Grand Prix' })?.id).toBe(3);
    const card: SpEvent[] = [
      { id: 7, title: 'UFC 335 Early Prelims', eventDate: '2026-12-12T22:00:00Z' },
      { id: 8, title: 'UFC 335 Prelims', eventDate: '2026-12-13T00:00:00Z' },
      { id: 9, title: 'UFC 335 Main Card', eventDate: '2026-12-13T02:00:00Z' },
    ];
    expect(pickEvent(card, { league: 'ufc', id: '600061401', start: '2026-12-12T22:00Z', name: 'UFC 335: Oliveira vs. Lopes' })?.id).toBe(9);
  });

  it('only approved releases, best score first', () => {
    const r = rankReleases([{ title: 'a', approved: true, score: 61 }, { title: 'b', approved: false, score: 3000 }, { title: 'c', approved: true, score: 2721 }]);
    expect(r.map((x) => x.title)).toEqual(['c', 'a']);
  });

  it('season names for a game date', () => {
    expect(seasonsFor(['2025', '2026'], '2026-12-06T13:00Z')).toEqual(['2026']);
    expect(seasonsFor(['2024-2025', '2025-2026'], '2026-01-10T00:00Z')).toEqual(['2025-2026']);
    expect(seasonsFor([], '2026-01-10T00:00Z')).toEqual(['2026']);
  });

  it('every mapped league is one of the app\'s leagues', () => {
    const ids = new Set(LEAGUES.map((l) => l.id));
    for (const k of Object.keys(SPORTARR_LEAGUES)) expect(ids.has(k), k).toBe(true);
  });
});

describe('Watch replay: the fetch through Sportarr', () => {
  const race: SpEvent = { id: 169, title: 'Abu Dhabi Grand Prix - Race', eventDate: '2026-12-06T13:00:00Z', hasFile: false };
  const fakeSportarr = (o: { leagues?: { id: number; externalId: string }[]; results?: unknown[]; importAfter?: number }) => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    let polls = 0;
    const f = (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path: u.pathname + u.search, body });
      const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
      if (u.pathname === '/api/leagues' && method === 'GET') return json(o.leagues ?? []);
      if (u.pathname === '/api/leagues' && method === 'POST') return json({ id: 7 });
      if (/\/seasons$/.test(u.pathname)) return json({ totalEvents: 2, seasons: [{ season: '2026', eventCount: 1 }, { season: '2025', eventCount: 1 }] });
      if (/\/events$/.test(u.pathname)) return json({ records: [race] });
      if (u.pathname === '/api/event/169/search') return json({ results: o.results ?? [] });
      if (u.pathname === '/api/release/grab') return json({ success: true });
      if (u.pathname === '/api/events/169') {
        polls++;
        return json(polls >= (o.importAfter ?? 2) ? { ...race, hasFile: true, filePath: '/media/sports/Formula 1/Season 2026/race.mkv' } : race);
      }
      return new Response('nope', { status: 404 });
    }) as typeof fetch;
    return { f, calls };
  };
  const settle = async (r: SportsReplay, league: string, id: string): Promise<ReplayState> => {
    for (let i = 0; i < 200; i++) {
      const s = r.status(league, id);
      if (s.state === 'ready' || s.state === 'none') return s;
      await new Promise((res) => setTimeout(res, 0));
    }
    return r.status(league, id);
  };
  const game = { league: 'f1', id: '401', start: '2026-12-06T13:00:00Z', name: 'Abu Dhabi Grand Prix' };

  it('adds the league unmonitored, grabs the best approved copy and hands back the Jellyfin item', async () => {
    const { f, calls } = fakeSportarr({ results: [{ title: 'low', approved: true, score: 61 }, { title: 'best', approved: true, score: 2721 }, { title: 'no', approved: false, score: 9999 }] });
    const scans: boolean[] = [];
    const r = new SportsReplay({ url: 'http://sportarr:1867', apiKey: 'k', fetchImpl: f, sleep: async () => undefined, scan: async (deep) => void scans.push(deep) });
    expect(r.status('f1', '401')).toEqual({ state: 'idle' });
    expect(r.request(game, async (p) => (p.endsWith('race.mkv') ? 'abc' : null)).state).toBe('finding');
    expect(await settle(r, 'f1', '401')).toEqual({ state: 'ready', titleId: 'jf-abc' });
    const add = calls.find((c) => c.method === 'POST' && c.path === '/api/leagues')!;
    expect(add.body).toMatchObject({ externalId: 'lg-000278', monitorType: 'None', searchForMissingEvents: false });
    const grab = calls.find((c) => c.path === '/api/release/grab')!;
    expect(grab.body).toMatchObject({ title: 'best', eventId: 169 });
    expect(scans[0]).toBe(false);
  });

  it('an early search (page open) makes the press skip the search: one search, then grab; the league folder is scanned first', async () => {
    const { f, calls } = fakeSportarr({ leagues: [{ id: 3, externalId: 'lg-000278' }], results: [{ title: 'best', approved: true, score: 2721 }] });
    const scans: { deep: boolean; path?: string }[] = [];
    const spent: number[] = [];
    const r = new SportsReplay({ url: 'http://sportarr:1867', apiKey: 'k', fetchImpl: f, sleep: async () => undefined, scan: async (deep, path) => void scans.push({ deep, path }), spendAhead: (n) => (spent.push(n), true) });
    r.prepareAhead(game);
    r.prepareAhead(game); // a second page open within 30 min reuses it
    for (let i = 0; i < 50; i++) await new Promise((res) => setTimeout(res, 0));
    expect(calls.filter((c) => c.path === '/api/event/169/search')).toHaveLength(1);
    expect(calls.some((c) => c.path === '/api/release/grab')).toBe(false);
    expect(r.status('f1', '401')).toEqual({ state: 'idle' });
    expect(spent).toEqual([6]);
    r.request(game, async (p) => (p.endsWith('race.mkv') ? 'abc' : null));
    expect(await settle(r, 'f1', '401')).toEqual({ state: 'ready', titleId: 'jf-abc' });
    expect(calls.filter((c) => c.path === '/api/event/169/search')).toHaveLength(1);
    expect(calls.find((c) => c.path === '/api/release/grab')!.body).toMatchObject({ title: 'best', eventId: 169 });
    expect(scans[0]).toEqual({ deep: false, path: '/media/sports/Formula 1/Season 2026/race.mkv' });
  });

  it('early searches stop when the indexer budget says no or the hour\'s allowance is spent', async () => {
    const { f, calls } = fakeSportarr({ leagues: [{ id: 3, externalId: 'lg-000278' }], results: [] });
    const denied = new SportsReplay({ url: 'http://s', apiKey: 'k', fetchImpl: f, sleep: async () => undefined, scan: async () => undefined, spendAhead: () => false });
    denied.prepareAhead(game);
    const capped = new SportsReplay({ url: 'http://s', apiKey: 'k', fetchImpl: f, sleep: async () => undefined, scan: async () => undefined, aheadPerHour: 1 });
    capped.prepareAhead(game);
    capped.prepareAhead({ ...game, id: '402' });
    for (let i = 0; i < 50; i++) await new Promise((res) => setTimeout(res, 0));
    expect(calls.filter((c) => c.path === '/api/event/169/search')).toHaveLength(1);
  });

  it('no approved copy: "none", nothing grabbed; asking again tries again', async () => {
    const { f, calls } = fakeSportarr({ leagues: [{ id: 3, externalId: 'lg-000278' }], results: [{ title: 'analysis', approved: false, score: 71 }] });
    const r = new SportsReplay({ url: 'http://sportarr:1867', apiKey: 'k', fetchImpl: f, sleep: async () => undefined, scan: async () => undefined });
    r.request(game, async () => null);
    expect(await settle(r, 'f1', '401')).toEqual({ state: 'none' });
    expect(calls.some((c) => c.path === '/api/release/grab')).toBe(false);
    expect(calls.some((c) => c.method === 'POST' && c.path === '/api/leagues')).toBe(false);
    expect(r.request(game, async () => null).state).toBe('finding');
  });

  it('a league Sportarr does not cover is unavailable', () => {
    const r = new SportsReplay({ url: 'http://x', apiKey: 'k', scan: async () => undefined });
    expect(r.status('mens-college-basketball', '1')).toEqual({ state: 'unavailable' });
    expect(SportsReplay.fromEnv({}, { scan: async () => undefined })).toBeNull();
  });
});
