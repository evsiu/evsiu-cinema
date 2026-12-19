// Sports v2 league page, Games tab (14 Dec 2026): every game of a league over a window of days in ONE list, oldest at the top, in the
// order they start: what was played (and recorded) above, what is on now, what comes next below. Grouped by the viewer's own day (not
// the scoreboard's date: a board is a US-evening day, so its late games fall on the next day here). Pure: the page hands in the boards,
// the DVR and the clock.
import type { LiveChannel, LiveProgram, Recording, RecordingsData, Timer } from './types';
import { channelForBroadcast, type League, type SportGame } from './sports';

/** the days around today a Games list loads: weekly sports (football) look further each way so a few game days show */
export function gamesWindow(league: Pick<League, 'sport'>): { back: number; ahead: number } {
  return league.sport === 'football' ? { back: 7, ahead: 7 } : { back: 3, ahead: 5 };
}

/** what the DVR holds for a game: a finished or running recording, or one set for later */
export type GameRec = { kind: 'rec'; rec: Recording } | { kind: 'timer'; timer: Timer };

export interface GameRow {
  g: SportGame;
  rec?: GameRec;
  /** every network the feed lists for the game, with the channel of ours that carries it (pass the guide to buildGameList) */
  carriers?: GameCarrier[];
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

/** `programIds`: the game's airings in the guide (gameCarriers): a recording / timer of one of them is the game's whatever it is titled */
export function recForGame(g: SportGame, dvr: RecordingsData | undefined, programIds: readonly string[] = []): GameRec | undefined {
  if (!dvr) return undefined;
  const ids = new Set(programIds);
  const rec = dvr.recordings.find((r) => r.status !== 'failed' && ((!!r.programId && ids.has(r.programId)) || matchesGame(g, r)));
  if (rec) return { kind: 'rec', rec };
  const timer = dvr.scheduled.find((t) => ids.has(t.programId) || matchesGame(g, t));
  return timer ? { kind: 'timer', timer } : undefined;
}

// ---------- where a game airs, and what its open row offers ----------

/** one network a game is on (the feed's list, national first), and the channel of ours carrying it, when one does */
export interface GameCarrier {
  /** the network as the feed names it: "FOX", "YES", "ESPN+" */
  net: string;
  /** whose broadcast: the national one, or a team's own (its home market) */
  market?: 'national' | 'home' | 'away';
  /** our channel that carries it (none: the network is not one of your channels) */
  channel?: { id: string; name: string };
  /** the game's airing on that channel in the guide (what Record schedules; absent past the guide's reach) */
  program?: { id: string; start: string; end: string; timerId?: string };
}

/**
 * the game's airing on a channel: the guide programme that names it (matchesGame: "NBA Basketball" with "Celtics at Knicks"). Only that: a
 * programme that merely fills the slot may be a studio show or another game, and Record must never schedule the wrong thing (no airing, no
 * Record button; the Live guide can still record the slot)
 */
export function airingOn(g: SportGame, c: Pick<LiveChannel, 'name' | 'programs'>): LiveProgram | undefined {
  return (c.programs ?? []).find((p) => matchesGame(g, { title: p.title, episode: p.episode, channelName: c.name, start: p.start, end: p.end }));
}

/** every network the feed lists for a game, each with the channel of ours that carries it (by name) and the airing there */
export function gameCarriers(g: SportGame, guide: readonly LiveChannel[] | undefined): GameCarrier[] {
  const listed: { net: string; market?: string }[] = g.broadcasts?.length
    ? g.broadcasts.flatMap((b) => b.names.map((net) => ({ net, market: b.market })))
    : (g.broadcast ?? '').split(/,|\//).map((x) => ({ net: x.trim() })).filter((x) => x.net);
  const out: GameCarrier[] = [];
  for (const x of listed) {
    if (out.some((o) => o.net.toLowerCase() === x.net.toLowerCase())) continue;
    let ch = guide?.length ? channelForBroadcast(x.net, guide as LiveChannel[]) : undefined;
    // a streaming service ("ESPN+", "Paramount+") is not the channel it is named after
    if (ch && /\+|\bplus\b/i.test(x.net) && !/\+|\bplus\b/i.test(ch.name)) ch = undefined;
    // (a channel once: the first network that lands on it keeps it)
    if (ch && out.some((o) => o.channel?.id === ch!.id)) ch = undefined;
    const p = ch ? airingOn(g, ch) : undefined;
    const market = x.market === 'national' || x.market === 'home' || x.market === 'away' ? x.market : undefined;
    out.push({
      net: x.net,
      ...(market ? { market } : {}),
      ...(ch ? { channel: { id: ch.id, name: ch.name } } : {}),
      ...(p ? { program: { id: p.id, start: p.start, end: p.end, ...(p.timerId ? { timerId: p.timerId } : {}) } } : {}),
    });
  }
  return out;
}

const nickOf = (name: string) => {
  const w = name.trim().split(/\s+/);
  const last = w[w.length - 1] ?? name;
  return w.length > 1 && last.length >= 4 ? last : name;
};
/** a team's own broadcast is named for the team ("Nets broadcast"), a national one for its network ("on FOX") */
export function carrierLabel(g: SportGame, c: GameCarrier): string {
  const side = c.market === 'home' ? g.sides?.[1] : c.market === 'away' ? g.sides?.[0] : undefined;
  return side ? `${nickOf(side.name)} broadcast` : `on ${c.channel?.name ?? c.net}`;
}

/** what an open row offers, in order (the first is what OK does at once) */
export type GameAction =
  /** tune to our channel carrying it, live */
  | { kind: 'watch'; label: string; sub?: string; channelId: string }
  /** the recording in progress, from the start */
  | { kind: 'from-start'; recId: string }
  /** the finished recording */
  | { kind: 'play'; recId: string }
  | { kind: 'record'; programId: string; sub?: string }
  /** cancel a scheduled recording, or stop one that is running */
  | { kind: 'cancel'; timerId: string; stop: boolean }
  /** a finished game with no recording: the full replay (WatchReplay, shown when replays are set up) */
  | { kind: 'replay' }
  /** scores are hidden: show this game's */
  | { kind: 'reveal' }
  /** the game / event page */
  | { kind: 'details'; label: string };

export function gameActions(g: SportGame, o: { carriers: readonly GameCarrier[]; rec?: GameRec; dvr?: RecordingsData; canRecord: boolean; hidden: boolean; now: number; sport?: string }): { actions: GameAction[]; note?: string } {
  const ours = o.carriers.filter((c) => c.channel);
  const others = o.carriers.filter((c) => !c.channel);
  const r = o.rec;
  const completed = r?.kind === 'rec' && r.rec.status === 'completed' ? r.rec : undefined;
  const running = r?.kind === 'rec' && r.rec.status === 'recording' ? r.rec : undefined;
  const timer = r?.kind === 'timer' ? r.timer : undefined;
  // the timer behind a running recording (what Stop acts on): the DVR's, else the one the guide marks on the airing
  const stopId = timer?.status === 'recording' ? timer.id : running ? (o.dvr?.scheduled.find((t) => t.programId === running.programId)?.id ?? ours.find((c) => c.program?.id === running.programId)?.program?.timerId) : undefined;
  const actions: GameAction[] = [];
  const soon = g.state === 'pre' && Date.parse(g.start) - o.now < 15 * 60_000;
  if (g.state === 'in' || soon) {
    for (const c of ours) actions.push({ kind: 'watch', label: `Watch ${carrierLabel(g, c)}`, ...(c.market === 'home' || c.market === 'away' ? { sub: c.channel!.name } : {}), channelId: c.channel!.id });
  }
  if (running) actions.push({ kind: 'from-start', recId: running.id });
  if (completed) actions.push({ kind: 'play', recId: completed.id });
  if (o.canRecord && g.state !== 'post') {
    if (stopId) actions.push({ kind: 'cancel', timerId: stopId, stop: true });
    else if (timer) actions.push({ kind: 'cancel', timerId: timer.id, stop: false });
    else if (!running) {
      const c = ours.find((x) => x.program);
      if (c) actions.push({ kind: 'record', programId: c.program!.id, ...(ours.filter((x) => x.program).length > 1 || g.state === 'pre' ? { sub: `on ${c.channel!.name}` } : {}) });
    }
  }
  if (g.state === 'post' && !completed && !running) actions.push({ kind: 'replay' });
  if (o.hidden && g.state !== 'pre') actions.push({ kind: 'reveal' });
  actions.push({ kind: 'details', label: g.field ? 'Leaderboard' : g.bouts ? (o.sport === 'tennis' ? 'Matches' : 'Fight card') : g.state === 'pre' ? 'Preview' : g.state === 'in' ? 'Live stats' : 'Box score' });
  // the networks none of our channels carry (a game is still worth knowing about where it airs)
  const away = g.state === 'post' ? [] : others.map((c) => c.net);
  const note = away.length ? `${ours.length ? 'Also on' : 'On'} ${away.join(', ')} · not in your channels` : undefined;
  return note ? { actions, note } : { actions };
}

/**
 * one list from the boards of the window: each game once (the fresher board wins: pass today's last), in start order, grouped by local day.
 * Days without a game are left out. `boardDays[i]` is the day boards[i] was asked for (kept on its rows).
 */
export function buildGameList(boards: (readonly SportGame[] | undefined)[], dvr: RecordingsData | undefined, now: number, boardDays: (string | undefined)[] = [], guide?: readonly LiveChannel[]): GameList {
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
    // (where it airs: only for what has not finished, the guide reaches no further back)
    const carriers = g.state !== 'post' && guide ? gameCarriers(g, guide) : undefined;
    const rec = recForGame(g, dvr, carriers?.flatMap((c) => (c.program ? [c.program.id] : [])));
    d.rows.push({ g, rec, ...(carriers ? { carriers } : {}), ...(board ? { board } : {}) });
  }
  const flat = days.flatMap((d) => d.rows);
  const at = flat.findIndex((r) => r.g.state === 'in') >= 0 ? flat.findIndex((r) => r.g.state === 'in') : flat.findIndex((r) => r.g.state === 'pre');
  const nowIx = at >= 0 ? at : flat.length - 1;
  const before = nowIx >= 0 ? flat.slice(0, nowIx) : [];
  return { days, nowId: flat[nowIx]?.g.id, earlier: before.length, earlierRecorded: before.filter((r) => r.rec?.kind === 'rec').length };
}
