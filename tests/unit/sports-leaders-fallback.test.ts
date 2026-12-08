// R2 (sports audit, Dec 2026): College Football had no Leaders tab. ESPN's byathlete feed answers every college-football stat with "-", so the
// boards came back empty; the season leaders feed (site v3) has them. Real feed, trimmed, 7 Dec 2026.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalizeSiteLeaders } from '../../server/src/sports/espn';
import { leaderDefs, leagueById } from '../../shared/sports';

const j = JSON.parse(readFileSync(new URL('../fixtures/espn2/cfb-leaders-2026-12-07.json', import.meta.url), 'utf8'));

describe('college football leaders from the season leaders feed', () => {
  const boards = normalizeSiteLeaders(j, leaderDefs(leagueById('college-football')!));
  it('passing, rushing, receiving, sacks and tackles boards; no invented touchdowns board (the feed has none by that name)', () => {
    expect(boards.map((b) => b.label)).toEqual(['Passing yards', 'Rushing yards', 'Receiving yards', 'Sacks', 'Tackles']);
  });
  it('rows carry the real name, value, team and photo', () => {
    expect(boards[0]!.rows[0]).toMatchObject({ rank: 1, name: 'Darian Mensah', value: '3970', team: 'MIA', athleteId: '5121169' });
    expect(boards[0]!.rows[0]!.headshot).toMatch(/headshots\/college-football\/players\/full\/5121169/);
    expect(boards.every((b) => b.rows.length === 5)).toBe(true);
  });
  it('an empty feed gives no boards', () => expect(normalizeSiteLeaders({}, leaderDefs(leagueById('college-football')!))).toEqual([]));
});
