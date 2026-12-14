// Sports v2: the photos behind the league rows (web/src/pages/sportsStill.tsx), in place of v1's ESPN clips. Every league row has its own set,
// shown in a random order that rotates while the row stays lit. Each photo moves slowly around its subject: "in" pushes in on the subject while
// the scene around it dims; "out" starts close on the subject in the dark and pulls back as the scene comes up.
// All from Wikimedia Commons under a free licence (CC BY / CC BY-SA / CC0 / public domain), honoured photos first (Commons Picture of the Year,
// Featured Pictures, Quality Images), each checked by eye in Dec 2026: the league's own games, no watermark, the subject clear of the vignette,
// the caption from the file's own description. The credit is shown with the photo (CC BY needs it). The list is sports-legends-data.ts.
// The hive fetches a photo once and serves it resized (server/src/sports/legends.ts); a browser never calls Commons.
// To swap a photo, give it a NEW id (the served image is cached forever per id).
import { LEGEND_DATA } from './sports-legends-data';

export interface Legend {
  id: string;
  /** the league rows whose set it is in (league ids, plus the two rows that are not ESPN leagues: 'olympics', 'cricket') */
  rows: string[];
  /** the Commons thumbnail path: "<hash dir>/<file name, URL-encoded>" (see commonsThumb / commonsPage) */
  t: string;
  /** the photo's size in pixels (its shape decides how it sits in the panel; at least 1920 wide) */
  w: number;
  h: number;
  caption: string;
  /** author as Commons lists it */
  credit: string;
  license: string;
  /**
   * the subject, in % of the photo's width and height: the zoom centres on it, and the photo is shifted so the subject lands as near the clear
   * middle of the panel as the crop allows (placeSubject). It must land where the v2 vignette is clear (CLEAR): a subject near an edge would
   * be in the dark.
   */
  focus: [number, number];
  /** 'in' = start on the whole scene and push in on the subject; 'out' = start close on the subject and pull back to the scene */
  move: 'in' | 'out';
  /** a Commons honour: Picture of the Year, Featured Picture, Quality Image, Valued Image */
  award?: 'poty' | 'featured' | 'quality' | 'valued';
}

const THUMB = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/';
const fileOf = (l: Legend) => l.t.split('/').slice(2).join('/');
/** a Commons thumbnail of the photo (1920 and 1280 are standard Commons sizes; every photo here is at least 1920 px wide). The hive fetches the 1920. */
export const commonsThumb = (l: Legend, width: 1280 | 1920 = 1920): string => `${THUMB}${l.t}/${width}px-${fileOf(l)}`;
/** the file's Commons page (licence and full credit) */
export const commonsPage = (l: Legend): string => `https://commons.wikimedia.org/wiki/File:${fileOf(l)}`;

export const LEGENDS: Legend[] = LEGEND_DATA;

/** the clear middle of the v2 vignette (.sports-v2 .lr-reel-shade in web/src/styles/sports-v2-page.css: centre and radii, % of the panel) */
export const CLEAR = { x: 64, y: 52, rx: 64, ry: 74 };
/** how far a point sits out from the vignette's centre: 0 = centre, 1 = its edge (fully dark). Under ~0.45 the shade is light. */
export const clearDistance = ([x, y]: [number, number]): number => Math.hypot((x - CLEAR.x) / CLEAR.rx, (y - CLEAR.y) / CLEAR.ry);

const BY_ID = new Map(LEGENDS.map((l) => [l.id, l]));
export const legendById = (id: string): Legend | undefined => BY_ID.get(id);

const BY_ROW = new Map<string, Legend[]>();
for (const l of LEGENDS) for (const r of l.rows) BY_ROW.set(r, [...(BY_ROW.get(r) ?? []), l]);
/** a league row's own photos (league id, or 'olympics' / 'cricket') */
export const legendsForRow = (rowId: string): Legend[] => BY_ROW.get(rowId) ?? [];

/**
 * Where the photo sits in the panel. It covers the panel (object-fit: cover); on the axis where it is larger than the panel it is shifted so its
 * subject lands as near `target` (% of the panel) as the crop allows. Returns the CSS object-position and where the subject lands (the origin of
 * the zoom and the centre of the shade around the subject), both in %.
 */
export function placeSubject(focus: [number, number], img: { w: number; h: number }, panel: { w: number; h: number }, target: [number, number] = [64, 50]) {
  const scale = Math.max(panel.w / img.w, panel.h / img.h);
  const axis = (f: number, iw: number, pw: number, t: number): [number, number] => {
    const S = (iw * scale) / pw; // the photo's size over the panel's on this axis (>= 1)
    if (!(S > 1.0001)) return [f, f];
    const p = Math.min(1, Math.max(0, ((f / 100) * S - t / 100) / (S - 1)));
    return [p * 100, ((f / 100) * S - p * (S - 1)) * 100];
  };
  const [ox, sx] = axis(focus[0], img.w, panel.w, target[0]);
  const [oy, sy] = axis(focus[1], img.h, panel.h, target[1]);
  return { objectPosition: [ox, oy] as [number, number], subject: [sx, sy] as [number, number] };
}

/** a new random round through a row's photos, never starting with the one on screen */
export function shuffleDeck(ids: string[], avoid: string | undefined, rand: () => number = Math.random): string[] {
  const d = [...ids];
  for (let i = d.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [d[i], d[j]] = [d[j]!, d[i]!];
  }
  if (d.length > 1 && d[0] === avoid) [d[0], d[d.length - 1]] = [d[d.length - 1]!, d[0]!];
  return d;
}

/** "Photo: Erik Drost · CC BY 2.0" (public-domain photos need no author) */
export const legendCredit = (l: Legend): string => (/^(public domain|pd|cc0)/i.test(l.license) ? l.license : `Photo: ${l.credit} · ${l.license}`);
