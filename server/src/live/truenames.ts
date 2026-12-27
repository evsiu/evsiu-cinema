// Channels whose name or guide promised something their stream does not show. Each was opened and looked at on 26 Dec 2026, overnight and again
// during live games. To undo any of these, take its line out: the next sweep of the lineup puts the old name, guide or order back.
import { normName } from './epgmap';

/**
 * iptv-org files the local stations' own news streams (Fox Local, KIRO, Scripps News, NBC Bay Area) under the networks' ids. None of the 31
 * streams it lists for these four carries the network: ABC showed news during the Cactus Bowl, FOX during an NFL game. So the lineup names them
 * for what they are, which also stops a game "on FOX" from opening one. The real networks come from an antenna, which this never touches.
 */
export const LOCAL_NEWS: { id: string; from: string; to: string }[] = [
  { id: 'ABC.us', from: 'ABC', to: 'ABC local news' },
  { id: 'CBS.us', from: 'CBS', to: 'CBS local news' },
  { id: 'Fox.us', from: 'Fox', to: 'FOX local news' },
  { id: 'NBC.us', from: 'NBC', to: 'NBC local news' },
];
export function nameLocalNews<E extends { id: string; name: string }>(pool: E[], rules = LOCAL_NEWS): E[] {
  const to = new Map(rules.map((r) => [r.id, r.to]));
  return pool.map((e) => (to.has(e.id) ? { ...e, name: to.get(e.id)! } : e));
}
/** stars that should follow their channel to its new name: only once the old name is gone from the list (an antenna's own "FOX" keeps its star) */
export function starsToMove(starred: ReadonlyMap<string, string>, listed: ReadonlySet<string>, key: (name: string) => string, rules = LOCAL_NEWS): { from: string; to: string; name: string }[] {
  return rules.map((r) => ({ from: key(r.from), to: key(r.to), name: r.to })).filter((r) => starred.has(r.from) && listed.has(r.to) && !listed.has(r.from));
}

/**
 * The leagues' free channels (NBA TV and The NBA Channel, NHL Network, NFL Channel, MLB) share a name with the paid channel, so they were given
 * its schedule: "Live: NBA Basketball" while the free stream showed an old game. Their guide may only come from a listing of the free channel;
 * without one they have none. A re-stream of the paid channel (`restream`) keeps the paid schedule.
 */
const PAID_SCHEDULE: Record<string, RegExp> = {
  nba: /\bnba[\s._-]*tv\b/i,
  nhl: /\bnhl[\s._-]*(?:network|net)\b/i,
  nfl: /\bnfl[\s._-]*(?:network|net)\b/i,
  mlb: /\bmlb[\s._-]*(?:network|net)\b/i,
};
export const wrongGuide = (name: string, restream: boolean): RegExp | undefined => (restream ? undefined : PAID_SCHEDULE[normName(name)]);

/** a stream's address with its coast taken out, and which coast that was ("tntwest" and "tnteast" are twins) */
function coast(url: string): { twin: string; west: boolean } | undefined {
  const m = [...url.toLowerCase().matchAll(/(east|west|pacific)(?=[/._?-]|$)/g)].map((x) => x[1]!);
  if (!m.length || new Set(m.map((x) => x !== 'east')).size > 1) return undefined;
  return { twin: url.toLowerCase().replace(/(east|west|pacific)(?=[/._?-]|$)/g, '~').replace(/\d+/g, '#'), west: m[0] !== 'east' };
}
/** true when `b` is the other coast's feed of the same channel as `a` */
export function otherCoast(a: string, b: string): boolean {
  const x = coast(a);
  const y = coast(b);
  return !!x && !!y && x.twin === y.twin && x.west !== y.west;
}
/**
 * The guide is the East Coast's (epgmap.ts: East beats West), and a West feed runs three hours behind it: TNT showed Wonka while its guide said
 * wrestling. Among the feeds of one channel East goes before West; everything else keeps its place, and an East feed that measured as not
 * working (`works`) stays behind.
 */
export function eastFirst(urls: string[], works: (url: string) => boolean = () => true): string[] {
  const out = [...urls];
  const at = new Map<string, number[]>();
  urls.forEach((u, i) => { const c = coast(u); if (c) (at.get(c.twin) ?? at.set(c.twin, []).get(c.twin)!).push(i); });
  for (const idx of at.values()) {
    const back = (u: string) => coast(u)!.west || !works(u);
    const feeds = idx.map((i) => urls[i]!);
    [...feeds.filter((u) => !back(u)), ...feeds.filter(back)].forEach((u, k) => { out[idx[k]!] = u; });
  }
  return out;
}
