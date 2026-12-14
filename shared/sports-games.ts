// Sports v2 league page, Games tab (14 Dec 2026): every game of a league over a window of days in ONE list, oldest at the top, in the
// order they start: what was played (and recorded) above, what is on now, what comes next below. Grouped by the viewer's own day (not
// the scoreboard's date: a board is a US-evening day, so its late games fall on the next day here). Pure: the page hands in the boards,
// the DVR and the clock.
import type { Recording, RecordingsData, Timer } from './types';
import type { League, SportGame } from './sports';

/** the days around today a Games list loads: weekly sports (football) look further each way so a few game days show */
export function gamesWindow(league: Pick<League, 'sport'>): { back: number; ahead: number } {
  return league.sport === 'football' ? { back: 7, ahead: 7 } : { back: 3, ahead: 5 };
}

/** what the DVR holds for a game: a finished or running recording, or one set for later */
export type GameRec = { kind: 'rec'; rec: Recording } | { kind: 'timer'; timer: Timer };

export interface GameRow {
  g: SportGame;
  rec?: GameRec;
  /** the day of the board the game came from (the league's own day, which an event page is opened with: not always the viewer's local day) */
  board?: string;
}

export interface GameDay {
  /** the viewer's local day, YYYY-MM-DD */
  key: string;
  /** "Today", "Tomorrow", "Yesterday", else "Sat 13" */
  label: string;
  /** days from today (negative: past) */
  offset: number;
  rows: GameRow[];
}

export interface GameList {
  days: GameDay[];
  /** the game the list opens on: the first live one, else the next to start, else the last played */
  nowId?: string;
  /** games before it (the hint above the list) and how many of them were recorded */
  earlier: number;
  earlierRecorded: number;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** a local day key */
export const localDay = (t: number | Date): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayOffset = (key: string, now: number): number => Math.round((Date.parse(`${key}T12:00:00`) - Date.parse(`${localDay(now)}T12:00:00`)) / 86_400_000);
export function dayLabel(key: string, now: number): string {
  const off = dayOffset(key, now);
  if (off === 0) return 'Today';
  if (off === 1) return 'Tomorrow';
  if (off === -1) return 'Yesterday';
  const d = new Date(`${key}T12:00:00`);
  return `${WD[d.getDay()]} ${d.getDate()}`;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** a side is named in a recording's title: its full name, or its nickname (the last word, "Celtics") when that is a real word */
const named = (text: string, name: string | undefined): boolean => {
  if (!name) return false;
  const n = norm(name);
  if (!n) return false;
  if (` ${text} `.includes(` ${n} `)) return true;
  const last = n.split(' ').pop()!;
  return last.length >= 4 && ` ${text} `.includes(` ${last} `);
};
const sameNet = (broadcast: string | undefined, channelName: string): boolean => {
  if (!broadcast) return false;
  const c = norm(channelName).replace(/ /g, '');
  return broadcast.split(/,|\/| and |&/).map((x) => norm(x).replace(/ /g, '')).some((b) => b.length >= 3 && (c === b || c.startsWith(b)));
};
/**
 * the recording / timer of a game: its airing covers the game's start (from 30 min before to 15 min after), and its title names the game:
 * both sides, or one side on the game's own network (a guide lists "NBA Basketball" with "Celtics at Knicks" as the episode). A field
 * event (a race, a card) is matched by its own name.
 */
export function matchesGame(g: SportGame, a: { title: string; episode?: string; channelName: string; start: string; end: string }): boolean {
  const s = Date.parse(g.start);
  const as = Date.parse(a.start);
  const ae = Date.parse(a.end);
  if (!(as <= s + 15 * 60_000 && ae >= s - 30 * 60_000 && as >= s - 30 * 60_000)) return false;
  const text = norm(`${a.title} ${a.episode ?? ''}`);
  if (g.sides) {
    const hits = g.sides.filter((x) => named(text, x.name)).length;
    return hits === 2 || (hits === 1 && sameNet(g.broadcast, a.channelName));
  }
  const n = norm(g.name);
  return !!n && ` ${text} `.includes(` ${n} `);
}

export function recForGame(g: SportGame, dvr: RecordingsData | undefined): GameRec | undefined {
  if (!dvr) return undefined;
  const rec = dvr.recordings.find((r) => r.status !== 'failed' && matchesGame(g, r));
  if (rec) return { kind: 'rec', rec };
  const timer = dvr.scheduled.find((t) => matchesGame(g, t));
  return timer ? { kind: 'timer', timer } : undefined;
}

/**
 * one list from the boards of the window: each game once (the fresher board wins: pass today's last), in start order, grouped by local day.
 * Days without a game are left out. `boardDays[i]` is the day boards[i] was asked for (kept on its rows).
 */
export function buildGameList(boards: (readonly SportGame[] | undefined)[], dvr: RecordingsData | undefined, now: number, boardDays: (string | undefined)[] = []): GameList {
  const byId = new Map<string, SportGame>();
  const from = new Map<string, string | undefined>();
  boards.forEach((b, i) => { for (const g of b ?? []) { byId.set(g.id, g); from.set(g.id, boardDays[i]); } });
  const games = [...byId.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id));
  const days: GameDay[] = [];
  for (const g of games) {
    const key = localDay(Date.parse(g.start));
    let d = days[days.length - 1];
    if (!d || d.key !== key) days.push((d = { key, label: dayLabel(key, now), offset: dayOffset(key, now), rows: [] }));
    const board = from.get(g.id);
    d.rows.push(board ? { g, rec: recForGame(g, dvr), board } : { g, rec: recForGame(g, dvr) });
  }
  const flat = days.flatMap((d) => d.rows);
  const at = flat.findIndex((r) => r.g.state === 'in') >= 0 ? flat.findIndex((r) => r.g.state === 'in') : flat.findIndex((r) => r.g.state === 'pre');
  const nowIx = at >= 0 ? at : flat.length - 1;
  const before = nowIx >= 0 ? flat.slice(0, nowIx) : [];
  return { days, nowId: flat[nowIx]?.g.id, earlier: before.length, earlierRecorded: before.filter((r) => r.rec?.kind === 'rec').length };
}
