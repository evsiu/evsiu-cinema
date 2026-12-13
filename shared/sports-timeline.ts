// The sports time rail: ONE row for any sports page. The middle is what is live now (the default view), scrolling right
// shows what airs next (guide programs and scheduled recordings), scrolling left shows what you recorded. Pure: the page
// hands in the guide + DVR it already loaded, plus a scope (everything, one sport group, one league, a team's words).
import type { LiveChannel, LiveProgram, Recording, RecordingsData, Timer } from './types';
import { channelForBroadcast, GROUP_WORDS, groupMention, isSportsChannel, isSportsRecording, leagueMention, leagueOwnChannel, type League, type SportGroup } from './sports';
import { fmtDate } from './date-format';

export type TlKind = 'rec' | 'live' | 'soon';

export interface TlItem {
  key: string;
  kind: TlKind;
  title: string;
  /** "Sat 7:30 PM · ESPN" */
  sub: string;
  start: string;
  end?: string;
  channelId: string;
  channelName: string;
  channel?: LiveChannel;
  /** what plays on select: a channel (live / upcoming) or a recording's title id */
  playId: string;
  programId?: string;
  /** the timer behind a scheduled / in-progress recording: what "stop" / "cancel" acts on */
  timerId?: string;
  /** 0..1 through the live program, or how much of a recording was watched */
  progress?: number;
  /** recording in progress / completed, timer scheduled / conflict, a recording already set for this airing */
  status?: 'recording' | 'completed' | 'scheduled' | 'conflict';
  /** the recording image, when it has one */
  image?: Recording['image'];
  /** a frame cut from the recording itself */
  still?: Recording['still'];
  sport?: SportGroup;
  /** live items only: the channel is airing sport right now (a sports programme), not a studio show or a replay on a sports channel. This is what
   *  "N live" counts everywhere on the Sports pages (the Watch tab badge, the rail's summary and its Live jump), so the numbers agree */
  airingSport?: boolean;
}

/** a programme counts as live sport: tagged sports by the guide, or a sports word in its title. The one test behind every "N live" on the Sports pages */
export const isAiringSport = (p: { title: string; isSports?: boolean } | undefined): boolean => !!p && (!!p.isSports || SPORTS_WORDS.test(p.title));
/** how many live items are airing sport (the "N live" of the Sports pages) */
export const liveSportCount = (tl: Pick<Timeline, 'live'>): number => tl.live.filter((i) => i.airingSport).length;

export interface TlScope {
  /** shown in the header ("NBA", "Lakers") */
  label?: string;
  league?: League;
  group?: SportGroup;
  /** extra words that put a title in scope: team names for a game / team page */
  words?: string[];
  /** ESPN broadcast strings of the games in scope: the channels carrying them are live-in-scope */
  broadcasts?: (string | undefined)[];
}

export interface Timeline {
  past: TlItem[];
  live: TlItem[];
  future: TlItem[];
  /** sport groups that have something on the rail (the sport chips) */
  sports: SportGroup[];
}

const SPORTS_WORDS = /\b(nfl|nba|wnba|mlb|nhl|mls|ncaa|ufc|mma|wwe|boxing|f1|formula ?1|nascar|indycar|motogp|golf|pga|tennis|atp|wta|soccer|rugby|cricket|premier league|la liga|bundesliga|serie a|champions league|world cup|olympics?|sportscenter|sports?|racing|grand prix|playoffs?|super bowl|world series|stanley cup|march madness)\b/i;
const SPORTS_CHANNEL = /\b(espn|sports?net|sky sports|bein|dazn|nfl|nba|mlb|nhl|golf|tennis|racing|f1|ufc|wwe|fight|stadium|bally|fanduel|motor|fox sports|cbs sports|nbc sports|tnt sports|big ten|acc network|sec network)/i;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const GROUPS = Object.keys(GROUP_WORDS) as SportGroup[];
const GROUP_RE = Object.fromEntries(GROUPS.map((g) => [g, groupMention(g)])) as Record<SportGroup, RegExp>;
/** words that name a sport loosely: they only decide when no league-specific word is present */
const GENERIC = new Set(['football', 'college', 'fight', 'hoops', 'racing', 'basketball', 'baseball', 'hockey', 'soccer', 'golf', 'tennis']);
const wordRx = (ws: string[]) => (ws.length ? new RegExp(`\\b(?:${ws.map((w) => escapeRe(w).replace(/\s+/g, '\\s+')).join('|')})\\b`, 'i') : /$^/);
const GROUP_STRONG_RE = Object.fromEntries(GROUPS.map((g) => [g, wordRx(GROUP_WORDS[g].filter((w) => !GENERIC.has(w)))])) as Record<SportGroup, RegExp>;
/** generic words: college first, so "College Football" is not NFL football */
const GENERIC_ORDER: SportGroup[] = ['College', ...GROUPS.filter((g) => g !== 'College')];

/** which sport a title / channel is: the first group whose words it mentions */
export function sportOf(text: string, channelName = ''): SportGroup | undefined {
  // a title's own league / sport words beat the channel's name (ESPN airs everything), and a specific word (nfl, mls, premier league)
  // beats a generic one ("Premier League Football" is soccer; "College Football" is college)
  for (const hay of [text, channelName]) {
    for (const g of GROUPS) if (GROUP_STRONG_RE[g].test(hay)) return g;
    for (const g of GENERIC_ORDER) if (GROUP_RE[g].test(hay)) return g;
  }
  return undefined;
}

const textOf = (p: { title: string; episode?: string; genre?: string }) => `${p.title} ${p.episode ?? ''} ${p.genre ?? ''}`;
/**
 * What a scope's words are tested against. A program's TITLE always counts ("Lakers at Suns" on a local station), but its episode line and genre only
 * count when the program is sports: a cake show's episode "Lakers; Treasure Chest; Lace" (a Lakers-themed wedding cake) must never put
 * "Amazing Wedding Cakes" on the Lakers page.
 */
const scopeText = (p: { title: string; episode?: string; genre?: string; isSports?: boolean }, channelIsSports: boolean): string =>
  p.isSports || channelIsSports || SPORTS_WORDS.test(p.title) ? textOf(p) : p.title;

function scopeTest(scope: TlScope | undefined): { any: boolean; text: (t: string) => boolean; chan: (name: string) => boolean } {
  if (!scope || (!scope.league && !scope.group && !scope.words?.length)) return { any: true, text: () => true, chan: () => true };
  const parts: RegExp[] = [];
  const chans: RegExp[] = [];
  if (scope.league) {
    parts.push(leagueMention(scope.league));
    chans.push(leagueOwnChannel(scope.league));
  }
  if (scope.group) {
    parts.push(groupMention(scope.group));
    chans.push(groupMention(scope.group));
  }
  if (scope.words?.length) parts.push(new RegExp(`\\b(?:${scope.words.filter((w) => w.length >= 3).map((w) => escapeRe(w.trim()).replace(/\s+/g, '\\s+')).join('|')})\\b`, 'i'));
  return { any: false, text: (t) => parts.some((r) => r.test(t)), chan: (n) => chans.some((r) => r.test(n)) };
}

const fmt = (iso: string) => fmtDate(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const progressOf = (p: { start: string; end: string }, now: number) => Math.max(0, Math.min(1, (now - Date.parse(p.start)) / Math.max(1, Date.parse(p.end) - Date.parse(p.start))));

export interface TimelineOpts {
  now?: number;
  /** how far ahead the right side reaches (default 36 h) */
  horizonH?: number;
  /** most upcoming airings per channel (one channel can't fill the rail) */
  perChannel?: number;
  maxPast?: number;
  maxFuture?: number;
}

/** the programmes in start order: guides arrive sorted, so the copy-and-sort (a Date.parse per comparison, per channel, per refresh) only happens for the odd one that is not */
function startsSorted(ps: LiveProgram[]): LiveProgram[] {
  for (let i = 1; i < ps.length; i++) if (ps[i - 1]!.start > ps[i]!.start) return [...ps].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return ps;
}
const VS_AT = /\b(vs\.?|v|at|@)\b/i;
/**
 * The guide cut down for sports pages: they only look for games, so the other ~90 % of a 36-hour guide (soap operas, news, kids
 * shows on every channel) never needs to leave the server. Kept: sports channels with everything they air, and any other channel
 * with only its sports-looking airings (plus what is on right now, so "Live" still has a title). The same tests buildTimeline uses.
 */
export function sportsOnlyGuide(chans: LiveChannel[], now = Date.now()): LiveChannel[] {
  const out: LiveChannel[] = [];
  for (const c of chans) {
    if (SPORTS_CHANNEL.test(c.name) || isSportsChannel(c, now)) { out.push(c); continue; }
    const keep = c.programs.filter((p) => !!p.isSports || SPORTS_WORDS.test(p.title) || VS_AT.test(p.title) || (Date.parse(p.start) <= now && Date.parse(p.end) > now));
    if (keep.some((p) => !!p.isSports || SPORTS_WORDS.test(p.title) || VS_AT.test(p.title))) out.push({ ...c, programs: keep });
  }
  return out;
}

export function buildTimeline(channels: LiveChannel[] | undefined, rec: RecordingsData | undefined, scope?: TlScope, o: TimelineOpts = {}): Timeline {
  const now = o.now ?? Date.now();
  const horizon = now + (o.horizonH ?? 36) * 3600_000;
  const perChannel = o.perChannel ?? 4;
  const t = scopeTest(scope);
  const chans = channels ?? [];
  const sportsChan = new Map(chans.map((c) => [c.id, isSportsChannel(c, now)]));
  const carrying = new Set<string>();
  for (const b of scope?.broadcasts ?? []) {
    const c = channelForBroadcast(b, chans);
    if (c) carrying.add(c.id);
  }
  const progIn = (c: LiveChannel, p: LiveProgram): boolean => {
    if (t.any) return !!p.isSports || SPORTS_WORDS.test(p.title) || SPORTS_CHANNEL.test(c.name);
    // a team / game scope matches by NAME words, so "Real" (Real Madrid) also hit "The Real Housewives": a name match only counts when the airing looks like sport
    // (tagged sports, a sports word in its title, "X vs Y" / "X at Y", or a sports channel)
    const sporty = !!p.isSports || SPORTS_WORDS.test(p.title) || /\b(vs\.?|v|at|@)\b/i.test(p.title) || !!sportsChan.get(c.id) || SPORTS_CHANNEL.test(c.name);
    return (t.text(scopeText(p, !!sportsChan.get(c.id) && SPORTS_CHANNEL.test(c.name))) && sporty) || t.chan(c.name);
  };

  // ---- live: channels airing something in scope right now ----
  const live: TlItem[] = [];
  for (const c of chans) {
    const p = c.programs.find((x) => Date.parse(x.start) <= now && Date.parse(x.end) > now);
    const inScope = t.any ? !!sportsChan.get(c.id) : carrying.has(c.id) || (!!p && progIn(c, p));
    if (!inScope) continue;
    const title = p?.title ?? 'Live';
    live.push({
      key: `live:${c.id}`, kind: 'live', title, sub: `${c.number} · ${c.name}`, start: p?.start ?? new Date(now).toISOString(), end: p?.end, channelId: c.id, channelName: c.name, channel: c, playId: c.id, programId: p?.id,
      progress: p ? progressOf(p, now) : undefined, sport: sportOf(p ? textOf(p) : '', c.name), airingSport: t.any ? isAiringSport(p) : true,
    });
  }
  const isGame = (i: TlItem) => Number(!!i.programId && (t.any ? SPORTS_WORDS.test(i.title) : t.text(i.title)));
  live.sort((a, b) => isGame(b) - isGame(a) || Number(!!b.channel?.favorite) - Number(!!a.channel?.favorite) || a.channelName.localeCompare(b.channelName));

  // ---- future: guide programs that start later, then scheduled timers (deduped against the guide) ----
  const future: TlItem[] = [];
  const seen = new Set<string>();
  for (const c of chans) {
    let n = 0;
    for (const p of startsSorted(c.programs)) {
      const s = Date.parse(p.start);
      if (s <= now || s > horizon || !progIn(c, p)) continue;
      if (n >= perChannel) break;
      n++;
      seen.add(p.id);
      future.push({
        key: `soon:${c.id}:${p.id}`, kind: 'soon', title: p.title, sub: `${fmt(p.start)} · ${c.name}`, start: p.start, end: p.end, channelId: c.id, channelName: c.name, channel: c, playId: c.id, programId: p.id,
        status: p.timerId ? 'scheduled' : undefined, timerId: p.timerId, sport: sportOf(textOf(p), c.name),
      });
    }
  }
  for (const tm of rec?.scheduled ?? ([] as Timer[])) {
    if (seen.has(tm.programId) || Date.parse(tm.end) <= now) continue;
    const ch = chans.find((c) => c.id === tm.channelId);
    const inScope = t.any ? isSportsRecording(tm, sportsChan.get(tm.channelId)) : t.text(scopeText(tm, !!sportsChan.get(tm.channelId) && SPORTS_CHANNEL.test(tm.channelName))) || t.chan(tm.channelName);
    if (!inScope || Date.parse(tm.start) <= now) continue;
    future.push({
      key: `timer:${tm.id}`, kind: 'soon', title: tm.title, sub: `${fmt(tm.start)} · ${tm.channelName}`, start: tm.start, end: tm.end, channelId: tm.channelId, channelName: tm.channelName, channel: ch, playId: tm.channelId, programId: tm.programId,
      status: tm.status === 'conflict' ? 'conflict' : 'scheduled', timerId: tm.id, sport: sportOf(textOf(tm), tm.channelName),
    });
  }
  future.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  // ---- past: recordings, oldest first so the newest sits next to "live" ----
  const past: TlItem[] = [];
  for (const r of rec?.recordings ?? ([] as Recording[])) {
    if (r.status === 'failed') continue;
    const inScope = t.any ? isSportsRecording(r, sportsChan.get(r.channelId)) : t.text(scopeText(r, !!sportsChan.get(r.channelId) && SPORTS_CHANNEL.test(r.channelName))) || t.chan(r.channelName);
    if (!inScope) continue;
    past.push({
      key: `rec:${r.id}`, kind: 'rec', title: r.title, sub: `${fmt(r.start)} · ${r.channelName}`, start: r.start, end: r.end, channelId: r.channelId, channelName: r.channelName, playId: r.id, programId: r.programId,
      progress: r.progress, status: r.status === 'recording' ? 'recording' : 'completed', timerId: r.status === 'recording' ? (rec?.scheduled ?? []).find((t) => t.programId === r.programId)?.id : undefined, image: r.image, still: r.still, sport: sportOf(textOf(r), r.channelName),
    });
  }
  past.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  const maxPast = o.maxPast ?? 40;
  const maxFuture = o.maxFuture ?? 40;
  const pastCut = past.slice(-maxPast);
  const futureCut = future.slice(0, maxFuture);
  const sports = GROUPS.filter((g) => [...pastCut, ...live, ...futureCut].some((i) => i.sport === g));
  return { past: pastCut, live, future: futureCut, sports };
}

/** the same timeline narrowed to one sport (the chips) */
export function onlySport(tl: Timeline, sport: SportGroup | 'all'): Timeline {
  if (sport === 'all') return tl;
  const keep = (i: TlItem) => i.sport === sport;
  return { ...tl, past: tl.past.filter(keep), live: tl.live.filter(keep), future: tl.future.filter(keep) };
}

/** "3 live · 12 coming up · 5 recorded" */
export function timelineSummary(tl: Timeline): string {
  const n = liveSportCount(tl);
  const bits = [n ? `${n} live` : 'nothing live', tl.future.length ? `${tl.future.length} coming up` : '', tl.past.length ? `${tl.past.length} recorded` : ''].filter(Boolean);
  return bits.join(' · ');
}

/** the cache key of a rail's scope (what SportsTimeline passes to buildTimelineCached) */
export const timelineScopeKey = (scope?: TlScope): string => JSON.stringify([scope?.league?.id, scope?.group, scope?.words, scope?.broadcasts]);

/** the time rail's clock in 15 s steps: rails that mount within one step (a Sports subtab switch, Back, Home's live band)
 *  share one timeline through buildTimelineCached */
export const timelineNow = (): number => Math.floor(Date.now() / 15_000) * 15_000;
const tlCache = new WeakMap<LiveChannel[], { rec: RecordingsData | undefined; key: string; tl: Timeline }[]>();
/** buildTimeline remembered per guide answer (same channels array, recordings answer, scope and time step). It reads every
 *  programme of every channel (live: 2,000 channels, ~20,000 programmes) and ran again on each Sports subtab switch and
 *  each Home visit: 0.1-0.2 s at a Fire TV's speed (13 Dec 2026, "subtab switching is slow") */
export function buildTimelineCached(channels: LiveChannel[] | undefined, rec: RecordingsData | undefined, scope: TlScope | undefined, scopeKey: string, now: number): Timeline {
  if (!channels) return buildTimeline(channels, rec, scope, { now });
  const key = `${scopeKey}|${now}`;
  const list = tlCache.get(channels) ?? [];
  const hit = list.find((e) => e.rec === rec && e.key === key);
  if (hit) return hit.tl;
  const tl = buildTimeline(channels, rec, scope, { now });
  tlCache.set(channels, [{ rec, key, tl }, ...list].slice(0, 6));
  return tl;
}
