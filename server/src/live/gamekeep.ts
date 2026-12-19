// Whole games on starred channels (Edison, 15 Dec 2026): a starred channel is kept by the live rewind store (rewind.ts) from just before
// each game on it starts until just after it ends, even with nobody watching, so "Start from beginning" always reaches kickoff. Only
// starred channels and only games: every kept hour costs internet data (about 1.4-2.7 GB at 720p-1080p) on a capped line.
// LIVE_KEEP=off turns it off; LIVE_KEEP_MAX (default 3) caps how many channels are kept at once.
import type { LiveChannel, LiveProgram } from '../../../shared/types';
import { channelForBroadcast, type SportGame } from '../../../shared/sports';

/** a head-to-head listing: "A vs B", "A v. B", "A at B", "A @ B" (as server/src/live/livegame.ts) */
const MATCHUP = /\s(vs\.?|v\.?|at|@)\s/i;
/** the guide's own "this is live" prefix: "Live: College Football", "LIVE - ..." */
const LIVE_PREFIX = /^\s*live\b\s*[:|\-]/i;
/** an event that isn't head-to-head: races, fights, tournaments, finals */
const EVENT = /\b(grand prix|gp|race|qualifying|sprint|nascar|indycar|ufc|fight night|boxing|bout|wrestl\w*|tournament|open|championships?|cup|finals?|semifinals?|playoffs?|bowl|game \d)\b/i;
/** studio shows, condensed or classic replays, magazines. Built from Edison's real guide (15 Dec 2026): "Live: NBA Today",
 *  "B1G Football in 60 | Iowa at Washington", "90IN30 | PSG vs Paris FC", "Games of the Year | Phillies at Brewers", "Melbourne
 *  Moments: Season Rewind", "Monday Night Postgame", "MLB Tonight", "The Game That Changed Everything: Yankees vs. Red Sox". */
const NOT_A_GAME = /\b(highlights?|recap|replay|classic|rewind|encore|preview|pre-?game|post-?game|warm-?up|talk|tonight|today|daily|center|centre|studio|countdown|magazine|weekly|news|best of|top \d+|documentary|30 for 30|show|moments?|stories|games of the|all-time|that changed|in \d+|\d+\s*in\s*\d+|seasons|playback|insiders?|total access|gameday final|fantasy|inside)\b/i;

type GameFields = Pick<LiveProgram, 'title' | 'isSports' | 'isMovie' | 'isNews' | 'episode' | 'isRepeat' | 'isPremiere' | 'sportKind' | 'genre'>;

/**
 * Is this programme a live game (or race / fight / final) worth keeping whole? Checked against Edison's real guide (15 Dec 2026,
 * 1,158 sports listings): the guide's genres and rerun flag decide first, the title only where they are silent.
 *  - a rerun, a movie, news, a "classic" / talk / documentary listing, or a studio-show title: never
 *  - a head-to-head title ("Alabama A&M at Tennessee"): yes, unless the channel marks first airings and this isn't one
 *  - "Live: ..." listed under Sports ("Live: College Football"): yes; "Live: NBA Today" (Sports talk) or "Live: Big Day ..."
 *    (no Sports genre) is a studio show
 *  - a first airing under Sports with a race / fight / final in the title: yes
 */
export function isGame(p: GameFields, o: { premieresListed?: boolean } = {}): boolean {
  const title = p.title ?? '';
  // the episode line carries the matchup or the show's nature on many channels ("Live: Women's College Basketball" + "Alabama A&M at
  // Tennessee", "Ligue 1 2026/27 - Matchday #14" + "Paris Saint Germain vs Paris FC", "Australian Open" + "Melbourne Moments")
  const text = p.episode ? `${title} | ${p.episode.replace(/^S\d+ · E\d+ · /, '')}` : title;
  if (p.isMovie || p.isNews || p.isRepeat || p.sportKind === 'talk' || NOT_A_GAME.test(text)) return false;
  // on a channel whose guide marks first airings, a matchup that isn't one (and doesn't say Live) is a replay: beIN lists Saturday's
  // match again at midnight, and last week's FIBA quarterfinals all morning, with no rerun flag
  if (MATCHUP.test(text)) return !o.premieresListed || !!p.isPremiere || LIVE_PREFIX.test(title);
  // no genre from the guide at all (a source without one): the old title rule, minus anything that only says "live"
  const event = p.sportKind === 'event' || (!p.sportKind && !p.genre && !!p.isSports);
  if (!event) return false;
  // with genres, a race / final must also be a first airing (beIN, Tennis Channel replay last season's events under Sports all day)
  return LIVE_PREFIX.test(title) || ((!!p.isPremiere || !p.sportKind) && EVENT.test(text));
}

export interface KeepPick {
  /** the channel's lineup name (the key the player's play uses) */
  name: string;
  /** keep until this wall time (ms) */
  until: number;
  title: string;
  /** the game's listed start and end (wall ms) */
  start: number;
  end: number;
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
    const premieresListed = (c.programs ?? []).some((p) => p.isPremiere);
    for (const p of c.programs ?? []) {
      const a = Date.parse(p.start);
      const b = Date.parse(p.end);
      if (!(a - lead <= now && now < b + tail) || !isGame(p, { premieresListed })) continue;
      out.push({ name: c.name, until: b + tail, title: p.title, start: a, end: b });
      seen.add(key);
      break;
    }
  }
  return out.sort((x, y) => x.until - y.until).slice(0, o.max ?? 3);
}

/** a step that never answers (Jellyfin restarting, a stuck origin) fails after `ms` instead of holding every later pass: a pass still
 *  running makes the next ones skip, so one hung read used to stop the keeper for good */
export function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} took over ${Math.round(ms / 1000)} s`)), ms); (t as { unref?: () => void }).unref?.(); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}

/** two profiles' saved qualities for one channel: the higher (undefined = best, which beats any cap) */
const mergeCap = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined || b === undefined ? undefined : Math.max(a, b));

/**
 * Is a game the channel carries still in progress by the live scores? A game counts when it is live now ('in'), one of its broadcasts
 * names this channel ("ESPN", "NBA TV") and it started between an hour before the listed programme and the programme's listed end
 * (the same game, not tonight's next one).
 */
export function stillOnByScores(name: string, start: number, end: number, games: readonly SportGame[]): boolean {
  const ch = [{ id: name, name }];
  return games.some((g) => {
    if (g.state !== 'in') return false;
    const gs = Date.parse(g.start);
    if (!Number.isFinite(gs) || gs < start - 60 * 60_000 || gs > end) return false;
    const nets = [g.broadcast, ...(g.broadcasts ?? []).flatMap((b) => b.names)].filter((x): x is string => !!x);
    return nets.some((n) => channelForBroadcast(n, ch) !== undefined);
  });
}

export interface KeeperDeps {
  /** the profiles whose stars count: every profile, since a star may live only in Jellyfin's favourites (19 Dec 2026: Edison's
   *  four stars were Jellyfin favourites and our own star table was empty, so the keeper checked nobody) */
  profiles: () => string[] | Promise<string[]>;
  /** a profile's guide (channels with `favorite` and programmes) */
  guide: (profile: string) => Promise<LiveChannel[]>;
  /** start (or keep alive) the rewind keeping of a channel, no taller than `maxHeight` (undefined = best), holding every piece from
   *  `hold.from` until `hold.until` (the whole game, past the hours limit); false when it can't be kept */
  /** true = kept; a string = why it could not be (shown on /healthz and logged once per reason) */
  keep: (name: string, maxHeight?: number, hold?: { from: number; until: number }) => Promise<boolean | string>;
  /** is a game that started in [start - 1 h, end] still in progress on this channel by the live scores (overtime, extra innings, a late
   *  finish)? undefined / failure = don't know (the listed end + tail stands) */
  stillLive?: (name: string, start: number, end: number) => Promise<boolean>;
  /** a profile's Saved games quality as a height cap (undefined = best available) */
  cap?: (profile: string) => number | undefined;
  now?: () => number;
  log?: (msg: string) => void;
}

export class GameKeeper {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  /** what is being kept, by channel name: until when */
  readonly kept = new Map<string, { until: number; title: string; start: number; end: number; quality?: string; overtime?: boolean }>();
  /** the last pass: when, how many profiles starred channels, the games picked, and why any of them could not be kept (19 Dec: a starred
   *  ESPN game was silently not kept) */
  last: { at: number; seen: { channels: number; starred: number; guideError?: string }[]; picks: string[]; failed: Record<string, string> } | null = null;

  private guideErr = new Map<string, string>();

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
      const picks: (KeepPick & { cap?: number; overtime?: boolean })[] = [];
      const capOf = new Map<string, number | undefined>();
      const seen: NonNullable<GameKeeper['last']>['seen'] = [];
      // a profile list that fails (Jellyfin restarting) still checks the profiles we stored stars for
      const profiles = await within(Promise.resolve(this.deps.profiles()), GameKeeper.STEP_MS, 'profile list').catch(() => [] as string[]);
      for (const p of profiles) {
        let guideError: string | undefined;
        const g = await within(this.deps.guide(p), GameKeeper.STEP_MS, 'guide read').catch((e: unknown) => { guideError = String((e as Error)?.message ?? e).slice(0, 160); return [] as LiveChannel[]; });
        if (guideError && this.guideErr.get(p) !== guideError) this.deps.log?.(`rewind: starred-games guide read failed: ${guideError}`);
        if (guideError) this.guideErr.set(p, guideError); else this.guideErr.delete(p);
        const starred = g.filter((c) => c.favorite);
        seen.push({ channels: g.length, starred: starred.length, ...(guideError ? { guideError } : {}) });
        const cap = this.deps.cap?.(p);
        for (const k of gamesToKeep(g, now, { max: this.max, tailMs: GameKeeper.TAIL_MS })) {
          const had = picks.find((x) => x.name.toLowerCase() === k.name.toLowerCase());
          // two profiles starred the same channel: the higher of their saved qualities (nobody gets less than they picked)
          if (had) had.cap = mergeCap(had.cap, cap);
          else picks.push({ ...k, cap });
        }
        for (const c of g) {
          if (!c.favorite) continue;
          const lc = c.name.toLowerCase();
          capOf.set(lc, capOf.has(lc) ? mergeCap(capOf.get(lc), cap) : cap);
        }
      }
      // the live scores say a game is still on (overtime, a late finish): keep going in 10 min steps past the listed end + tail, up to
      // OVERTIME_MAX_MS. Asked only near or after the listed end, so the scoreboards are read only for a game about to end.
      if (this.deps.stillLive) {
        const near = (k: { end: number }) => now >= k.end - 10 * 60_000;
        for (const k of picks) if (near(k) && (await within(this.deps.stillLive(k.name, k.start, k.end), GameKeeper.STEP_MS, 'scores').catch(() => false))) { k.until = Math.max(k.until, now + 10 * 60_000); k.overtime = true; }
        for (const [name, v] of this.kept) {
          if (picks.some((k) => k.name === name) || now > v.end + GameKeeper.OVERTIME_MAX_MS) continue;
          const on = await within(this.deps.stillLive(name, v.start, v.end), GameKeeper.STEP_MS, 'scores').catch(() => false);
          // still on: another 10 min step; final: the step already granted runs out (the last minutes are kept)
          if (on || v.until > now) {
            const until = on ? Math.max(v.until, Math.min(now + 10 * 60_000, v.end + GameKeeper.OVERTIME_MAX_MS)) : v.until;
            picks.push({ name, title: v.title, start: v.start, end: v.end, until, cap: capOf.get(name.toLowerCase()), overtime: true });
          }
        }
      }
      const chosen = picks.sort((x, y) => x.until - y.until).slice(0, this.max);
      const failed: Record<string, string> = {};
      for (const k of chosen) {
        const hold = { from: k.start - GameKeeper.LEAD_MS, until: k.until + 5 * 60_000 };
        const r = await within(this.deps.keep(k.name, k.cap, hold), GameKeeper.STEP_MS, 'keep').catch((e: unknown) => `error: ${(e as Error)?.message ?? e}`);
        const ok = r === true;
        if (!ok) {
          const why = typeof r === 'string' ? r : 'not kept';
          if (this.last?.failed[k.name] !== why) this.deps.log?.(`rewind: could not keep ${k.name} for "${k.title}": ${why}`);
          failed[k.name] = why;
        }
        const was = this.kept.get(k.name);
        if (ok && !was) this.deps.log?.(`rewind: keeping ${k.name} for "${k.title}" until ${new Date(k.until).toISOString()}`);
        if (ok && k.overtime && !was?.overtime) this.deps.log?.(`rewind: ${k.name} "${k.title}" still on by the live scores, keeping past its listed end`);
        if (ok) this.kept.set(k.name, { until: k.until, title: k.title, start: k.start, end: k.end, ...(k.cap ? { quality: `${k.cap}p` } : {}), ...(k.overtime ? { overtime: true } : {}) });
      }
      this.last = { at: now, seen, picks: chosen.map((k) => `${k.name}: ${k.title}`), failed };
      for (const [n, v] of this.kept) if (!chosen.some((k) => k.name === n) || v.until <= now) { this.kept.delete(n); this.deps.log?.(`rewind: ${n} game over, no longer kept unless watched`); }
    } finally {
      this.running = false;
    }
  }

  /** the longest one step of a pass (a guide read, a keep, a scores read) may take */
  static readonly STEP_MS = 90_000;
  /** kept from this long before the listed start (a feed that starts early) */
  static readonly LEAD_MS = 2 * 60_000;
  /** and this long after the listed end without live scores (overtime, extra time, a late finish) */
  static readonly TAIL_MS = 30 * 60_000;
  /** the live scores can extend a game at most this far past its listed end */
  static readonly OVERTIME_MAX_MS = 3 * 3_600_000;
}
