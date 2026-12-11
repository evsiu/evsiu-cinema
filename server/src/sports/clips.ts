// Sport clips for the Leagues rows' quiet video panel (web/src/pages/sportsRows.tsx). Source: ESPN's free news feed lists "Media" items; each
// item's clip record (content.core.api.espn.com/v1/video/clips/{id}) carries an HLS master on cmp-espn.media.dssott.com (CORS *, H.264, 360p-720p).
// Only real game footage is wanted, never a studio talking head or a vertical phone clip, so every item is graded by pure rules below.
import { arr, str, type J } from './json-read';
import type { SportClip } from '../../../shared/sports';

/** the clip host the app's CSP allows (media-src / connect-src): anything else is dropped */
export const CLIP_HOST = 'https://cmp-espn.media.dssott.com';
const HLS_RE = /^https:\/\/cmp-espn\.media\.dssott\.com\/[\w./-]+\.m3u8$/;

const tags = (a: J): string[] => arr(a.categories).filter((c) => c?.type === 'editorialindicator').map((c) => String(c.description ?? ''));

/**
 * How much a news Media item looks like game footage: 3 = ESPN's own "Game Highlights" / "Full Highlight", 2 = a play or result headline
 * ("Real Betis wins 6-5 thriller", "Walker wins by KO"), 0 = not footage (a quote, a question, a studio show, a vertical clip, premium).
 */
export function footageScore(a: J): number {
  if (a?.type !== 'Media' || a.premium) return 0;
  const h = String(a.headline ?? '').trim();
  const t = tags(a);
  if (!h || t.some((x) => /verts/i.test(x))) return 0; // "Verts - Exclude Content": a 9x16 phone clip
  if (/highlight/i.test(h) || t.some((x) => /full highlight/i.test(x))) return 3;
  // talking heads: "Stephen A.: ...", "Why Whitner says ...", questions, studio segments
  if (/^[^:]{2,40}:\s/.test(h) || h.includes('?') || /^(why|how|what|who|did|does|do|is|are|can|should|will|would)\b/i.test(h)) return 0;
  if (/\b(says?|reacts?|explains?|discuss(es)?|breaks? down|talks?|believes?|thinks?|reveals?|weighs? in|debate|interview|presser|press conference|podcast)\b/i.test(h)) return 0;
  if (/\b(vs?\.?|beats?|wins?|won|draw|held|punish(es)?|rout|stuns?|edges?|KO|TKO|knockout|submission|goals?|dunks?|touchdowns?|homers?|scores?|buzzer|top plays|best plays|thriller|stunner|salvage|double|comeback|hat-trick|hat trick|walk-off|ace|eagle|birdie)\b/i.test(h)) return 2;
  return 0;
}

/** the news items worth asking a clip record for, best first, newest first within a grade */
export function footageCandidates(news: J, max = 8): { id: string; published: string; score: number }[] {
  return arr(news?.articles)
    .map((a) => ({ id: String(a?.id ?? ''), published: str(a?.published) ?? '', score: footageScore(a) }))
    .filter((x) => x.score > 0 && /^\d+$/.test(x.id) && x.published)
    .sort((x, y) => y.score - x.score || Date.parse(y.published) - Date.parse(x.published))
    .slice(0, max);
}

/** a clip record → the playable clip (HLS master on the allowed host), or nothing */
export function clipFromRecord(rec: J, league: string, published: string): SportClip | undefined {
  const v = (arr(rec?.videos)[0] ?? rec) as J;
  const hls = str(v?.links?.source?.HLS?.href) ?? str(v?.links?.source?.HLS?.HD?.href);
  if (!hls || !HLS_RE.test(hls)) return undefined;
  if (v?.premium) return undefined;
  const ratio = str(v?.videoRatio);
  // ESPN lists the shapes it has ("16:9,9:16"); the master is the 16:9 one, so only a clip without a 16:9 cut is dropped
  if (ratio && !/16:9|16x9/.test(ratio)) return undefined;
  const duration = Number(v?.duration);
  return { id: String(v?.id ?? ''), league, hls, published: str(v?.originalPublishDate) ?? published, ...(Number.isFinite(duration) && duration > 0 ? { duration } : {}) };
}

/** hide-scores rule (Edison, 11 Dec): with scores hidden only footage at least a day old plays, so last night's games never show */
export const SETTLED_MS = 24 * 3600_000;
export const settledClips = (clips: SportClip[], now: number): SportClip[] => clips.filter((c) => now - Date.parse(c.published) >= SETTLED_MS);
