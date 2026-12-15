// Whole games on starred channels (Edison, 15 Dec 2026): a starred channel is kept by the live rewind store (rewind.ts) from just before
// each game on it starts until just after it ends, even with nobody watching, so "Start from beginning" always reaches kickoff. Only
// starred channels and only games: every kept hour costs internet data (about 1.4-2.7 GB at 720p-1080p) on a capped line.
// LIVE_KEEP=off turns it off; LIVE_KEEP_MAX (default 3) caps how many channels are kept at once.
import type { LiveChannel, LiveProgram } from '../../../shared/types';

/** a head-to-head listing: "A vs B", "A v. B", "A at B", "A @ B" (as server/src/live/livegame.ts) */
const MATCHUP = /\s(vs\.?|v\.?|at|@)\s/i;
/** an event that isn't head-to-head: races, fights, tournaments. A studio show (SportsCenter, a talk show, highlights) isn't a game. */
const EVENT = /\b(grand prix|gp|race|qualifying|sprint|nascar|indycar|ufc|fight night|boxing|bout|wrestl\w*|tournament|open|championship|cup|final|finals|semifinal|playoff|bowl|series|game \d|live)\b/i;
const NOT_A_GAME = /\b(highlights?|recap|replay|classic|rewind|preview|pregame show|postgame show|talk|tonight|daily|center|centre|studio|countdown|magazine|weekly|news|best of|top \d+|documentary|30 for 30)\b/i;

/** is this programme a game (or race / fight / event) worth keeping whole? */
export function isGame(p: Pick<LiveProgram, 'title' | 'isSports' | 'isMovie' | 'isNews' | 'episode'>): boolean {
  const title = p.title ?? '';
  if (p.isMovie || p.isNews || NOT_A_GAME.test(title)) return false;
  if (MATCHUP.test(title)) return true;
  return !!p.isSports && EVENT.test(title);
}

export interface KeepPick {
  /** the channel's lineup name (the key the player's play uses) */
  name: string;
  /** keep until this wall time (ms) */
  until: number;
  title: string;
}

/**
 * The starred channels with a game on now (or starting within `leadMs`), the soonest-ending first, at most `max`. Each is kept until
 * `tailMs` after the game's listed end (overtime, extra time, a late finish).
 */
export function gamesToKeep(channels: readonly LiveChannel[], now: number, o: { leadMs?: number; tailMs?: number; max?: number } = {}): KeepPick[] {
  const lead = o.leadMs ?? 2 * 60_000;
  const tail = o.tailMs ?? 30 * 60_000;
  const out: KeepPick[] = [];
  const seen = new Set<string>();
  for (const c of channels) {
    if (!c.favorite || c.dead) continue;
    const key = c.name.toLowerCase();
    if (seen.has(key)) continue;
    for (const p of c.programs ?? []) {
      const a = Date.parse(p.start);
      const b = Date.parse(p.end);
      if (!(a - lead <= now && now < b + tail) || !isGame(p)) continue;
      out.push({ name: c.name, until: b + tail, title: p.title });
      seen.add(key);
      break;
    }
  }
  return out.sort((x, y) => x.until - y.until).slice(0, o.max ?? 3);
}

export interface KeeperDeps {
  /** profiles that starred at least one channel */
  profiles: () => string[];
  /** a profile's guide (channels with `favorite` and programmes) */
  guide: (profile: string) => Promise<LiveChannel[]>;
  /** start (or keep alive) the rewind keeping of a channel, no taller than `maxHeight` (undefined = best); false when it can't be kept */
  keep: (name: string, maxHeight?: number) => Promise<boolean>;
  /** a profile's Saved games quality as a height cap (undefined = best available) */
  cap?: (profile: string) => number | undefined;
  now?: () => number;
  log?: (msg: string) => void;
}

export class GameKeeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** what is being kept, by channel name: until when */
  readonly kept = new Map<string, { until: number; title: string; quality?: string }>();

  constructor(private deps: KeeperDeps, private max = 3) {}

  start(everyMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
    setTimeout(() => void this.tick(), 15_000).unref?.();
  }

  stop(): void { clearInterval(this.timer); this.timer = undefined; }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const now = (this.deps.now ?? Date.now)();
      const picks: (KeepPick & { cap?: number })[] = [];
      for (const p of this.deps.profiles()) {
        const g = await this.deps.guide(p).catch(() => []);
        const cap = this.deps.cap?.(p);
        for (const k of gamesToKeep(g, now, { max: this.max })) {
          const had = picks.find((x) => x.name.toLowerCase() === k.name.toLowerCase());
          // two profiles starred the same channel: the higher of their saved qualities (nobody gets less than they picked)
          if (had) had.cap = had.cap === undefined || cap === undefined ? undefined : Math.max(had.cap, cap);
          else picks.push({ ...k, cap });
        }
      }
      const chosen = picks.sort((x, y) => x.until - y.until).slice(0, this.max);
      for (const k of chosen) {
        const ok = await this.deps.keep(k.name, k.cap).catch(() => false);
        if (ok && !this.kept.has(k.name)) this.deps.log?.(`rewind: keeping ${k.name} for "${k.title}" until ${new Date(k.until).toISOString()}`);
        if (ok) this.kept.set(k.name, { until: k.until, title: k.title, ...(k.cap ? { quality: `${k.cap}p` } : {}) });
      }
      for (const [n, v] of this.kept) if (!chosen.some((k) => k.name === n) || v.until <= now) { this.kept.delete(n); this.deps.log?.(`rewind: ${n} game over, no longer kept unless watched`); }
    } finally {
      this.running = false;
    }
  }
}
