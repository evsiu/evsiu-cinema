// Sports replays on the NAS (Watch replay, Sportarr): the same short, time-based retention as films and episodes
// (shared/janitor-policy.ts): a replay leaves JANITOR_IDLE_H (12 h) after its last play by anyone, finished or not, and
// JANITOR_UNSTARTED_H (24 h) after it arrived when nobody has started it. One that is playing right now never leaves.
// Watch replay fetches it again in about half a minute, so nothing is lost by letting it go (Edison, 12 Dec 2026).

/** one replay file on the NAS: a Sportarr event file, and the Jellyfin item that shows it (when Jellyfin lists it) */
export interface ReplayCopy {
  /** stable id for Manage storage: "sports:<leagueId>:<eventId>:<fileId>", or "sports:jf:<itemId>" for a file only Jellyfin knows */
  id: string;
  leagueId?: number;
  eventId?: number;
  fileId?: number;
  league: string;
  title: string;
  path: string;
  sizeBytes: number;
  /** ms epoch the file arrived (Sportarr's import time, else Jellyfin's DateCreated); null = unknown */
  addedAt: number | null;
  /** the Jellyfin item ids that show this file */
  itemIds: string[];
  /** ms epoch of the last play by anyone (Jellyfin user data of every user, and the app's own ledger); null = never played */
  lastPlayedAt: number | null;
  /** someone is playing (or paused on) it right now */
  playingNow: boolean;
}

export interface ReplayRetention {
  idleDays: number;
  unstartedDays: number;
}

const DAY = 86_400_000;

/** when the copy leaves (ms epoch), or null when it stays for now (someone is playing it; nothing says when it arrived) */
export function replayLeavesAt(c: ReplayCopy, o: ReplayRetention): number | null {
  if (c.playingNow) return null;
  if (c.lastPlayedAt) return c.lastPlayedAt + o.idleDays * DAY;
  if (c.addedAt) return c.addedAt + o.unstartedDays * DAY;
  return null;
}

/** the copies whose time is up at `now`, oldest first */
export function replaysDue(copies: ReplayCopy[], now: number, o: ReplayRetention): { copy: ReplayCopy; at: number; why: string }[] {
  const out: { copy: ReplayCopy; at: number; why: string }[] = [];
  for (const c of copies) {
    const at = replayLeavesAt(c, o);
    if (at === null || at > now) continue;
    out.push({ copy: c, at, why: c.lastPlayedAt ? 'not played for a while' : 'never started' });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** the same file seen through Sportarr and through Jellyfin: compare full paths, then file names (the two may mount the folder under different roots) */
export function sameReplayFile(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const na = a.split('/').pop();
  return !!na && na === b.split('/').pop();
}
