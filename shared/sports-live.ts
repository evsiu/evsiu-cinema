// Sports pulse (design pass): which game to feature, how to say "starts in…", team-colour accents. Pure, unit tested
// in tests/unit/sports-live.test.ts.
import { channelForBroadcast, teamKey, type SportGame, type SportSide } from './sports';
import type { LiveChannel } from './types';

export interface AroundGame { league: string; game: SportGame }

/** "Starting now", "Starts in 25 min", "Starts in 2 h 10 min", "Tomorrow 7:30 PM", or the weekday + time */
export function countdownLabel(startMs: number, now: number): string {
  const d = startMs - now;
  if (!Number.isFinite(d)) return '';
  if (d <= 60_000) return 'Starting now';
  const m = Math.round(d / 60_000);
  if (m < 60) return `Starts in ${m} min`;
  if (m < 6 * 60) {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `Starts in ${h} h ${r} min` : `Starts in ${h} h`;
  }
  const s = new Date(startMs);
  const n = new Date(now);
  const day = new Date(s.getFullYear(), s.getMonth(), s.getDate()).getTime();
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const t = s.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const diff = Math.round((day - today) / 86_400_000);
  if (diff === 0) return `Today ${t}`;
  if (diff === 1) return `Tomorrow ${t}`;
  return `${s.toLocaleDateString('en-US', { weekday: 'short' })} ${t}`;
}

const num = (s?: string) => {
  const n = parseInt(s ?? '', 10);
  return Number.isFinite(n) ? n : 0;
};

/** closeness of a live game: smaller margin = more exciting (used to pick the hero) */
export const margin = (g: SportGame): number => (g.sides ? Math.abs(num(g.sides[0].score) - num(g.sides[1].score)) : 99);

const isMine = (a: AroundGame, favs: Set<string>) => !!a.game.sides?.some((s) => favs.has(teamKey(a.league, s.teamId) ?? '-'));

/** the game to feature: a followed team's live game, else the closest live game, else the next to start (followed first) */
export function pickFeatured(items: AroundGame[], favs: Set<string>, now: number): AroundGame | undefined {
  const withSides = items.filter((a) => a.game.sides);
  const live = withSides.filter((a) => a.game.state === 'in').sort((a, b) => Number(isMine(b, favs)) - Number(isMine(a, favs)) || margin(a.game) - margin(b.game));
  if (live[0]) return live[0];
  const next = withSides
    .filter((a) => a.game.state === 'pre' && Date.parse(a.game.start) > now - 15 * 60_000)
    .sort((a, b) => Number(isMine(b, favs)) - Number(isMine(a, favs)) || Date.parse(a.game.start) - Date.parse(b.game.start));
  return next[0];
}

/** ticker order: live first (followed first), then starting soonest, then finals (latest first) */
export function tickerOrder(items: AroundGame[], favs: Set<string>): AroundGame[] {
  const rank = (a: AroundGame) => (a.game.state === 'in' ? 0 : a.game.state === 'pre' ? 1 : 2);
  return items
    .filter((a) => a.game.sides)
    .sort((a, b) => rank(a) - rank(b) || Number(isMine(b, favs)) - Number(isMine(a, favs)) || (rank(a) === 2 ? Date.parse(b.game.start) - Date.parse(a.game.start) : Date.parse(a.game.start) - Date.parse(b.game.start)));
}

/** a valid 6-digit team colour, else the fallback (ESPN sometimes sends white / empty) */
export function accent(s: SportSide | undefined, fallback: string): string {
  const c = s?.color;
  if (!c || !/^[0-9a-f]{6}$/i.test(c) || /^(ffffff|fefefe|000000)$/i.test(c)) return fallback;
  return `#${c}`;
}

/** a short watermark for a league: "NBA" stays, "Premier League" → "PL", "Champions League" → "CL" */
export function leagueMark(short: string): string {
  const t = short.trim();
  if (t.length <= 5 || !/\s/.test(t)) return t.length <= 8 ? t : t.slice(0, 3).toUpperCase();
  return t.split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase();
}

/** the hero carousel: live games first (a followed team's, then the closest), then the next to start; at most `per` from one league so it is not all NBA */
export function pickHeroes(items: AroundGame[], favs: Set<string>, now: number, n = 4, per = 2): AroundGame[] {
  const withSides = items.filter((a) => a.game.sides);
  const mine = (a: AroundGame) => Number(isMine(a, favs));
  const live = withSides.filter((a) => a.game.state === 'in').sort((a, b) => mine(b) - mine(a) || margin(a.game) - margin(b.game));
  const next = withSides.filter((a) => a.game.state === 'pre' && Date.parse(a.game.start) > now - 15 * 60_000).sort((a, b) => mine(b) - mine(a) || Date.parse(a.game.start) - Date.parse(b.game.start));
  const used: Record<string, number> = {};
  const out: AroundGame[] = [];
  for (const a of [...live, ...next]) {
    if (out.length >= n) break;
    if ((used[a.league] ?? 0) >= per) continue;
    used[a.league] = (used[a.league] ?? 0) + 1;
    out.push(a);
  }
  return out;
}

/** one thing to watch right now on the hub's stage: a live game (with the channel that carries it, if any) or a sports channel airing something */
export interface StageItem { id: string; channel?: LiveChannel; game?: AroundGame; title: string; sub: string }

/**
 * what is live to watch: games on a channel of ours first (followed teams, then the closest), then sports channels airing something,
 * then live games with no feed of ours (still worth a look at the score). Each channel appears once. `onNow` is the hub's sports channels with their current programme.
 */
export function stageItems(onNow: { c: LiveChannel; p?: { title: string; isSports?: boolean } }[], around: AroundGame[], channels: LiveChannel[], favs: Set<string>, max = 7): StageItem[] {
  const used = new Set<string>();
  const withFeed: StageItem[] = [];
  const noFeed: StageItem[] = [];
  const games = around.filter((a) => a.game.state === 'in' && a.game.sides).sort((a, b) => Number(isMine(b, favs)) - Number(isMine(a, favs)) || margin(a.game) - margin(b.game));
  for (const a of games) {
    const g = a.game;
    const ch = channelForBroadcast(g.broadcast, channels);
    const title = `${g.sides![0].short} at ${g.sides![1].short}`;
    if (ch && !used.has(ch.id)) {
      used.add(ch.id);
      withFeed.push({ id: `g:${a.league}:${g.id}`, channel: ch, game: a, title, sub: `${ch.number} · ${ch.name}` });
    } else if (!ch) noFeed.push({ id: `g:${a.league}:${g.id}`, game: a, title, sub: g.broadcast ? `${g.broadcast}, not on your channels` : 'Not on your channels' });
  }
  const chans: StageItem[] = [];
  for (const x of onNow) {
    if (used.has(x.c.id)) continue;
    used.add(x.c.id);
    chans.push({ id: `c:${x.c.id}`, channel: x.c, title: x.p?.title ?? x.c.name, sub: `${x.c.number} · ${x.c.name}` });
  }
  return [...withFeed, ...chans, ...noFeed].slice(0, max);
}
