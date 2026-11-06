// Demo data for the batch 17 open-data kinds (the demo has no network): live cricket (fictional teams, same shape as ESPN's header feed after
// parsing), UFC round state for the mock card, the Paris 2024 top eight (real figures) and the first five sports of every LA 2028 day (real figures
// from the Wikipedia calendar). The live BFF answers the same shapes (server/src/open/*).
import type { CricketLive, CricketLiveMatch, MedalRow, MedalTable, MmaCard, OlympicsGamesOption, OlympicsSchedule, OpenAnswer } from '../../../../shared/sports-data';
import { mockOpenDown } from './quiet';
import { mockScoreboard } from './sportsHub';

const ok = <T>(kind: string, source: string, credit: string, data: T): OpenAnswer<T> => ({ kind, available: true, source, credit, asOf: Date.now(), data });

export function mockCricketLive(quiet = false): OpenAnswer<CricketLive> {
  const now = Date.now();
  const iso = (h: number) => new Date(now + h * 3600_000).toISOString();
  const t = (name: string, short: string, score = '', winner?: boolean) => ({ name, short, score, ...(winner ? { winner } : {}) });
  const matches: CricketLiveMatch[] = [
    { id: 'cl1', leagueId: 'l1', league: 'Harbour Kings tour of Desert Falcons 2026/27', name: 'Harbour Kings v Desert Falcons', state: quiet ? 'pre' : 'in', status: quiet ? 'Scheduled' : 'Live', note: quiet ? 'Match scheduled to begin at 10:00 local time' : 'Harbour Kings need 58 runs with 6 wickets remaining', start: iso(quiet ? 20 : -3), venue: 'Harbour Oval', matchDays: '4,5,6,7 November 2026 (4-day match)', closeOfPlay: quiet ? undefined : 'day 2 - Desert Falcons 2nd innings 201/4 (A. Rahman 64*, 70 ov)', teams: [t('Harbour Kings', 'HK', quiet ? '' : '288 & 143/4 (38 ov)'), t('Desert Falcons', 'DF', quiet ? '' : '312 & 201/9d')] },
    { id: 'cl2', leagueId: 'l2', league: 'Demo T20 League', name: 'Northern Lions v Coastal Sharks', state: quiet ? 'pre' : 'in', status: quiet ? 'Scheduled' : 'Live', note: quiet ? 'Match scheduled to begin at 19:00 local time' : 'Coastal Sharks need 41 runs from 22 balls', start: iso(quiet ? 6 : -1.5), venue: 'Shark Bay', teams: [t('Northern Lions', 'NL', quiet ? '' : '168/6 (20 ov)'), t('Coastal Sharks', 'CS', quiet ? '' : '127/5 (14.2 ov)')] },
    { id: 'cl3', leagueId: 'l3', league: 'Demo One-Day Cup', name: 'Valley Tigers v Ridge Riders', state: 'pre', status: 'Scheduled', note: 'Match scheduled to begin at 09:30 local time', start: iso(15), venue: 'Tiger Park', teams: [t('Valley Tigers', 'VT'), t('Ridge Riders', 'RR')] },
    { id: 'cl4', leagueId: 'l2', league: 'Demo T20 League', name: 'Capital Chargers v Island Eagles', state: 'post', status: 'Result', note: 'Island Eagles won by 4 wickets', start: iso(-27), venue: 'Capital Ground', teams: [t('Capital Chargers', 'CC', '151/8 (20 ov)'), t('Island Eagles', 'IE', '152/6 (19.1 ov)', true)] },
  ];
  matches.sort((a, b) => ({ in: 0, pre: 1, post: 2 })[a.state] - ({ in: 0, pre: 1, post: 2 })[b.state]);
  return ok('cricket-live', 'espn', 'Scores and stats from ESPN', { matches, live: matches.filter((m) => m.state === 'in').length });
}

/** round state for the mock UFC card of `date` (event id = the mock game id): finals get a method, the live bout a round and clock, the rest their scheduled rounds */
export function mockMmaCard(date: string, id?: string): OpenAnswer<MmaCard> {
  const g = mockScoreboard('ufc', date).games.find((x) => x.id === id) ?? mockScoreboard('ufc', date).games[0];
  if (!g) return { kind: 'mma-card', available: false, reason: 'no card' };
  const methods: [string, string][] = [['KO/TKO', 'Punches'], ['Decision - Unanimous', ''], ['Submission', 'Rear naked choke'], ['KO/TKO', 'Elbows']];
  const bouts = (g.bouts ?? []).map((b, i) => {
    const main = /main event/i.test(b.name);
    const rounds = main ? 5 : 3;
    const base = { id: b.id, state: b.state, weightClass: ['Lightweight', 'Welterweight', 'Middleweight', 'Bantamweight', 'Featherweight', 'Heavyweight'][i % 6], rounds };
    if (b.state === 'in') return { ...base, round: 2, clock: '3:41', live: `Round 2 of ${rounds} · 3:41` };
    if (b.state === 'post') { const m = methods[i % methods.length]!; const dec = /Decision/.test(m[0]); return { ...base, round: dec ? rounds : 1 + (i % 3), clock: dec ? '5:00' : '2:1' + i, result: { method: m[0], ...(m[1] ? { detail: m[1] } : {}), round: dec ? rounds : 1 + (i % 3), time: dec ? '5:00' : '2:1' + i } }; }
    return base;
  });
  return ok('mma-card', 'espn', 'Scores and stats from ESPN', { event: { id: g.id, name: g.name, state: g.state }, bouts, live: bouts.filter((b) => b.state === 'in').length });
}

const GAMES: OlympicsGamesOption[] = [
  { id: 'milan-cortina-2026', label: 'Milano Cortina 2026', kind: 'winter', para: false, year: 2026 },
  { id: 'paris-2024', label: 'Paris 2024', kind: 'summer', para: false, year: 2024 },
  { id: 'beijing-2022', label: 'Beijing 2022', kind: 'winter', para: false, year: 2022 },
  { id: 'tokyo-2020', label: 'Tokyo 2020', kind: 'summer', para: false, year: 2020 },
];
const TOP: [string, string, number, number, number][] = [['USA', 'United States', 40, 44, 42], ['CHN', 'China', 40, 27, 24], ['JPN', 'Japan', 20, 12, 13], ['AUS', 'Australia', 18, 19, 16], ['FRA', 'France', 16, 26, 22], ['NED', 'Netherlands', 15, 7, 12], ['GBR', 'Great Britain', 14, 22, 29], ['KOR', 'South Korea', 13, 9, 10]];
export function mockMedals(id?: string): OpenAnswer<MedalTable> {
  const games = GAMES.find((g) => g.id === id) ?? GAMES[0]!;
  const rows: MedalRow[] = TOP.map(([code, name, gold, silver, bronze], i) => ({ code, name, gold, silver, bronze, total: gold + silver + bronze, rank: i + 1 }));
  return ok('olympics-medals', 'wikipedia', 'Olympic medal tables and schedule from Wikipedia (CC BY-SA 4.0)', { games, options: GAMES, rows, totals: { gold: rows.reduce((n, r) => n + r.gold, 0), silver: rows.reduce((n, r) => n + r.silver, 0), bronze: rows.reduce((n, r) => n + r.bronze, 0), nocs: rows.length } });
}

// day of July 2028 -> [sport, gold medal events] (first five sports of the day)
const LA28: [string, [string, number][]][] = [['10', [['Football', 0]]], ['11', [['Football', 0]]], ['12', [['Basketball', 0], ['Cricket', 0], ['Field hockey', 0]]], ['13', [['Baseball', 0], ['Cricket', 0], ['Football', 0]]], ['14', [['Canoeing', 0], ['Football', 0]]], ['15', [['Athletics', 3], ['Fencing', 2], ['Judo', 2], ['Shooting', 2], ['Canoeing', 1]]], ['16', [['Athletics', 4], ['Cycling', 2], ['Fencing', 2], ['Judo', 2], ['Shooting', 2]]], ['17', [['Athletics', 4], ['Fencing', 2], ['Judo', 2], ['Rowing', 2], ['Shooting', 2]]], ['18', [['Athletics', 4], ['Equestrian', 2], ['Judo', 2], ['Rowing', 2], ['Shooting', 2]]], ['19', [['Athletics', 5], ['Cycling', 2], ['Judo', 2], ['Rowing', 2], ['Sailing', 2]]], ['20', [['Athletics', 4], ['Judo', 2], ['Rowing', 2], ['Sailing', 2], ['Cricket', 1]]], ['21', [['Athletics', 4], ['Gymnastics', 2], ['Judo', 2], ['Rowing', 2], ['Archery', 1]]], ['22', [['Athletics', 5], ['Swimming', 4], ['Gymnastics', 3], ['Basketball', 2], ['Canoeing', 2]]], ['23', [['Athletics', 5], ['Swimming', 5], ['Gymnastics', 3], ['Badminton', 1], ['Cycling', 1]]], ['24', [['Athletics', 6], ['Gymnastics', 4], ['Swimming', 4], ['Badminton', 2], ['Rowing', 2]]], ['25', [['Swimming', 5], ['Wrestling', 3], ['Cycling', 2], ['Weightlifting', 2], ['Archery', 1]]], ['26', [['Swimming', 4], ['Canoeing', 3], ['Weightlifting', 3], ['Wrestling', 3], ['Sailing', 2]]], ['27', [['Swimming', 5], ['Cycling', 3], ['Weightlifting', 3], ['Wrestling', 3], ['Athletics', 2]]], ['28', [['Swimming', 4], ['Canoeing', 3], ['Wrestling', 3], ['Boxing', 2], ['Cycling', 2]]], ['29', [['Boxing', 6], ['Swimming', 5], ['Canoeing', 4], ['Wrestling', 3], ['Cycling', 2]]], ['30', [['Swimming', 5], ['Boxing', 4], ['Cycling', 3], ['Wrestling', 3], ['Athletics', 1]]]];
export function mockLa28(): OpenAnswer<OlympicsSchedule> {
  const days = LA28.map(([d, sp]) => ({ date: `2028-07-${d}`, gold: sp.reduce((n, [, g]) => n + g, 0), sports: sp.map(([name, gold]) => ({ name, gold })) }));
  const names = [...new Set(LA28.flatMap(([, sp]) => sp.map(([n]) => n)))];
  return ok('olympics-schedule', 'wikipedia', 'Olympic medal tables and schedule from Wikipedia (CC BY-SA 4.0)', { games: 'Los Angeles 2028', zone: 'America/Los_Angeles', days, sports: names.map((name) => ({ name, events: days.reduce((n, d) => n + (d.sports.find((s) => s.name === name)?.gold ?? 0), 0), days: days.filter((d) => d.sports.some((s) => s.name === name)).length })), totalEvents: days.reduce((n, d) => n + d.gold, 0) });
}

export function mockOpenKind(kind: string | undefined, q: { id?: string; date?: string }, quiet: boolean): OpenAnswer<unknown> | undefined {
  if (kind && /^(cricket-live|mma-card|olympics-medals|olympics-schedule)$/.test(kind) && mockOpenDown()) return { kind, available: false, reason: 'upstream unavailable' };
  switch (kind) {
    case 'cricket-live': return mockCricketLive(quiet);
    case 'mma-card': return mockMmaCard(q.date ?? new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 10), q.id);
    case 'olympics-medals': return mockMedals(q.id);
    case 'olympics-schedule': return mockLa28();
    default: return undefined;
  }
}
