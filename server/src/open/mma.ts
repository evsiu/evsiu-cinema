// UFC round state (kind=mma-card). The scoreboard the hub already reads carries, per bout, the scheduled rounds (format.regulation.periods) and the
// status period / clock; this module reads the same ESPN scoreboard for the card's day and reduces it to "which round, how long, how it ended".
// A finished bout's method ("KO/TKO", "Elbows") is only in the core API's competition status, one small request per bout, kept six hours.
// Verified on 2026-11-05 against pre and final cards (tests/fixtures/open/espn_ufc_*.json). The IN-PROGRESS shape (period + displayClock while
// state is "in") could not be observed because no card was live; it uses the same status object as the final bouts, and is covered by a
// synthetic fixture in the tests. docs/sports-data.md marks it unverified.
import type { MmaBoutState, MmaCard } from '../../../shared/sports-data';
import { OpenCtx, ShapeError, type Loaded } from './ctx';

type J = Record<string, any>;
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/mma/ufc/scoreboard';
const CORE = 'https://sports.core.api.espn.com/v2/sports/mma/leagues/ufc/events';
const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
const str = (x: unknown): string | undefined => (typeof x === 'string' && x.trim() && x.trim() !== '-' ? x.trim() : undefined);
const state = (x: unknown): 'pre' | 'in' | 'post' => (x === 'in' ? 'in' : x === 'post' ? 'post' : 'pre');

export const mmaScoreboardUrl = (date: string): string => `${SITE}?dates=${date.replace(/-/g, '')}&limit=100`;
export const mmaStatusUrl = (eventId: string, compId: string): string => `${CORE}/${eventId}/competitions/${compId}/status`;

/** pure: one scoreboard competition → the bout's round state (no method yet) */
export function boutState(c: J): MmaBoutState {
  const st = c.status ?? {};
  const s = state(st.type?.state);
  const rounds = Number(c.format?.regulation?.periods);
  const round = Number(st.period);
  const clock = str(st.displayClock);
  const b: MmaBoutState = { id: String(c.id), state: s };
  const wc = str(c.type?.abbreviation) ?? str(c.type?.text); if (wc) b.weightClass = wc;
  if (rounds > 0) b.rounds = rounds;
  if (round > 0) { b.round = round; if (clock) b.clock = clock; }
  if (s === 'in') {
    b.live = round > 0 ? `Round ${round}${b.rounds ? ` of ${b.rounds}` : ''}${clock ? ` · ${clock}` : ''}` : str(st.type?.shortDetail) ?? 'Live';
  }
  return b;
}

/** pure: core competition status → how the fight ended, when the feed says */
export function boutResult(status: J): MmaBoutState['result'] | undefined {
  const r = status?.result;
  const method = str(r?.displayName) ?? str(r?.shortDisplayName);
  if (!method) return undefined;
  const detail = str(r?.displayDescription) ?? str(r?.description);
  const round = Number(status.period);
  const time = str(status.displayClock);
  return { method, ...(detail && detail !== method ? { detail } : {}), ...(round > 0 ? { round } : {}), ...(time ? { time } : {}) };
}

/** pure: scoreboard JSON + event id → the card (bouts in ESPN's order; the page matches them by id). Without an id the first event on the day. */
export function parseMmaCard(j: unknown, eventId?: string): { event: MmaCard['event']; bouts: MmaBoutState[]; eventId: string } {
  const events = arr((j as J | undefined)?.events);
  if (!Array.isArray((j as J | undefined)?.events)) throw new ShapeError('espn ufc: no events');
  const e = events.find((x) => String(x.id) === eventId) ?? (eventId ? undefined : events[0]);
  if (!e) throw new ShapeError('espn ufc: event not on that day');
  const bouts = arr(e.competitions).filter((c) => c.id != null).map(boutState);
  const live = bouts.some((b) => b.state === 'in');
  const st = state(e.status?.type?.state);
  return { eventId: String(e.id), event: { id: String(e.id), name: str(e.name) ?? 'UFC', state: live ? 'in' : st }, bouts };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** `date` is the card's day (YYYY-MM-DD, the same day the hub's scoreboard used). Finished bouts get their method; a bout whose status request fails just has none. */
export async function mmaCard(ctx: OpenCtx, date: string, eventId?: string): Promise<Loaded<MmaCard>> {
  if (!DAY.test(date)) throw new ShapeError('bad date');
  const age = ctx.now() - Date.parse(`${date}T23:59:59Z`);
  const sb = await ctx.load('espn', `mma:sb:${date}`, age > 2 * 86_400_000 ? 'standings' : 'live', async () => ctx.json(mmaScoreboardUrl(date)));
  const card = parseMmaCard(sb.value, eventId);
  const done = card.bouts.filter((b) => b.state === 'post');
  await Promise.all(done.map(async (b) => {
    try {
      const r = await ctx.load('espn-core', `mma:res:${card.eventId}:${b.id}`, 6 * 3600_000, async () => boutResult(await ctx.json<J>(mmaStatusUrl(card.eventId, b.id))) ?? null);
      if (r.value) b.result = r.value;
    } catch { /* no method for this bout: the page shows "Final" */ }
  }));
  return { value: { event: card.event, bouts: card.bouts, live: card.bouts.filter((b) => b.state === 'in').length }, stale: sb.stale, at: sb.at };
}
