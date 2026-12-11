// Guide grid geometry and navigation (pure; used by the virtualised grid and the tests), plus the sports → live
// channel matching. Times are ms epoch; a grid column is half an hour.
import type { LiveChannel, LiveProgram, SportsEvent } from '../types';

export const SLOT_MS = 30 * 60_000;

/** the grid's time window: from the half hour before the current one, `hours` long */
export function guideWindow(now: number, hours = 24): { start: number; end: number } {
  const start = Math.floor(now / SLOT_MS) * SLOT_MS - SLOT_MS;
  return { start, end: start + hours * 3600_000 };
}

const t0 = (p: LiveProgram) => Date.parse(p.start);
const t1 = (p: LiveProgram) => Date.parse(p.end);

/** programme remnants shorter than this, left by clipping, are dropped (a sliver cell has no room for a title) */
const MIN_REMNANT_MS = 5 * 60_000;

/**
 * One channel's programmes as a clean timeline: sorted by start, no zero-length entries, no two on air at once. Some
 * guide feeds overlap (live NAS, 11 Dec 2026: Comedy Central carried two schedules, "Teleshopping 05:00-06:00" with "The
 * Office 05:20-05:55" inside it; Z Nation listed the same episode at 04:07 and at 04:08), which drew guide cells on top
 * of each other and broke every lookup here (the binary searches assume a timeline). When two overlap, the later start
 * wins and the earlier one ends where it begins; a remnant under 5 minutes is dropped, as are exact repeats of an id.
 * Returns the input array itself when it is already clean (the common case: no copy per channel per request).
 */
export function tidyPrograms(programs: LiveProgram[]): LiveProgram[] {
  let clean = true;
  for (let i = 0; i < programs.length && clean; i++) {
    const a = t0(programs[i]!);
    if (!(t1(programs[i]!) > a) || (i > 0 && t1(programs[i - 1]!) > a)) clean = false;
  }
  if (clean) return programs;
  const sorted = programs
    .filter((p) => t1(p) > t0(p))
    // same start: the longer first, so the shorter (more specific) one wins the slot
    .sort((a, b) => t0(a) - t0(b) || t1(b) - t1(a));
  const out: LiveProgram[] = [];
  const seen = new Set<string>();
  for (const p of sorted) {
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    const prev = out[out.length - 1];
    if (prev && t1(prev) > t0(p)) {
      if (t0(p) - t0(prev) < MIN_REMNANT_MS) out.pop();
      else out[out.length - 1] = { ...prev, end: p.start };
    }
    out.push(p);
  }
  return out;
}

/** index of the programme airing at `t` (programmes sorted by start), or -1 */
export function programIndexAt(programs: LiveProgram[], t: number): number {
  let lo = 0;
  let hi = programs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t1(programs[mid]) <= t) lo = mid + 1;
    else if (t0(programs[mid]) > t) hi = mid - 1;
    else return mid;
  }
  return -1;
}

/** programmes overlapping [from, to) — binary search to the first one ending after `from` */
export function programsBetween(programs: LiveProgram[], from: number, to: number): LiveProgram[] {
  let lo = 0;
  let hi = programs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (t1(programs[mid]) <= from) lo = mid + 1;
    else hi = mid;
  }
  const out: LiveProgram[] = [];
  for (let i = lo; i < programs.length && t0(programs[i]) < to; i++) out.push(programs[i]);
  return out;
}

/** rows (channels) to render for a scroll position: the visible ones plus `overscan` above and below */
export function visibleRows(scrollTop: number, viewport: number, rowH: number, count: number, overscan = 3): { first: number; last: number } {
  const first = Math.max(0, Math.floor(scrollTop / rowH) - overscan);
  const last = Math.min(count - 1, Math.ceil((scrollTop + viewport) / rowH) + overscan);
  return { first, last };
}

export interface GuideFocus {
  /** channel row */
  row: number;
  /** the time the focus is anchored to (Up/Down keep it, so moving through channels stays at "now") */
  t: number;
}

/**
 * D-pad in the guide. Left/Right move to the previous/next programme in the row (the anchor becomes its start, never
 * before the window); Up/Down move to the programme airing at the anchor in the neighbouring channel. Returns null
 * at an edge (the caller hands focus to the sidebar / the tool bar).
 */
export function moveFocus(f: GuideFocus, dir: 'left' | 'right' | 'up' | 'down', channels: LiveChannel[], win: { start: number; end: number }): GuideFocus | null {
  if (dir === 'up' || dir === 'down') {
    const row = f.row + (dir === 'up' ? -1 : 1);
    if (row < 0 || row >= channels.length) return null;
    return { row, t: f.t };
  }
  const progs = channels[f.row]?.programs ?? [];
  const i = programIndexAt(progs, f.t);
  if (dir === 'right') {
    const next = i >= 0 ? progs[i + 1] : progs.find((p) => t0(p) > f.t);
    if (!next || t0(next) >= win.end) return null;
    return { row: f.row, t: Math.max(win.start, t0(next)) };
  }
  // left: the previous programme (clipped to the window's start)
  const prev = i > 0 ? progs[i - 1] : i < 0 ? [...progs].reverse().find((p) => t1(p) <= f.t) : undefined;
  if (!prev || t1(prev) <= win.start) return null;
  return { row: f.row, t: Math.max(win.start, t0(prev)) };
}

/** x offset and width (px) of a programme in a grid of `slotPx` per half hour starting at `start` */
export function programBox(p: LiveProgram, start: number, end: number, slotPx: number): { x: number; w: number } {
  const a = Math.max(start, t0(p));
  const b = Math.min(end, t1(p));
  return { x: ((a - start) / SLOT_MS) * slotPx, w: Math.max(0, ((b - a) / SLOT_MS) * slotPx) };
}

// ---------- sports events → the channel airing them ----------
const STOP = new Set(['the', 'a', 'at', 'vs', 'v', 'and', 'of', 'live', 'game', 'match', 'on', 'in', 'versus', 'final', 'stage', 'race']);
function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
}
function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.min(a.size, b.size);
}

/**
 * Attach `channel` to events that air on a live channel: a sports programme whose title shares most of its words with
 * the event (or its league) and that is on at the event's start time (±45 min).
 */
export function linkSportsToGuide(events: SportsEvent[], channels: LiveChannel[], now: number): SportsEvent[] {
  return events.map((e) => {
    if (e.status === 'replay') return e;
    const et = tokens(e.title);
    const lt = tokens(e.league);
    const at = Date.parse(e.startsAt);
    let best: { score: number; ch: LiveChannel; p: LiveProgram } | null = null;
    for (const ch of channels)
      for (const p of programsBetween(ch.programs, at - 45 * 60_000, at + 45 * 60_000)) {
        const pt = tokens(`${p.title} ${p.episode ?? ''}`);
        const score = Math.max(overlap(et, pt), overlap(lt, pt) * 0.8) + (p.isSports ? 0.15 : 0);
        if (score >= 0.6 && (!best || score > best.score)) best = { score, ch, p };
      }
    if (!best) return e;
    const live = Date.parse(best.p.start) <= now && Date.parse(best.p.end) > now;
    return { ...e, channel: { id: best.ch.id, number: best.ch.number, name: best.ch.name, live, programId: best.p.id } };
  });
}

/**
 * What pressing a Sports card does (audit fix). A Sportarr fixture (`sportarr-N`) is no Jellyfin item, and a Jellyfin
 * "Virtual" sports item has no file: /api/play refuses both (400 / 409). So:
 *   - airing live on a channel → tune the channel (its id, never the event's);
 *   - on the NAS (a recording / replay with a file) → play that title;
 *   - anything else → say when / where it airs and that Sportarr fetches it afterwards (no player, no error).
 */
export type SportsAction = { kind: 'channel'; channelId: string } | { kind: 'play'; titleId: string } | { kind: 'info'; message: string };

export function sportsEventAction(e: SportsEvent, now = Date.now()): SportsAction {
  if (e.channel?.live) return { kind: 'channel', channelId: e.channel.id };
  const titleId = e.titleId ?? (e.id.startsWith('sportarr-') ? undefined : e.id);
  if (titleId && e.availability.state === 'ready') return { kind: 'play', titleId };
  const when = new Date(e.startsAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  if (e.channel) return { kind: 'info', message: `${e.title} airs on ${e.channel.number} · ${e.channel.name}, ${when}. It plays here when it starts.` };
  const note = e.availability.note ? ` (${e.availability.note})` : '';
  if (Date.parse(e.startsAt) > now) return { kind: 'info', message: `${e.title} starts ${when}${note}. Sportarr records it after it airs.` };
  return { kind: 'info', message: `${e.title} isn’t in your library yet${note}. Sportarr fetches it after it airs.` };
}

/** the id Multiview plays for an event — the live channel, else the recording on the NAS; null = nothing to play */
export function multiviewIdFor(e: SportsEvent, now = Date.now()): string | null {
  const a = sportsEventAction(e, now);
  return a.kind === 'channel' ? a.channelId : a.kind === 'play' ? a.titleId : null;
}
