// Demo data for the batch 4 basketball / football modules, the player career / splits / game log, the team depth chart / injuries / league team
// statistics. Invented players and numbers, deterministic per id (same rng as sportsHub.ts); the shapes are exactly the BFF's (shared/sports-data.ts).
import { clockPlan, periodClock } from '../../../../shared/score-track';
import { leagueById, type BoxGroup, type GameState, type ScoreStep, type ScoreTrack, type TimelineItem } from '../../../../shared/sports';
import type { CricketMatch, OpenAnswer } from '../../../../shared/sports-data';
import type { DepthFormation, EloTable, InjuryItem, LeagueTeamStats, PlayerCareer, PlayerGameLog, PlayerSplits, TeamDepth, TeamInjuries, TeamStatGroup } from '../../../../shared/sports-data';
import { mockCutout } from '../../components/sportsArtMock';
import { hash, mockPlayerId, rng, teamsFor, teamsPadded } from './sportsHub';

const SURN = ['Okafor', 'Lind', 'Halvorsen', 'Ferrante', 'Moreau', 'Tanaka', 'Castellan', 'Novak', 'Duarte', 'Whitfield', 'Brandt', 'Alvarez', 'Kessler', 'Sato', 'Oyelaran', 'Lindqvist', 'Marsh', 'Quill'];
const INIT = 'ABCDEFGHJKLMNPRSTW';
/** a name that is the same for the same (team, slot) every time and different across slots */
export const mockName = (team: string, slot: number): string => `${INIT[hash(`${team}i${slot}`) % INIT.length]}. ${SURN[(hash(team) + slot * 5) % SURN.length]}`;

// ---------- score track ----------
const decomp = (total: number, opts: number[], r: () => number): number[] => {
  const out: number[] = [];
  let left = total;
  while (left > 0) {
    const fit = opts.filter((o) => o <= left);
    const pick = fit.length ? fit[Math.floor(r() * fit.length)]! : left;
    out.push(pick);
    left -= pick;
  }
  return out;
};

/** every scoring change of a game whose side totals are given: the points are cut into baskets / scores that add up exactly, then spread over the clock */
export function mockTrack(leagueId: string, totals: [number, number], r: () => number, state: GameState, detail = ''): ScoreTrack | undefined {
  const plan = clockPlan(leagueId);
  if (!plan || state === 'pre') return undefined;
  const reg = plan.per * plan.n;
  const m = /^[QH](\d)\s+(\d+):(\d{2})/.exec(detail);
  const limit = state === 'post' ? reg : m ? Math.max(120, (Number(m[1]) - 1) * plan.per + (plan.per - (Number(m[2]) * 60 + Number(m[3])))) : reg * 0.6;
  const opts = leagueId === 'nfl' || leagueId === 'college-football' ? [7, 7, 7, 3, 3, 6, 2] : [2, 2, 2, 2, 3, 3, 1, 1];
  const ev = [...decomp(totals[0], opts, r).map((p) => ({ side: 0, p })), ...decomp(totals[1], opts, r).map((p) => ({ side: 1, p }))].map((x) => ({ x, k: r() })).sort((a, b) => a.k - b.k).map((o) => o.x);
  const times = ev.map(() => r() * limit).sort((a, b) => a - b);
  const steps: ScoreStep[] = [];
  let a = 0, h = 0;
  ev.forEach((x, i) => {
    if (x.side === 0) a += x.p; else h += x.p;
    const e = Math.round(times[i]!);
    steps.push({ e, a, h, p: periodClock(plan, e).p });
  });
  return steps.length >= 2 ? { ...plan, steps } : undefined;
}

/** football: the scoring plays that go with a track, in the BFF's TimelineItem shape */
export function mockScoringPlays(track: ScoreTrack, away: string, home: string, leagueId: string, r: () => number): TimelineItem[] {
  let pa = 0, ph = 0;
  return track.steps.map((s, i) => {
    const side = s.a > pa ? 'away' as const : 'home' as const;
    const pts = side === 'away' ? s.a - pa : s.h - ph;
    pa = s.a; ph = s.h;
    const who = mockName(side === 'away' ? away : home, 1 + (i % 6));
    const qb = mockName(side === 'away' ? away : home, 0);
    const yd = 1 + Math.floor(r() * 45);
    const hoops = leagueId !== 'nfl' && leagueId !== 'college-football';
    const kind = hoops ? 'score' : pts >= 6 ? 'TD' : pts === 3 ? 'FG' : pts === 2 ? 'SF' : 'XP';
    const text = hoops ? `${who} ${pts === 3 ? 'makes three point jumper' : pts === 2 ? 'makes driving layup' : 'makes free throw'}` : kind === 'TD' ? `${who} ${yd} Yd pass from ${qb} (kick good)` : kind === 'FG' ? `${who} ${20 + yd} Yd Field Goal` : kind === 'SF' ? `${who} sack for a safety` : `${who} extra point good`;
    const pc = periodClock(track, s.e);
    return { id: `sp${i}`, clock: pc.clock, period: String(pc.p), text, side, score: `${s.a}–${s.h}`, scoring: true, kind };
  });
}

// ---------- box scores ----------
const split = (total: number, n: number, r: () => number): number[] => {
  const w = Array.from({ length: n }, (_, i) => (n - i) * (0.4 + r()));
  const sum = w.reduce((a, b) => a + b, 0);
  const out = w.map((x) => Math.floor((x / sum) * total));
  let left = total - out.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % n, left--) out[i]!++;
  return out;
};

export function mockBasketBox(team: string, total: number, r: () => number): BoxGroup {
  const N = 11;
  const pts = split(total, 10, r);
  const rows = Array.from({ length: N }, (_, i) => {
    const name = mockName(team, i);
    if (i >= 10) return { athleteId: mockPlayerId(name), name, pos: 'G', values: [], dnp: "COACH'S DECISION" };
    const starter = i < 5;
    const min = starter ? 26 + Math.floor(r() * 12) : 8 + Math.floor(r() * 16);
    const fg = Math.max(Math.ceil(pts[i]! / 2.4), 0);
    const fga = fg + Math.floor(r() * 7);
    const tm = Math.min(fg, Math.floor(r() * 4));
    const pm = Math.round((r() - 0.45) * 28);
    return { athleteId: mockPlayerId(name), name, pos: ['G', 'G', 'F', 'F', 'C'][i % 5], ...(starter ? { starter: true } : {}), values: [String(min), String(pts[i]), `${fg}-${fga}`, `${tm}-${tm + Math.floor(r() * 4)}`, `${Math.floor(pts[i]! * 0.15)}-${Math.floor(pts[i]! * 0.2)}`, String(Math.floor(r() * 11)), String(Math.floor(r() * 9)), String(Math.floor(r() * 4)), String(Math.floor(r() * 3)), String(Math.floor(r() * 4)), String(Math.floor(r() * 3)), String(Math.floor(r() * 9)), String(Math.floor(r() * 4)), pm > 0 ? `+${pm}` : String(pm)] };
  });
  return { label: 'Players', key: 'players', columns: ['MIN', 'PTS', 'FG', '3PT', 'FT', 'REB', 'AST', 'TO', 'STL', 'BLK', 'OREB', 'DREB', 'PF', '+/-'], rows, totals: ['240', String(total), '', '', '', '', '', '', '', '', '', '', '', ''] };
}

export function mockFootballBox(team: string, r: () => number): BoxGroup[] {
  const nm = (slot: number) => { const name = mockName(team, slot); return { athleteId: mockPlayerId(name), name }; };
  const pYds = 180 + Math.floor(r() * 160), att = 28 + Math.floor(r() * 10), cmp = Math.floor(att * (0.55 + r() * 0.25));
  const rushers = split(80 + Math.floor(r() * 90), 3, r);
  const rec = split(pYds, 4, r);
  return [
    { label: `${team} Passing`, key: 'passing', columns: ['C/ATT', 'YDS', 'AVG', 'TD', 'INT', 'SACKS', 'QBR', 'RTG'], rows: [{ ...nm(0), pos: 'QB', values: [`${cmp}/${att}`, String(pYds), (pYds / att).toFixed(1), String(Math.floor(r() * 4)), String(Math.floor(r() * 2)), `${Math.floor(r() * 4)}-${Math.floor(r() * 25)}`, (40 + r() * 50).toFixed(1), (70 + r() * 60).toFixed(1)] }] },
    { label: `${team} Rushing`, key: 'rushing', columns: ['CAR', 'YDS', 'AVG', 'TD', 'LONG'], rows: rushers.map((y, i) => { const c = 3 + Math.floor(r() * 12); return { ...nm(1 + i), pos: 'RB', values: [String(c), String(y), (y / c).toFixed(1), String(Math.floor(r() * 2)), String(Math.floor(y * 0.5))] }; }) },
    { label: `${team} Receiving`, key: 'receiving', columns: ['REC', 'YDS', 'AVG', 'TD', 'LONG', 'TGTS'], rows: rec.map((y, i) => { const c = 2 + Math.floor(r() * 6); return { ...nm(4 + i), pos: ['WR', 'WR', 'TE', 'RB'][i], values: [String(c), String(y), (y / c).toFixed(1), String(Math.floor(r() * 2)), String(Math.floor(y * 0.6)), String(c + Math.floor(r() * 3))] }; }) },
    { label: `${team} Defense`, key: 'defensive', columns: ['TOT', 'SOLO', 'SACKS', 'TFL', 'PD', 'QB HTS', 'TD'], rows: Array.from({ length: 4 }, (_, i) => ({ ...nm(8 + i), pos: ['LB', 'LB', 'DE', 'CB'][i], values: [String(11 - i * 2 - Math.floor(r() * 2)), String(6 - i), i === 2 ? '2' : '0', String(Math.floor(r() * 3)), String(Math.floor(r() * 2)), String(Math.floor(r() * 3)), '0'] })) },
  ];
}

// ---------- player career / splits / game log ----------
type Sport = string;
const COLS: Record<string, { cols: string[]; gl: string[]; base: number[] }> = {
  basketball: { cols: ['GP', 'MIN', 'PTS', 'REB', 'AST', 'FG%', '3P%'], gl: ['MIN', 'FG', '3PT', 'REB', 'AST', 'STL', 'PTS'], base: [70, 32, 22, 6, 5, 46, 36] },
  football: { cols: ['GP', 'CMP', 'ATT', 'YDS', 'TD', 'INT', 'RTG'], gl: ['C/ATT', 'YDS', 'TD', 'INT', 'RTG'], base: [16, 330, 510, 3900, 27, 10, 96] },
};
const colsOf = (sport: Sport) => COLS[sport] ?? { cols: ['GP', 'G', 'A', 'PTS', '+/-'], gl: ['G', 'A', 'PTS', 'SOG'], base: [70, 24, 32, 56, 6] };
const fmt = (v: number, col: string) => (/%$/.test(col) ? v.toFixed(1) : /^(GP|YDS|CMP|ATT|TD|INT|G|A|PTS|\+\/-)$/.test(col) && col !== 'PTS' ? String(Math.round(v)) : v.toFixed(1));

export function mockPlayerCareer(leagueId: string, id: string): PlayerCareer {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const { cols, base } = colsOf(l.sport);
  const r = rng(`career:${l.id}:${id}`);
  const pool = teamsFor(l.id);
  const now = new Date().getFullYear();
  const n = 8 + (hash(id) % 4);
  const rows = Array.from({ length: n }, (_, i) => {
    const season = now - n + 1 + i;
    const ramp = 0.55 + Math.min(1, i / 4) * 0.5 + (r() - 0.5) * 0.12;
    const t = pool[(hash(id) + Math.floor(i / 3)) % pool.length]!;
    return { label: `${season - 1}-${String(season).slice(2)}`, season, team: t[1], teamId: t[1], values: cols.map((c, k) => fmt(c === 'GP' ? Math.min(base[k]!, base[k]! * (0.7 + r() * 0.3)) : base[k]! * ramp, c)) };
  });
  const sum = (k: number) => rows.reduce((a, x) => a + Number(x.values[k]), 0);
  const total = { label: 'Career', values: cols.map((c, k) => (c === 'GP' ? String(Math.round(sum(k))) : fmt(sum(k) / rows.length, c))) };
  return { league: l.id, id, tables: [{ key: 'regular', label: 'Regular season', columns: cols, rows: [...rows, total] }, { key: 'post', label: 'Postseason', columns: cols, rows: rows.slice(-4).map((x) => ({ ...x, values: x.values.map((v, k) => (cols[k] === 'GP' ? String(Math.round(Number(v) * 0.22)) : v)) })) }], asOf: Date.now(), source: 'espn' };
}

export function mockPlayerSplits(leagueId: string, id: string): PlayerSplits {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const { gl, base } = colsOf(l.sport);
  const cols = gl.filter((c) => !/\/|-/.test(c));
  const r = rng(`splits:${l.id}:${id}`);
  const baseOf = (c: string) => base[colsOf(l.sport).cols.indexOf(c)] ?? base[base.length - 1]!;
  const row = (label: string, k: number, gp: number) => ({ label, values: [String(gp), ...cols.map((c) => fmt(baseOf(c) * (0.85 + r() * 0.3) * k, c))] });
  const g = (key: string, label: string, rows: [string, number, number][]) => ({ key, label, rows: rows.map(([a, k, gp]) => row(a, k, gp)) });
  return {
    league: l.id, id, season: String(new Date().getFullYear()), columns: ['GP', ...cols],
    groups: [
      g('split', 'Home / Away', [['Home', 1.04, 11], ['Away', 0.96, 10]]),
      g('result', 'Wins / Losses', [['Wins', 1.08, 13], ['Losses', 0.9, 8]]),
      g('month', 'By month', [['October', 0.97, 6], ['November', 1.03, 8], ['December', 1.0, 7]]),
      g('rest', 'Days of rest', [['0 days', 0.93, 5], ['1 day', 1.0, 9], ['2+ days', 1.06, 7]]),
    ],
    asOf: Date.now(), source: 'espn',
  };
}

export function mockPlayerGameLog(leagueId: string, id: string, season?: number, now = Date.now()): PlayerGameLog {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const y = new Date(now).getFullYear();
  const s = season ?? y;
  const { gl, base } = colsOf(l.sport);
  const r = rng(`gl:${l.id}:${id}:${s}`);
  const pool = teamsFor(l.id);
  const mine = pool[hash(id) % pool.length]!;
  const n = 22;
  const main = l.sport === 'basketball' ? 'PTS' : l.sport === 'football' ? 'YDS' : 'PTS';
  const games = Array.from({ length: n }, (_, i) => {
    const opp = pool.filter((t) => t !== mine)[Math.floor(r() * (pool.length - 1))]!;
    const home = r() > 0.5;
    const win = r() > 0.42;
    const values = gl.map((c) => {
      const b = base[colsOf(l.sport).cols.indexOf(c)] ?? (c === 'PTS' ? 22 : 5);
      if (c === 'FG') return `${Math.floor(b * 0.17 * (0.5 + r()))}-${Math.floor(b * 0.37 * (0.7 + r() * 0.5))}`;
      if (c === '3PT') return `${Math.floor(r() * 5)}-${Math.floor(2 + r() * 7)}`;
      if (c === 'C/ATT') return `${Math.floor(18 + r() * 12)}/${Math.floor(28 + r() * 10)}`;
      return fmt(Math.max(0, b * (l.sport === 'football' ? 0.08 : 1) * (0.4 + r() * 1.2)), c).replace(/\.\d$/, '');
    });
    return { id: String(700000 + i + (hash(id) % 1000)), date: new Date(now - (i + 1) * 2.2 * 86400_000 - (y - s) * 365 * 86400_000).toISOString(), opp: opp[1], home, result: win ? 'W' : 'L', score: win ? '118-104' : '99-107', values };
  });
  void main;
  const num = (k: number) => games.map((x) => parseFloat(x.values[k]!)).filter((v) => Number.isFinite(v));
  const avg = gl.map((_, k) => { const v = num(k); return v.length === games.length ? (v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) : ''; });
  return { league: l.id, id, season: s, seasons: [y, y - 1, y - 2, y - 3], columns: gl, types: ([{ key: 'regular' as const, label: 'Regular season', games, averages: avg }, { key: 'post' as const, label: 'Postseason', games: s === y ? [] : games.slice(0, 5) }] as PlayerGameLog['types']).filter((t) => t.games.length), asOf: now, source: 'espn' };
}

// ---------- team depth, injuries, league team statistics ----------
const FB_DEPTH: { name: string; pos: [string, string, number][] }[] = [
  { name: 'Offense', pos: [['QB', 'Quarterback', 3], ['RB', 'Running back', 3], ['WR', 'Wide receiver', 4], ['TE', 'Tight end', 2], ['LT', 'Left tackle', 2], ['C', 'Center', 2]] },
  { name: 'Defense', pos: [['DE', 'Defensive end', 3], ['DT', 'Defensive tackle', 3], ['LB', 'Linebacker', 3], ['CB', 'Cornerback', 3], ['S', 'Safety', 3]] },
  { name: 'Special teams', pos: [['PK', 'Kicker', 1], ['P', 'Punter', 1], ['KR', 'Kick returner', 2]] },
];
const BB_DEPTH: [string, string, number][] = [['PG', 'Point guard', 3], ['SG', 'Shooting guard', 3], ['SF', 'Small forward', 3], ['PF', 'Power forward', 3], ['C', 'Center', 2]];

export function mockTeamDepth(leagueId: string, teamId: string): TeamDepth {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const out = (name: string, pos: [string, string, number][], off: number): DepthFormation => ({ name, positions: pos.map(([k, label, n], pi) => ({ key: k, label, athletes: Array.from({ length: n }, (_, i) => { const nm = mockName(teamId, off + pi * 4 + i); return { id: mockPlayerId(nm), name: nm, jersey: String(1 + ((hash(nm) + i * 7) % 98)), pos: k, headshot: mockCutout(nm), ...(pi === 1 && i === 0 && off === 0 ? { injury: 'Questionable' } : {}) }; }) })) });
  const formations = l.sport === 'football' ? FB_DEPTH.map((f, i) => out(f.name, f.pos, i * 30)) : l.sport === 'basketball' ? [out('Rotation', BB_DEPTH, 0)] : [];
  return { league: l.id, teamId, formations, asOf: Date.now(), source: 'espn' };
}

export function mockTeamInjuries(leagueId: string, teamId: string, now = Date.now()): TeamInjuries {
  const r = rng(`inj:${leagueId}:${teamId}`);
  const kinds: [string, string, string][] = [['Out', 'Left Knee', 'Out for several weeks after a scan showed a sprain.'], ['Questionable', 'Right Ankle', 'Listed as questionable; his workload will be decided on game day.'], ['Day-To-Day', 'Hamstring', 'Held out of practice, status updates before the next game.'], ['Injured Reserve', 'Shoulder', 'Placed on injured reserve.']];
  const items: InjuryItem[] = kinds.map(([status, detail, comment], i) => { const nm = mockName(teamId, 20 + i); return { athleteId: mockPlayerId(nm), name: nm, short: nm, pos: ['G', 'F', 'C', 'F'][i], status, type: detail.split(' ').pop(), detail, date: new Date(now - (i + 1) * 86400_000).toISOString(), ...(status === 'Out' || status === 'Injured Reserve' ? {} : { returnDate: new Date(now + (2 + Math.floor(r() * 5)) * 86400_000).toISOString().slice(0, 10) }), comment }; });
  return { league: leagueId, teamId, items, asOf: now, source: 'espn' };
}

const TEAM_STATS: Record<string, { cat: string; label: string; key: string; lower?: boolean; base: number; spread: number; dp: number }[]> = {
  basketball: [
    { cat: 'offense', key: 'avgPoints', label: 'Points', base: 113, spread: 9, dp: 1 }, { cat: 'offense', key: 'avgAssists', label: 'Assists', base: 26, spread: 4, dp: 1 }, { cat: 'offense', key: 'threePtPct', label: '3P%', base: 36, spread: 3, dp: 1 }, { cat: 'offense', key: 'fgPct', label: 'FG%', base: 47, spread: 3, dp: 1 },
    { cat: 'defense', key: 'avgRebounds', label: 'Rebounds', base: 44, spread: 4, dp: 1 }, { cat: 'defense', key: 'avgSteals', label: 'Steals', base: 7.5, spread: 1.5, dp: 1 }, { cat: 'defense', key: 'avgBlocks', label: 'Blocks', base: 5, spread: 1.4, dp: 1 }, { cat: 'defense', key: 'avgTurnovers', label: 'Turnovers', base: 13.5, spread: 2, dp: 1, lower: true },
  ],
  football: [
    { cat: 'offense', key: 'ppg', label: 'Points', base: 23, spread: 5, dp: 1 }, { cat: 'offense', key: 'passYpg', label: 'Pass yards', base: 225, spread: 35, dp: 1 }, { cat: 'offense', key: 'rushYpg', label: 'Rush yards', base: 115, spread: 25, dp: 1 }, { cat: 'offense', key: 'thirdPct', label: '3rd down %', base: 40, spread: 6, dp: 1 },
    { cat: 'defense', key: 'papg', label: 'Points allowed', base: 22, spread: 5, dp: 1, lower: true }, { cat: 'defense', key: 'sacks', label: 'Sacks', base: 2.5, spread: 1, dp: 1 }, { cat: 'defense', key: 'takeaways', label: 'Takeaways', base: 1.2, spread: 0.6, dp: 1 }, { cat: 'defense', key: 'ydsAllowed', label: 'Yards allowed', base: 335, spread: 40, dp: 1, lower: true },
  ],
};

export function mockLeagueTeamStats(leagueId: string): LeagueTeamStats {
  const l = leagueById(leagueId) ?? leagueById('nba')!;
  const defs = TEAM_STATS[l.sport] ?? [];
  const pool = teamsPadded(l.id);
  const values = pool.map((t) => { const r = rng(`lts:${l.id}:${t[1]}`); return Object.fromEntries(defs.map((d) => [d.key, d.base + (r() - 0.5) * 2 * d.spread])); });
  const teams = pool.map((t, ti) => ({
    id: t[1], name: t[0], short: t[1],
    values: Object.fromEntries(defs.map((d) => {
      const mine = values[ti]![d.key]!;
      const better = values.filter((v) => (d.lower ? v[d.key]! < mine : v[d.key]! > mine)).length;
      return [d.key, { v: mine.toFixed(d.dp), rank: better + 1 }];
    })),
  }));
  return { league: l.id, season: String(new Date().getFullYear()), columns: defs.map((d) => ({ key: d.key, label: d.label, cat: d.cat })), teams, asOf: Date.now(), source: 'espn' };
}

/** the team page's grouped statistics (offense / defense), ranked as the core API ranks them */
export function mockTeamStatGroups(leagueId: string, teamId: string): TeamStatGroup[] {
  const lts = mockLeagueTeamStats(leagueId);
  const t = lts.teams.find((x) => x.id === teamId) ?? lts.teams[0];
  if (!t) return [];
  const groups = new Map<string, TeamStatGroup>();
  for (const c of lts.columns) {
    const cell = t.values[c.key]!;
    const g = groups.get(c.cat) ?? { key: c.cat, label: c.cat.replace(/^./, (x) => x.toUpperCase()), stats: [] };
    g.stats.push({ name: c.key, label: c.label, value: cell.v, rank: cell.rank, rankText: `${cell.rank}${[, 'st', 'nd', 'rd'][cell.rank!] ?? 'th'}` });
    groups.set(c.cat, g);
  }
  return [...groups.values()];
}

export function mockRatings(leagueId: string): EloTable {
  const pool = teamsFor(leagueId);
  const ratings = pool.map((t) => ({ team: t[0], rating: 1380 + (hash(`elo:${t[1]}`) % 280) })).sort((a, b) => b.rating - a.rating).map((x, i) => ({ ...x, rank: i + 1 }));
  return { league: leagueId, shipped: leagueId === 'nba' || leagueId === 'nfl', use: 'rank', est: true, method: 'Elo rating (K 20, home edge 65), fitted on past results', caveat: 'Rating and rank only: in testing the betting line beat it, so it is not turned into a win percentage.', ratings };
}

/** a handful of finished matches in the shape Cricsheet's recent zip gives (the demo has no network): fictional teams, no real players */
export function mockCricket(): OpenAnswer<CricketMatch[]> {
  const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
  const teams: [string, string][] = [['Harbour Kings', 'Desert Falcons'], ['Northern Lions', 'Coastal Sharks'], ['Valley Tigers', 'Ridge Riders'], ['Capital Chargers', 'Island Eagles'], ['Lakeside Stags', 'Metro Mavericks'], ['Summit Royals', 'Bayside Bulls']];
  const data: CricketMatch[] = teams.map(([a, b], i) => {
    const t20 = i % 3 !== 2;
    const r1 = t20 ? 148 + i * 9 : 262 + i * 6, r2 = r1 + (i % 2 ? 7 : -12);
    const o1 = t20 ? '20.0' : '50.0', o2 = i % 2 ? (t20 ? '19.2' : '49.1') : (t20 ? '20.0' : '50.0');
    const balls = (o: string) => { const [x, y] = o.split('.').map(Number); return x! * 6 + (y ?? 0); };
    const win = r2 > r1 ? b : a;
    return {
      id: `m${i}`, date: day(i + 1), type: t20 ? 'T20' : 'ODI', teams: [a, b], venue: ['Harbour Oval', 'Falcon Park', 'North Ground', 'Shark Bay', 'Tiger Park', 'Ridge Stadium'][i], event: t20 ? 'Demo T20 League' : 'Demo One-Day Cup',
      winner: win, margin: win === b ? `${10 - (i % 4)} wickets` : `${12 + i} runs`, playerOfMatch: ['A. Rahman', 'J. Ferreira', 'M. Okafor', 'T. Lindqvist', 'S. Whitfield', 'D. Osei'][i],
      innings: [{ team: a, runs: r1, wickets: 6 + (i % 3), balls: balls(o1), overs: o1 }, { team: b, runs: r2, wickets: 4 + (i % 4), balls: balls(o2), overs: o2 }],
    };
  });
  return { kind: 'cricket-recent', available: true, source: 'cricsheet', credit: 'Ball-by-ball cricket data from Cricsheet (ODC-By)', asOf: Date.now(), data };
}
