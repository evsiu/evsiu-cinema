// "Record this game" for a game the guide does not list yet (the guide reaches ~3 days ahead): the intent is kept on this
// device and tried again whenever the app opens and every 30 minutes, until the game's channel listing exists. Then the
// ordinary timer is created. An intent whose game has started (and was never found) is dropped.
import type { AutoRecStatus, AutoRecTeam } from '../../../shared/sports-autorec';
import type { CinemaSource, LiveChannel } from '../../../shared/types';
import { load, save } from '../data/store';

export interface RecIntent { gameId: string; words: string[]; start: string; label: string }
const KEY = 'pending.records';

export const intents = (): RecIntent[] => load<RecIntent[]>(KEY, []);
export const hasIntent = (gameId: string): boolean => intents().some((i) => i.gameId === gameId);
export const addIntent = (i: RecIntent): void => save(KEY, [...intents().filter((x) => x.gameId !== i.gameId), i]);
export const removeIntent = (gameId: string): void => save(KEY, intents().filter((x) => x.gameId !== gameId));

/** record every game of a team, or stop (the household's rules, read fresh so another device's change is kept) */
export async function setTeamRecording(source: CinemaSource, team: AutoRecTeam, on: boolean): Promise<AutoRecStatus> {
  if (!source.getAutoRec || !source.setAutoRec) throw new Error('This server can’t record games');
  const { rules } = await source.getAutoRec();
  const rest = rules.teams.filter((x) => !(x.league === team.league && x.teamId === team.teamId));
  return source.setAutoRec({ ...rules, teams: on ? [...rest, team] : rest });
}

/** the guide listing that is this game: close start time and a team word in the title */
export function matchProgram(guide: LiveChannel[], words: string[], start: string) {
  const t0 = Date.parse(start);
  const ws = words.map((w) => w.toLowerCase()).filter((w) => w.length > 3);
  for (const c of guide) for (const p of c.programs) {
    if (Math.abs(Date.parse(p.start) - t0) > 45 * 60_000) continue;
    const title = `${p.title} ${p.episode ?? ''}`.toLowerCase();
    if (ws.some((w) => title.includes(w))) return p;
  }
  return null;
}

/** try every kept intent once; returns the labels that became real recordings */
export async function sweepIntents(source: CinemaSource, now = Date.now()): Promise<string[]> {
  const list = intents();
  if (!list.length) return [];
  const done: string[] = [];
  let guide: LiveChannel[] | null = null;
  for (const i of list) {
    if (Date.parse(i.start) < now - 30 * 60_000) { removeIntent(i.gameId); continue; }
    try {
      guide ??= await source.getLiveGuide({ hours: 48, sports: true });
      const p = matchProgram(guide, i.words, i.start);
      if (!p) continue;
      await source.record(p.id);
      removeIntent(i.gameId);
      done.push(i.label);
    } catch { /* offline / DVR down: next sweep */ }
  }
  return done;
}
