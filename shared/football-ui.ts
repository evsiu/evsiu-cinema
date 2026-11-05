// Football helpers for the game page (batch 4): drive efficiency from the drives, passing / rushing / receiving / defence leaders from the box score,
// the scoring summary by quarter, and field-position words. Counts and sums of what the feed gave: no model, no estimate.
// Unit tested in tests/unit/b4-football-ui.test.ts.
import type { BoxGroup, BoxRow, Drive, SportSide, TimelineItem } from './sports';

/** a position on the 0..100 field (yards from the team's own goal line) in words: "own 31", "opp 38", "midfield" */
export function fieldWord(yardsFromOwnGoal: number): string {
  const y = Math.round(yardsFromOwnGoal);
  if (y === 50) return 'midfield';
  return y < 50 ? `own ${y}` : `opp ${100 - y}`;
}

export interface DriveStats {
  drives: number;
  plays: number;
  yards: number;
  scoring: number;
  /** scoring drives as a share of all drives (0..1) */
  scoringRate: number;
  /** three plays or fewer and a punt */
  threeAndOut: number;
  turnovers: number;
  /** average starting spot, yards from the team's own goal line */
  avgStart: number | undefined;
  yardsPerDrive: number | undefined;
  playsPerDrive: number | undefined;
}

export function driveStats(drives: Drive[], side: 'away' | 'home'): DriveStats {
  const mine = drives.filter((d) => d.side === side);
  const sum = (f: (d: Drive) => number) => mine.reduce((a, d) => a + f(d), 0);
  const plays = sum((d) => d.plays ?? 0);
  const yards = sum((d) => d.yards ?? 0);
  const scoring = mine.filter((d) => d.scoring).length;
  const n = mine.length;
  return {
    drives: n, plays, yards, scoring,
    scoringRate: n ? scoring / n : 0,
    threeAndOut: mine.filter((d) => d.kind === 'punt' && (d.plays ?? 99) <= 3).length,
    turnovers: mine.filter((d) => d.kind === 'turnover').length,
    avgStart: n ? sum((d) => d.start) / n : undefined,
    yardsPerDrive: n ? yards / n : undefined,
    playsPerDrive: n ? plays / n : undefined,
  };
}

export interface EffRow { label: string; away: string; home: string; af: number; hf: number; lead?: 'away' | 'home' }
/** the rows of the drive-efficiency bars: each is a plain figure with bar lengths relative to the larger of the two */
export function driveRows(a: DriveStats, h: DriveStats): EffRow[] {
  const row = (label: string, x: number | undefined, y: number | undefined, fmt: (n: number) => string, lowerBetter = false): EffRow | undefined => {
    if (x === undefined || y === undefined) return undefined;
    const m = Math.max(x, y, 0.0001);
    const lead = x === y ? undefined : (x < y) === lowerBetter ? 'away' : 'home';
    return { label, away: fmt(x), home: fmt(y), af: x / m, hf: y / m, ...(lead ? { lead } : {}) };
  };
  const one = (n: number) => n.toFixed(1);
  const pc = (n: number) => `${Math.round(n * 100)}%`;
  const int = (n: number) => String(Math.round(n));
  return [
    row('Drives', a.drives, h.drives, int),
    row('Scoring drives', a.scoringRate, h.scoringRate, pc),
    row('Yards per drive', a.yardsPerDrive, h.yardsPerDrive, one),
    row('Plays per drive', a.playsPerDrive, h.playsPerDrive, one),
    row('Three-and-outs', a.threeAndOut, h.threeAndOut, int, true),
    row('Turnovers', a.turnovers, h.turnovers, int, true),
  ].filter((r): r is EffRow => !!r);
}

// ---------- leaders from the box score ----------
export interface FbLeader { athleteId?: string; name: string; pos?: string; headshot?: string; line: string; key: number }
export interface FbLeaderSet { key: 'passing' | 'rushing' | 'receiving' | 'defense'; label: string; away: FbLeader[]; home: FbLeader[] }

const col = (g: BoxGroup, name: string): number => g.columns.findIndex((c) => c.toUpperCase() === name);
const numOf = (s: string | undefined): number => { const n = parseFloat((s ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };

const SPEC: Record<FbLeaderSet['key'], { match: RegExp; /* tested against the feed's group name, then the label */ sort: string; top: number; line: (g: BoxGroup, r: BoxRow) => string }> = {
  passing: { match: /passing$/i, sort: 'YDS', top: 1, line: (g, r) => [pick(g, r, 'C/ATT', (v) => `${v} comp`), pick(g, r, 'YDS', (v) => `${v} yds`), pick(g, r, 'TD', (v) => `${v} TD`), pick(g, r, 'INT', (v) => `${v} INT`)].filter(Boolean).join(' · ') },
  rushing: { match: /rushing$/i, sort: 'YDS', top: 2, line: (g, r) => [pick(g, r, 'CAR', (v) => `${v} car`), pick(g, r, 'YDS', (v) => `${v} yds`), pick(g, r, 'TD', (v) => `${v} TD`)].filter(Boolean).join(' · ') },
  receiving: { match: /receiving$/i, sort: 'YDS', top: 2, line: (g, r) => [pick(g, r, 'REC', (v) => `${v} rec`), pick(g, r, 'YDS', (v) => `${v} yds`), pick(g, r, 'TD', (v) => `${v} TD`), pick(g, r, 'TGTS', (v) => `${v} tgt`)].filter(Boolean).join(' · ') },
  defense: { match: /defen(?:sive|se|ce)$/i, sort: 'TOT', top: 1, line: (g, r) => [pick(g, r, 'TOT', (v) => `${v} tkl`), pick(g, r, 'SACKS', (v) => (numOf(v) > 0 ? `${v} sack` : '')), pick(g, r, 'TFL', (v) => (numOf(v) > 0 ? `${v} TFL` : '')), pick(g, r, 'PD', (v) => (numOf(v) > 0 ? `${v} PD` : ''))].filter(Boolean).join(' · ') },
};
function pick(g: BoxGroup, r: BoxRow, name: string, f: (v: string) => string): string {
  const i = col(g, name);
  const v = i >= 0 ? r.values[i] : undefined;
  return v === undefined || v === '' || v === '--' ? '' : f(v);
}
const LABEL: Record<FbLeaderSet['key'], string> = { passing: 'Passing', rushing: 'Rushing', receiving: 'Receiving', defense: 'Defense' };

/** the best player(s) of each side in each category, from the box score groups; a category neither side has is skipped */
export function footballLeaders(box: { team: SportSide; groups: BoxGroup[] }[] | undefined): FbLeaderSet[] {
  if (!box || box.length < 2) return [];
  const out: FbLeaderSet[] = [];
  for (const key of ['passing', 'rushing', 'receiving', 'defense'] as const) {
    const spec = SPEC[key];
    const side = (b: { groups: BoxGroup[] }): FbLeader[] => {
      const g = b.groups.find((x) => spec.match.test((x.key ?? '').trim()) || spec.match.test(x.label.trim()));
      if (!g) return [];
      const i = col(g, spec.sort);
      if (i < 0) return [];
      return g.rows
        .map((r) => ({ r, key: numOf(r.values[i]) }))
        .filter((x) => x.key > 0 || key === 'passing')
        .sort((x, y) => y.key - x.key)
        .slice(0, spec.top)
        .map(({ r, key: k }) => ({ athleteId: r.athleteId, name: r.name, pos: r.pos, headshot: r.headshot, line: spec.line(g, r), key: k }));
    };
    const away = side(box[0]!), home = side(box[1]!);
    if (away.length || home.length) out.push({ key, label: LABEL[key], away, home });
  }
  return out;
}

// ---------- scoring summary ----------
export interface ScoringGroup { period: string; label: string; items: TimelineItem[] }
/** the scoring plays grouped by period, in game order */
export function scoringByPeriod(items: TimelineItem[]): ScoringGroup[] {
  const out: ScoringGroup[] = [];
  for (const t of items) {
    const p = t.period ?? '';
    let g = out.find((x) => x.period === p);
    if (!g) { g = { period: p, label: p ? (Number(p) <= 4 ? `Q${p}` : 'OT') : 'Game', items: [] }; out.push(g); }
    g.items.push(t);
  }
  return out;
}
/** "TD" / "FG" / "SF" / "2PT" for a scoring play: the feed's own abbreviation, else read from the text */
export function scoreWord(t: Pick<TimelineItem, 'kind' | 'text'>): string {
  const k = (t.kind ?? '').toUpperCase();
  if (k === 'TD' || k === 'FG' || k === 'SF' || k === 'XP' || k === '2PT') return k;
  if (/touchdown|\btd\b/i.test(t.text)) return 'TD';
  if (/field goal/i.test(t.text)) return 'FG';
  if (/safety/i.test(t.text)) return 'SF';
  return k || 'SCORE';
}
