import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPlayoff, newsImage, normalizeNews, normalizeScoreboard, normalizeStandings } from '../../server/src/sports/espn';
import { leagueById, LEAGUES } from '../../shared/sports';

const fx = (n: string) => JSON.parse(readFileSync(`tests/fixtures/espn/${n}.json`, 'utf8'));
const L = (id: string) => leagueById(id)!;

describe('sports hub: ESPN → shared shapes', () => {
  it('league registry: unique ids, every kind has a sport', () => {
    expect(new Set(LEAGUES.map((l) => l.id)).size).toBe(LEAGUES.length);
    expect(LEAGUES.every((l) => l.sport && l.slug && l.short)).toBe(true);
  });
  it('team sports: away first, home second, logo + colour, record, state', () => {
    const sb = normalizeScoreboard(fx('nba'), L('nba'), '2026-10-26');
    expect(sb.games.length).toBeGreaterThan(0);
    const g = sb.games[0]!;
    expect(g.sides).toHaveLength(2);
    expect(g.sides![1].name).toBeTruthy();
    expect(g.sides![0].logo).toMatch(/^https:\/\/a\.espncdn\.com\//);
    expect(g.sides![0].color).toMatch(/^[0-9a-f]{6}$/);
    expect(['pre', 'in', 'post']).toContain(g.state);
    expect(g.name).toMatch(/ at /);
  });
  it('a playoff game is flagged from ESPN season type 3 ("post-season"), a regular-season one is not (NFL playoff notes read "Week 1")', () => {
    const j = fx('nba');
    expect(normalizeScoreboard(j, L('nba'), '2026-10-26').games.some((g) => g.postseason)).toBe(false);
    for (const e of j.events) e.season = { year: 2027, type: 3, slug: 'post-season' };
    expect(normalizeScoreboard(j, L('nba'), '2026-10-26').games.every((g) => g.postseason)).toBe(true);
  });
  it('a team has the same id in the standings and on the scoreboard (a Recording rule picked from one matches games on the other)', () => {
    for (const [sb, st, l] of [['nba', 'st_nba', 'nba'], ['epl', 'st_epl', 'eng.1']] as const) {
      const byName = new Map(normalizeStandings(fx(st), L(l)).groups.flatMap((g) => g.rows.map((r) => [r.team.name, r.teamId] as const)));
      const sides = normalizeScoreboard(fx(sb), L(l), '2026-10-26').games.flatMap((g) => g.sides ?? []);
      expect(sides.every((x) => /^\d+$/.test(x.teamId ?? ''))).toBe(true);
      expect([...byName.values()].every((id) => /^\d+$/.test(id ?? ''))).toBe(true);
      for (const x of sides) if (byName.has(x.name)) expect(byName.get(x.name), x.name).toBe(x.teamId);
    }
  });
  it('playoffs as the feeds send them (past boards): the play-in, MLS rounds; in college only the Playoff and the NCAA tournaments', () => {
    const ev = (type: number, slug: string) => ({ season: { type, slug } });
    const note = (headline: string) => ({ notes: [{ headline }] });
    expect(isPlayoff(ev(5, 'play-in-season'), note('NBA Play-In - East - 7th Place vs 8th Place'), { id: 'nba' })).toBe(true);
    expect(isPlayoff(ev(13128, 'eastern-conference-playoffs---round-one'), note('Series tied 1-1'), { id: 'usa.1' })).toBe(true);
    expect(isPlayoff(ev(13119, 'mls-cup'), {}, { id: 'usa.1' })).toBe(true);
    expect(isPlayoff(ev(13135, 'regular-season'), {}, { id: 'usa.1' })).toBe(false);
    expect(isPlayoff(ev(13481, '2025-26-english-premier-league'), {}, { id: 'eng.1' })).toBe(false);
    expect(isPlayoff(ev(3, 'post-season'), note('College Football Playoff Quarterfinal at the Rose Bowl Presented by Prudential'), { id: 'college-football' })).toBe(true);
    expect(isPlayoff(ev(3, 'post-season'), note('Pop-Tarts Bowl'), { id: 'college-football' })).toBe(false);
    expect(isPlayoff(ev(3, 'post-season'), note("Men's Basketball Championship - Final Four"), { id: 'mens-college-basketball' })).toBe(true);
    expect(isPlayoff(ev(3, 'post-season'), note("NCAA Women's Championship - National Championship"), { id: 'womens-college-basketball' })).toBe(true);
    expect(isPlayoff(ev(3, 'post-season'), note("Men's NIT - Semifinal"), { id: 'mens-college-basketball' })).toBe(false);
  });
  it('live games sort first, then upcoming, then final', () => {
    const sb = normalizeScoreboard(fx('epl'), L('eng.1'), '2026-10-25');
    const order = sb.games.map((g) => ({ in: 0, pre: 1, post: 2 })[g.state]);
    expect(order).toEqual([...order].sort());
  });
  it('racing and golf become a ranked field', () => {
    for (const [f, l] of [['f1', 'f1'], ['golf', 'pga']] as const) {
      const g = normalizeScoreboard(fx(f), L(l), '2026-10-25').games[0]!;
      expect(g.sides).toBeUndefined();
      expect(g.field!.length).toBeGreaterThan(3);
      expect(g.field![0]!.pos).toBeLessThanOrEqual(g.field![1]!.pos);
      expect(g.field![0]!.name).toBeTruthy();
    }
  });
  it('UFC is a card of bouts (main event first); tennis groups its matches', () => {
    const ufc = normalizeScoreboard(fx('ufc'), L('ufc'), '2026-10-31').games[0]!;
    expect(ufc.bouts!.length).toBeGreaterThan(3);
    expect(ufc.bouts![0]!.sides).toHaveLength(2);
    const atp = normalizeScoreboard(fx('atp'), L('atp'), '2026-10-25').games;
    expect(atp[0]!.bouts![0]!.sides![0]!.flag).toMatch(/espncdn/);
  });
  it('standings: conference groups with the sport columns, ranked', () => {
    const nba = normalizeStandings(fx('st_nba'), L('nba'));
    expect(nba.groups.map((g) => g.name).join()).toMatch(/Eastern/);
    expect(nba.columns.map((c) => c.label)).toContain('W');
    expect(nba.groups[0]!.rows[0]!.team.logo).toMatch(/espncdn/);
    const epl = normalizeStandings(fx('st_epl'), L('eng.1'));
    expect(epl.columns.map((c) => c.label)).toEqual(['P', 'W', 'D', 'L', 'GD', 'Pts']);
    expect(epl.groups[0]!.rows[0]!.values.points).not.toBe('–');
  });
  it('news keeps headline, image, link', () => {
    const n = normalizeNews(fx('news'));
    expect(n[0]!.headline).toBeTruthy();
    expect(n[0]!.url).toMatch(/^https:/);
  });
  it('news never carries an ESPN template placeholder as its picture (the ?templateId= watch-face banner fails to load)', () => {
    const tmpl = 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/phi.png&templateId=espn.applewatch.awayhome.1';
    const real = 'https://a.espncdn.com/photo/2026/1103/r1234_1296x729_16-9.jpg';
    expect(newsImage([{ url: tmpl }])).toBeUndefined();
    expect(newsImage([{ url: tmpl }, { url: real }])).toBe(real); // a real picture later in the list is used
    expect(newsImage([{ url: real }, { url: tmpl }])).toBe(real);
    expect(newsImage([])).toBeUndefined();
    expect(newsImage(undefined)).toBeUndefined();
    expect(newsImage([{ url: 'http://example.com/x.jpg' }, { url: '' }, {}])).toBeUndefined(); // only ESPN's https CDN
    const n = normalizeNews({ articles: [{ id: 1, headline: 'Template only', images: [{ url: tmpl }] }, { id: 2, headline: 'Has photo', images: [{ url: tmpl }, { url: real }] }, ...(fx('news').articles ?? []).slice(0, 3)] });
    expect(n[0]!.image).toBeUndefined();
    expect(n[1]!.image).toBe(real);
    expect(n.every((x) => !/templateId=/i.test(x.image ?? ''))).toBe(true);
  });
});

import { normalizeSummary } from '../../server/src/sports/espn';
describe('game page summary', () => {
  it('NFL: linescore, stat pairs, leaders, box score, win probability, scoring timeline', () => {
    const d = normalizeSummary(fx('sum_nfl'), L('nfl'));
    expect(d.game.sides).toHaveLength(2);
    expect(d.game.state).toBe('post');
    expect(d.periods!.labels.slice(0, 4)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
    expect(d.periods!.rows[0]!.scores.length).toBeGreaterThanOrEqual(4);
    expect(d.stats!.length).toBeGreaterThan(5);
    expect(d.stats![0]).toHaveProperty('awayN');
    expect(d.leaders!.length).toBeGreaterThan(1);
    expect(d.leaders![0]!.away?.name || d.leaders![0]!.home?.name).toBeTruthy();
    expect(d.boxscore![0]!.groups[0]!.columns.length).toBeGreaterThan(3);
    expect(d.winProb!.every((p) => p >= 0 && p <= 1)).toBe(true);
    expect(d.timeline![0]!.scoring).toBe(true);
    expect(d.timeline![0]!.side).toMatch(/away|home/);
  });
  it('soccer: key events (goals, cards, halves) with clocks', () => {
    const d = normalizeSummary(fx('sum_soccer'), L('eng.1'));
    expect(d.periods!.labels).toContain('1st');
    expect(d.timeline!.length).toBeGreaterThan(2);
    expect(d.stats!.some((s) => /poss/i.test(s.label))).toBe(true);
  });
  it('a game that has not started has no score, box score or timeline but keeps season stats and leaders', () => {
    const d = normalizeSummary(fx('sum_nba'), L('nba'));
    expect(d.game.state).toBe('pre');
    expect(d.game.sides![0].score).toBeUndefined();
    expect(d.boxscore).toBeUndefined();
    expect(d.periods).toBeUndefined();
    expect(d.statsLabel).toBe('Season averages');
  });
  it('baseball and hockey summaries normalise without throwing', () => {
    expect(normalizeSummary(fx('sum_mlb'), L('mlb')).game.sides).toHaveLength(2);
    expect(normalizeSummary(fx('sum_nhl'), L('nhl')).game.sides).toHaveLength(2);
  });
});

describe('sports hub: rankings (golf, tennis, UFC)', () => {
  it('ATP rankings become one ranked group with points and movement', async () => {
    const { normalizeRankings } = await import('../../server/src/sports/espn');
    const st = normalizeRankings(fx('atp-rankings'), L('atp'));
    expect(st.groups).toHaveLength(1);
    expect(st.columns.map((c) => c.key)).toEqual(['points', 'trend']);
    const r = st.groups[0]!.rows;
    expect(r[0]!.rank).toBe(1);
    expect(r[0]!.team.name).toBeTruthy();
    expect(r[0]!.team.flag).toMatch(/^https:\/\/a\.espncdn\.com\//);
    expect(r[0]!.values.points).toMatch(/^[\d,]+$/);
    expect(r.every((x, i) => i === 0 || x.rank > r[i - 1]!.rank)).toBe(true);
  });
  it('UFC rankings: pound-for-pound lists and weight classes, champions list folded into the division', async () => {
    const { normalizeRankings } = await import('../../server/src/sports/espn');
    const st = normalizeRankings(fx('ufc-rankings'), L('ufc'));
    expect(st.groups.length).toBeGreaterThan(2);
    expect(st.groups[0]!.name).toMatch(/Pound for Pound/);
    expect(st.groups.some((g) => /Heavyweight/.test(g.name))).toBe(true);
    expect(st.groups.every((g) => !/Champions/.test(g.name))).toBe(true);
    expect(st.groups[0]!.rows[0]!.values.record).toMatch(/^\d+-\d+-\d+$/);
  });
  it('PGA FedExCup: ranked by points in the order ESPN sends', async () => {
    const { normalizeGolfCup } = await import('../../server/src/sports/espn');
    const st = normalizeGolfCup(fx('golf-cup'), L('pga'));
    const rows = st.groups[0]!.rows;
    expect(st.groups[0]!.name).toMatch(/FedExCup 2026/);
    expect(rows[0]!.rank).toBe(1);
    expect(rows[0]!.team.name).toBe('Scottie Scheffler');
    expect(rows[0]!.values.cupPoints).toBe('4986');
    expect(rows[0]!.values.events).toBe('20');
    expect(Number(rows[1]!.values.cupPoints)).toBeLessThan(Number(rows[0]!.values.cupPoints));
  });
  it('an empty payload gives an empty table (the tab hides), not a throw', async () => {
    const { normalizeRankings, normalizeGolfCup } = await import('../../server/src/sports/espn');
    expect(normalizeRankings({}, L('atp')).groups).toEqual([]);
    expect(normalizeGolfCup({}, L('pga')).groups).toEqual([]);
  });
  it('rankingKind / hasTable', async () => {
    const { rankingKind, hasTable } = await import('../../shared/sports');
    expect(['pga', 'atp', 'wta', 'ufc'].map((i) => rankingKind(L(i)))).toEqual(['golf', 'tennis', 'tennis', 'mma']);
    expect(hasTable(L('pga')) && hasTable(L('nba'))).toBe(true);
  });
});
