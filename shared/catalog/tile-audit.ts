// Tile accuracy audit: does each tile on a page point at the title it is supposed to be?
// Pure and dependency-free (the unit test feeds it fakes; `npm run audit:tiles` feeds it a live BFF's rows).
//
// What a tile can get wrong, and what is checked here:
//   · id        "tmdb-<movie|tv>-<n>" must agree with the tile's kind and tmdbId (a show tile on a movie id opens the wrong page);
//   · title     the tile's title (or original title) is the title that was asked for — a namesake or a spin-off is the classic miss
//               ("Halloween" 1978 vs 2018, "Love Is Blind" vs "Love Is Blind: Brazil");
//   · year      within ±1 of the expected year (TMDB dates vary by region), so a remake never stands in for its original;
//   · poster    a TMDB poster is a signed /api/img?src=tmdb:<size>:/<file> URL; a procedural placeholder means TMDB had no poster
//               and the tile is a blank card; a poster URL of the wrong shape (a backdrop path, a logo) is flagged too;
//   · repeats   one TMDB id twice in a row, and one title + year behind two different ids (a duplicated listing).
import { looseTitle } from './netflix';
import type { ImageRef, TitleSummary } from '../types';

export interface TileExpect {
  kind: 'movie' | 'show';
  title: string;
  year?: number;
  /** a pinned TMDB id (when the list was curated by id) */
  tmdbId?: number;
}

export type TileTitle = Pick<TitleSummary, 'id' | 'kind' | 'title' | 'year' | 'poster'> & { tmdbId?: number; originalTitle?: string };

const ID = /^tmdb-(movie|tv)-(\d+)$/;

/** the TMDB file behind an /api/img URL: { size, file } or undefined when it is not a TMDB image */
export function tmdbPosterOf(img: ImageRef | undefined): { size: string; file: string } | undefined {
  if (!img || img.kind !== 'url') return undefined;
  let src = '';
  try {
    src = decodeURIComponent(/[?&]src=([^&]+)/.exec(img.url)?.[1] ?? '');
  } catch {
    return undefined;
  }
  const m = /^tmdb:([a-z0-9]+):(\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/.exec(src);
  return m ? { size: m[1]!, file: m[2]! } : undefined;
}

/** every problem with one tile; empty = the tile is right. `want` is optional (without it only the tile's own consistency is checked). */
export function auditTile(t: TileTitle, want?: TileExpect): string[] {
  const out: string[] = [];
  const m = ID.exec(t.id);
  if (m) {
    const idKind = m[1] === 'tv' ? 'show' : 'movie';
    if (idKind !== t.kind) out.push(`id ${t.id} is a ${idKind} but the tile says ${t.kind}`);
    if (t.tmdbId !== undefined && t.tmdbId !== Number(m[2])) out.push(`tmdbId ${t.tmdbId} disagrees with id ${t.id}`);
  }
  const poster = tmdbPosterOf(t.poster);
  if (t.poster.kind === 'proc') out.push('no poster: a placeholder card');
  else if (!poster) out.push('poster is not a TMDB image URL');
  else if (!/^w(185|342|500|780)$|^original$|^h632$/.test(poster.size)) out.push(`poster size ${poster.size} is not a poster size`);
  if (want) {
    if (want.kind !== t.kind) out.push(`expected a ${want.kind}, got a ${t.kind}`);
    if (!looseTitle(t.title, want.title) && !(t.originalTitle && looseTitle(t.originalTitle, want.title))) out.push(`expected "${want.title}", got "${t.title}"`);
    if (want.year !== undefined) {
      if (!t.year) out.push(`no year (expected ${want.year})`);
      else if (Math.abs(t.year - want.year) > 1) out.push(`expected ${want.year}, got ${t.year}`);
    }
    if (want.tmdbId !== undefined && m && Number(m[2]) !== want.tmdbId) out.push(`expected TMDB ${want.tmdbId}, got ${m[2]}`);
  }
  return out;
}

export interface TileFinding {
  index: number;
  id: string;
  title: string;
  problems: string[];
}

/** audit a row/page of tiles. `wants` lines up with `tiles` by index when the page's list is known (a curated collection). */
export function auditTiles(tiles: TileTitle[], wants?: (TileExpect | undefined)[]): TileFinding[] {
  const found: TileFinding[] = [];
  const seenId = new Map<string, number>();
  const seenTitleYear = new Map<string, string>();
  tiles.forEach((t, i) => {
    const problems = auditTile(t, wants?.[i]);
    if (seenId.has(t.id)) problems.push(`repeats tile ${seenId.get(t.id)}`);
    else seenId.set(t.id, i);
    const key = `${t.kind}|${(t.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${t.year}`;
    const other = seenTitleYear.get(key);
    if (other && other !== t.id) problems.push(`same title and year as ${other}`);
    else seenTitleYear.set(key, t.id);
    if (problems.length) found.push({ index: i, id: t.id, title: t.title, problems });
  });
  return found;
}

/** match curated refs ([kind m|s, title, year]) against the tiles a page returned, by title: which refs came back as the wrong title, or not at all */
export function auditCurated(refs: readonly (readonly ['m' | 's', string, number])[], tiles: TileTitle[]): { missing: string[]; wrong: TileFinding[] } {
  const missing: string[] = [];
  const wrong: TileFinding[] = [];
  const used = new Set<number>();
  for (const [k, title, year] of refs) {
    const kind = k === 'm' ? 'movie' : 'show';
    const idx = tiles.findIndex((t, i) => !used.has(i) && t.kind === kind && looseTitle(t.title, title));
    if (idx < 0) {
      missing.push(`${title} (${year})`);
      continue;
    }
    used.add(idx);
    const problems = auditTile(tiles[idx]!, { kind, title, year });
    if (problems.length) wrong.push({ index: idx, id: tiles[idx]!.id, title: tiles[idx]!.title, problems });
  }
  return { missing, wrong };
}
