// Playoff picture from the seeds ESPN lists in the standings (NFL: seven seeds per conference; NBA: six seeds plus the play-in for 7 to 10).
// The cut line is a count, not a prediction: "games behind the last seed" is plain arithmetic on wins and losses. Unit tested in tests/unit/b4-playoff.test.ts.
import type { StandingGroup, StandingRow } from './sports';

export interface PlayoffFormat { seeds: number; /** seeds below the line that are still alive (NBA play-in) */ extra: number; extraLabel?: string; byeSeeds: number; label: string }
export const PLAYOFF_FORMAT: Record<string, PlayoffFormat> = {
  nfl: { seeds: 7, extra: 0, byeSeeds: 1, label: 'Seven teams per conference make it; the top seed has a bye' },
  nba: { seeds: 6, extra: 4, extraLabel: 'Play-in', byeSeeds: 0, label: 'Top six go straight in; seeds 7 to 10 play in' },
};

const n = (s: string | undefined): number => { const v = parseFloat(s ?? ''); return Number.isFinite(v) ? v : 0; };

export interface PicRow { row: StandingRow; seed: number; /** wins - losses based games behind the last direct seed (0 for a team at or above the line) */ gb: number; zone: 'bye' | 'in' | 'extra' | 'out' }
export interface PicGroup { name: string; rows: PicRow[]; cutAfter: number }

/** games behind a reference team: ((refW - w) + (l - refL)) / 2 */
export const gamesBehind = (w: number, l: number, refW: number, refL: number): number => ((refW - w) + (l - refL)) / 2;

/** seeded rows of every conference (a group needs at least `seeds` rows with a seed), nearest-the-line rows first below the cut */
export function playoffPicture(groups: StandingGroup[], leagueId: string, below = 3): PicGroup[] {
  const f = PLAYOFF_FORMAT[leagueId];
  if (!f) return [];
  const out: PicGroup[] = [];
  for (const g of groups) {
    const seeded = g.rows.filter((r) => (r.seed ?? 0) > 0).sort((a, b) => a.seed! - b.seed!);
    if (seeded.length < f.seeds) continue;
    const last = seeded[f.seeds - 1]!;
    const lw = n(last.values.wins), ll = n(last.values.losses);
    const keep = seeded.slice(0, f.seeds + Math.max(f.extra, below));
    out.push({
      name: g.name,
      cutAfter: f.seeds,
      rows: keep.map((row, i) => {
        const seed = row.seed!;
        const gb = seed <= f.seeds ? 0 : Math.max(0, gamesBehind(n(row.values.wins), n(row.values.losses), lw, ll));
        const zone = seed <= f.byeSeeds ? 'bye' : seed <= f.seeds ? 'in' : seed <= f.seeds + f.extra ? 'extra' : 'out';
        void i;
        return { row, seed, gb, zone };
      }),
    });
  }
  return out;
}
