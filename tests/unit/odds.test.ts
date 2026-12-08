import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ago, favourite, fmtLine, fmtMoney, fromMoneylines, gateMarket, isStale, oddsVisible, pct, STALE_MS } from '../../shared/odds';
import { americanToDecimal, devig, impliedFromDecimal } from '../../shared/odds-math';
import { parseEspnOdds, parseEspnWinProb } from '../../server/src/sports/odds';
import { matchupFrom } from '../../server/src/sports/espn';
import { probFromMoneylines } from '../../shared/sports';

describe('American to decimal, implied probability, de-vig', () => {
  it('converts prices', () => {
    expect(americanToDecimal(125)).toBeCloseTo(2.25, 6);
    expect(americanToDecimal(-145)).toBeCloseTo(1.68966, 4);
    expect(americanToDecimal(100)).toBe(2);
    expect(americanToDecimal(-100)).toBe(2);
    expect(americanToDecimal(0)).toBeUndefined();
    expect(americanToDecimal(50)).toBeUndefined();
    expect(americanToDecimal(NaN)).toBeUndefined();
  });
  it('implied probability is the inverse of the decimal price', () => {
    expect(impliedFromDecimal(2)).toBe(0.5);
    expect(impliedFromDecimal(americanToDecimal(-145)!)).toBeCloseTo(0.5918, 3);
  });
  it('multiplicative de-vig sums to 1 and reports the margin', () => {
    const d = devig([0.5918, 0.4444])!;
    expect(d.fair[0]! + d.fair[1]!).toBeCloseTo(1, 12);
    expect(d.margin).toBeCloseTo(0.0362, 3);
    expect(d.fair[0]).toBeCloseTo(0.5710, 3);
    // a fair market has no margin and is unchanged
    expect(devig([0.5, 0.5])).toMatchObject({ fair: [0.5, 0.5], margin: 0 });
    expect(devig([])).toBeUndefined();
    expect(devig([0.5, 0])).toBeUndefined();
    expect(devig([0.5, NaN])).toBeUndefined();
    // three-way (soccer): three outcomes
    const t = devig([0.5, 0.3, 0.28])!;
    expect(t.fair.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(t.margin).toBeCloseTo(0.08, 12);
  });
  it('two moneylines → prices, implied, fair, vig (home first)', () => {
    const f = fromMoneylines(-145, 125)!;
    expect(f.moneyline).toMatchObject({ home: -145, away: 125 });
    expect(f.fair!.home + f.fair!.away).toBeCloseTo(1, 12);
    expect(f.fair!.home).toBeGreaterThan(f.fair!.away);
    expect(f.implied!.home + f.implied!.away).toBeGreaterThan(1);
    expect(f.vig).toBeGreaterThan(0.03);
    expect(fromMoneylines(0, 125)).toBeUndefined();
    expect(favourite({ fair: f.fair })).toBe('home');
    expect(favourite({ fair: { home: 0.5, away: 0.5 } })).toBeUndefined();
  });
  it('formats', () => {
    expect(pct(0.584)).toBe('58%');
    expect(pct(1)).toBe('99%');
    expect(pct(0)).toBe('1%');
    expect(fmtMoney(125)).toBe('+125');
    expect(fmtMoney(-145)).toBe('-145');
    expect(fmtLine(-3.5)).toBe('-3.5');
    expect(fmtLine(3.5)).toBe('+3.5');
    expect(fmtLine(0)).toBe('PK');
  });
});

describe('stale indicator', () => {
  it('is stale after 15 minutes', () => {
    const now = 10_000_000;
    expect(isStale(now - 60_000, now)).toBe(false);
    expect(isStale(now - STALE_MS - 1, now)).toBe(true);
    expect(isStale(now - 5000, now, 1000)).toBe(true);
    expect(ago(now - 20_000, now)).toBe('just now');
    expect(ago(now - 12 * 60_000, now)).toBe('12 min ago');
    expect(ago(now - 3 * 3600_000, now)).toBe('3 h ago');
  });
});

describe('visibility rules', () => {
  it('off by default, separate switches, never kids, never with scores hidden', () => {
    expect(oddsVisible({}, 'odds')).toBe(false);
    expect(oddsVisible({}, 'prob')).toBe(false);
    expect(oddsVisible({ oddsOn: true }, 'odds')).toBe(true);
    expect(oddsVisible({ oddsOn: true }, 'prob')).toBe(false);
    expect(oddsVisible({ probOn: true }, 'prob')).toBe(true);
    expect(oddsVisible({ probOn: true }, 'odds')).toBe(false);
    expect(oddsVisible({ oddsOn: true, probOn: true, kids: true }, 'odds')).toBe(false);
    expect(oddsVisible({ oddsOn: true, probOn: true, kids: true }, 'prob')).toBe(false);
    expect(oddsVisible({ oddsOn: true, probOn: true, hideScores: true }, 'odds')).toBe(false);
    expect(oddsVisible({ oddsOn: true, probOn: true, hideScores: true }, 'prob')).toBe(false);
  });
  const detail = { odds: { asOf: 1 }, winProbSeries: { points: [0.5] }, winProb: [0.5], winProbMarks: [1], matchup: { prob: { source: 'projection' }, odds: { line: 'x' }, form: { away: ['W'], home: ['L'] } }, name: 'keep' };
  it('gateMarket strips every market field unless asked, keeping the rest', () => {
    const none = gateMarket(detail, { odds: false, prob: false }) as Record<string, unknown>;
    for (const k of ['odds', 'winProbSeries', 'winProb', 'winProbMarks']) expect(none[k]).toBeUndefined();
    expect(none.matchup).toEqual({ form: { away: ['W'], home: ['L'] } });
    expect(none.name).toBe('keep');
    const oddsOnly = gateMarket(detail, { odds: true, prob: false }) as typeof detail;
    expect(oddsOnly.odds).toBeDefined(); expect(oddsOnly.winProb).toBeUndefined(); expect(oddsOnly.matchup.odds).toBeDefined(); expect((oddsOnly.matchup as Record<string, unknown>).prob).toBeUndefined();
    const probOnly = gateMarket(detail, { odds: false, prob: true }) as typeof detail;
    expect(probOnly.odds).toBeUndefined(); expect(probOnly.winProb).toBeDefined();
    // a matchup chance derived from the betting line is odds data: it needs the odds switch even when win probability is on
    const derived = gateMarket({ matchup: { prob: { source: 'odds' } } }, { odds: false, prob: true }) as { matchup: Record<string, unknown> };
    expect(derived.matchup.prob).toBeUndefined();
    expect(detail.odds).toBeDefined(); // input untouched
  });
});

describe('ESPN adapter', () => {
  const sides = { away: 'GSB', home: 'CHI' };
  const NOW = 1_800_000_000_000;
  const pick = {
    provider: { id: '58', name: 'ESPN BET', priority: 1 },
    details: 'CHI -3.5', spread: -3.5, overUnder: 224.5,
    link: { href: 'https://sportsbook.example/bet/123', text: 'Bet now', isExternal: true },
    awayTeamOdds: { favorite: false, moneyLine: 125, spreadOdds: -110, team: { id: '1', links: [{ href: 'https://book.example/x' }] } },
    homeTeamOdds: { favorite: true, moneyLine: -145, spreadOdds: -110 },
  };
  it('builds a normalised GameOdds and strips every link', () => {
    const o = parseEspnOdds({ pickcenter: [pick] }, sides, NOW)!;
    expect(o.provider).toBe('ESPN BET');
    expect(o.asOf).toBe(NOW);
    expect(o.spread).toEqual({ line: -3.5, homePrice: 1.91, awayPrice: 1.91 });
    expect(o.total).toEqual({ line: 224.5 });
    expect(o.moneyline).toMatchObject({ home: -145, away: 125 });
    expect(o.fair!.home + o.fair!.away).toBeCloseTo(1, 12);
    expect(o.vig).toBeGreaterThan(0.03);
    const json = JSON.stringify(o);
    expect(json).not.toMatch(/https?:|href|link|bet\/|sportsbook|book\.example/i);
  });
  it('drops a bare spread that is really a moneyline (NHL: -166), keeps real handicaps', () => {
    const o = parseEspnOdds({ pickcenter: [{ spread: -166, overUnder: 6.5, homeTeamOdds: { moneyLine: -166 }, awayTeamOdds: { moneyLine: 140 } }] }, sides, NOW)!;
    expect(o.spread).toBeUndefined();
    expect(o.total!.line).toBe(6.5);
    expect(parseEspnOdds({ pickcenter: [{ spread: -1.5, overUnder: 6.5 }] }, sides, NOW)!.spread!.line).toBe(-1.5);
    expect(parseEspnOdds({ pickcenter: [{ spread: -52.5, overUnder: 70 }] }, sides, NOW)!.spread!.line).toBe(-52.5);
  });
  it('reads the spread from the team named in the details, not the bare number', () => {
    expect(parseEspnOdds({ pickcenter: [{ details: 'GSB -2.5', spread: -2.5, overUnder: 200 }] }, sides, NOW)!.spread!.line).toBe(2.5);
    expect(parseEspnOdds({ pickcenter: [{ details: 'EVEN', overUnder: 200 }] }, sides, NOW)!.spread!.line).toBe(0);
    expect(parseEspnOdds({ pickcenter: [{ details: 'CHI -3.5', spread: 99 }] }, sides, NOW)!.spread!.line).toBe(-3.5);
  });
  it('understands the newer shape with a current moneyline and an opening line', () => {
    const o = parseEspnOdds({ pickcenter: [{ provider: { name: 'X' }, details: 'CHI -3.5', overUnder: 224.5, pointSpread: { home: { open: { line: '-2.5' } } }, total: { over: { open: { line: 'o223.5' } } }, awayTeamOdds: { current: { moneyLine: { american: '+125' } } }, homeTeamOdds: { current: { moneyLine: { american: '-145' } } } }] }, sides, NOW)!;
    expect(o.moneyline).toMatchObject({ home: -145, away: 125 });
    expect(o.movement).toEqual({ spread: { open: -2.5, now: -3.5 }, total: { open: 223.5, now: 224.5 } });
  });
  it('returns nothing when the feed has no market, and tolerates junk', () => {
    expect(parseEspnOdds({}, sides, NOW)).toBeUndefined();
    expect(parseEspnOdds({ pickcenter: [] }, sides, NOW)).toBeUndefined();
    expect(parseEspnOdds({ pickcenter: [{ provider: { name: 'X' } }] }, sides, NOW)).toBeUndefined();
    expect(parseEspnOdds({ pickcenter: [{ details: 'nonsense', overUnder: 'abc', awayTeamOdds: { moneyLine: 'x' }, homeTeamOdds: { moneyLine: 5 } }] }, sides, NOW)).toBeUndefined();
  });
  it('predictor before the game, the live line during it', () => {
    const pre = parseEspnWinProb({ predictor: { homeTeam: { gameProjection: '58.3' }, awayTeam: { gameProjection: '41.7' } } }, 'pre', NOW)!;
    expect(pre.source).toBe('predictor');
    expect(pre.predictor!.home).toBeCloseTo(0.583, 3);
    expect(pre.predictor!.home + pre.predictor!.away).toBeCloseTo(1, 12);
    const live = parseEspnWinProb({ winprobability: [0.5, 0.52, 0.6, 0.7, 0.8].map((homeWinPercentage) => ({ homeWinPercentage })), predictor: { homeTeam: { gameProjection: '60' }, awayTeam: { gameProjection: '40' } } }, 'in', NOW)!;
    expect(live.source).toBe('live');
    expect(live.points).toHaveLength(5);
    expect(live.predictor!.home).toBeCloseTo(0.6, 6);
    // pre-game ignores a winprobability array (there is no game yet)
    expect(parseEspnWinProb({ winprobability: [1, 2, 3, 4].map((homeWinPercentage) => ({ homeWinPercentage })) }, 'pre', NOW)).toBeUndefined();
    expect(parseEspnWinProb({}, 'in', NOW)).toBeUndefined();
  });
});

describe('real ESPN summary (NBA fixture)', () => {
  it('normalizeSummary carries a clean GameOdds and a win-probability series; the route gate removes both', async () => {
    const { readFileSync } = await import('node:fs');
    const { normalizeSummary } = await import('../../server/src/sports/espn');
    const { leagueById } = await import('../../shared/sports');
    const j = JSON.parse(readFileSync(new URL('../fixtures/espn/sum_nba_final.json', import.meta.url), 'utf8'));
    const d = normalizeSummary(j, leagueById('nba')!);
    expect(d.odds).toBeDefined();
    expect(d.odds!.provider).toBe('DraftKings');
    expect(d.odds!.total!.line).toBe(221.5);
    expect(d.odds!.moneyline).toMatchObject({ home: 230, away: -285 });
    expect(d.odds!.spread!.line).toBe(6.5); // BOS (away) gives 6.5, so the home side takes +6.5
    expect(d.odds!.total!.overPrice).toBeCloseTo(1.89, 2);
    expect(d.odds!.fair!.away).toBeGreaterThan(0.7);
    const json = JSON.stringify(d.odds);
    expect(json).not.toMatch(/https?:|href|draftkings\.com|gateway|Bet/i);
    expect(d.winProbSeries?.points.length).toBeGreaterThan(3);
    const off = gateMarket(d, { odds: false, prob: false });
    expect(off.odds).toBeUndefined();
    expect(off.winProbSeries).toBeUndefined();
    expect(off.winProb).toBeUndefined();
    expect(JSON.stringify(off)).not.toMatch(/draftkings|moneyLine|"odds"/i);
  });
});

describe('no betting nudges in what the page renders', () => {
  it('the market strip source has no betting calls to action, links or sportsbook names in its strings', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../web/src/pages/gameParts.tsx', import.meta.url), 'utf8');
    const a = src.indexOf('export function MarketStrip'), b = src.indexOf('export function MatchupPanel');
    const body = src.slice(a, b).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(body).not.toMatch(/<a[\s>]|href=|window\.open|target="_blank"/);
    expect(body).not.toMatch(/\b(bet now|place a bet|wager|parlay|sportsbook|best bet|sure thing|lock of the|free pick|sign up|bonus)\b/i);
    expect(body).toMatch(/Informational only/);
  });
});

const NOW = 1_800_000_000_000;
describe('soccer three-way markets (real DraftKings payload via ESPN, EPL 2026-11-04)', () => {
  const three = JSON.parse(readFileSync(new URL('../fixtures/espn/odds_epl_3way.json', import.meta.url), 'utf8'));
  const noDraw = JSON.parse(readFileSync(new URL('../fixtures/espn/odds_epl_nodraw.json', import.meta.url), 'utf8'));
  it('de-vigs home / draw / away with Shin and sums to 1', () => {
    const o = parseEspnOdds(three, three.sides, NOW, true)!;
    expect(o.moneyline).toMatchObject({ home: -140, draw: 300, away: 360 });
    expect(o.fairMethod).toBe('shin');
    expect(o.fair!.home + o.fair!.draw! + o.fair!.away).toBeCloseTo(1, 9);
    expect(o.implied!.home + o.implied!.draw! + o.implied!.away).toBeCloseTo(1 + o.vig!, 9);
    expect(o.vig!).toBeGreaterThan(0.02);
    expect(o.vig!).toBeLessThan(0.08);
    // the old two-way line would have shown the home side well above the three-way number
    const two = fromMoneylines(-140, 360)!;
    expect(two.fair!.home - o.fair!.home).toBeGreaterThan(0.05);
    expect(favourite({ fair: o.fair })).toBe('home');
  });
  it('a soccer market without a draw price gets NO fair numbers (raw implied only, partial)', () => {
    const o = parseEspnOdds(noDraw, noDraw.sides, NOW, true)!;
    expect(o.partial).toBe(true);
    expect(o.fair).toBeUndefined();
    expect(o.vig).toBeUndefined();
    expect(o.fairMethod).toBeUndefined();
    expect(o.implied!.home).toBeGreaterThan(0);
  });
  it('a two-way sport is unchanged (multiplicative)', () => {
    const o = parseEspnOdds(noDraw, noDraw.sides, NOW, false)!;
    expect(o.fairMethod).toBe('multiplicative');
    expect(o.fair!.home + o.fair!.away).toBeCloseTo(1, 12);
    expect(o.partial).toBeUndefined();
  });
  it('the legacy matchup chance follows the same rule', () => {
    const ids = new Map<string, 'away' | 'home'>();
    const m = matchupFrom(three, ids, true)!;
    expect(m.odds!.mlDraw).toBe(300);
    expect(m.prob!.draw).toBeGreaterThan(0.15);
    expect(m.prob!.home + m.prob!.away + m.prob!.draw!).toBeCloseTo(1, 9);
    expect(matchupFrom(noDraw, ids, true)!.prob).toBeUndefined();
    expect(matchupFrom(noDraw, ids, false)!.prob).toBeDefined();
  });
  it('probFromMoneylines: three-way needs the draw, two-way does not', () => {
    expect(probFromMoneylines(360, -140, undefined, true)).toBeUndefined();
    expect(probFromMoneylines(360, -140)!.home).toBeGreaterThan(probFromMoneylines(360, -140, 300, true)!.home);
  });
});
