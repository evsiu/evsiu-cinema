// What a scoped Browse lists: everything behind ONE tile page (a studio, franchise, service or holiday tile: /browse?tile=<id>) or
// one streaming service (/browse?service=<id>), with the same filters as the full Browse. Opened by the "Browse all" and
// "Language" buttons under a tile page's banner (components/CatalogActions.tsx).
//
// Where the list comes from:
//  - a service tile (Netflix, Disney+ …) or a service page: the server's Browse limited to that service in the household's region
//    (every title on it, paged by the server, filtered there);
//  - every other tile (Marvel, Pixar, A24, Christmas …): every title of every collection on the tile's page, the same lists the page's
//    rows come from, read at a growing size (200, 400 … up to the server's 5000 a collection) and filtered here with the one shared filter
//    code (shared/filters.ts), so a page's titles and its Browse all never disagree.
import { brandById, seasonTileById } from '../../../shared/catalog/brands';
import { serviceById } from '../../../shared/catalog/services';
import { applyFilters } from '../../../shared/filters';
import { isUnreleased } from '../../../shared/release-gate';
import type { BrowseFilters, BrowseResult, CinemaSource, TitleSummary } from '../../../shared/types';

export interface BrowseScope {
  /** the page title ("Marvel Studios", "Netflix", "Christmas") */
  label: string;
  /** the list is a streaming service's catalogue (the server pages and filters it) */
  service?: string;
  /** otherwise: the collections whose titles make the list */
  collections: string[];
  /** the list's own order (Edison, 15 Dec 2026): a franchise reads oldest first (release order, how it is meant to be watched);
   *  a studio, service or holiday newest first. The Sort chip still changes it. */
  order: 'oldest' | 'newest';
}

/** collection reads grow by this many titles a page (the server reads at most 1000 a collection) */
export const SCOPE_PAGE = 200;
const SCOPE_MAX = 5000;

const isSeasonId = (id: string): boolean => id === 'season' || id.startsWith('season-');

/**
 * The scope behind `?tile=` / `?service=`, or null for the unscoped Browse. A tile a Kids profile can't open, or a holiday that is not
 * in season, scopes to nothing (an empty list, never everything).
 */
export function scopeOf(p: URLSearchParams, o: { at: Date; kids: boolean; filled?: ReadonlySet<string>}): BrowseScope | null {
  const tile = p.get('tile');
  if (tile) {
    if (isSeasonId(tile)) {
      const t = seasonTileById(tile, o.at, { kids: o.kids, only: o.filled });
      return { label: t?.label ?? 'Season', collections: t?.live ? t.collections : [], order: 'newest' };
    }
    const b = brandById(tile);
    const order = b?.kind === 'franchise' ? 'oldest' : 'newest';
    if (!b || (o.kids && !b.kids)) return { label: b?.label ?? 'Browse', collections: [], order };
    return b.service ? { label: b.label, service: b.service, collections: [], order } : { label: b.label, collections: b.collections ?? [], order };
  }
  const svc = p.get('service');
  if (svc) return { label: serviceById(svc)?.label ?? svc, service: svc, collections: [], order: 'newest' };
  return null;
}

/** re-reads of a collection the server answered partial, PARTIAL_WAIT_MS × round apart (1.5 + 3 + 4.5 s at most) */
export const PARTIAL_RETRIES = 3;
export const PARTIAL_WAIT_MS = 1500;

/** one page of a scoped list. Collection scopes answer the WHOLE list so far (page n = the first n × SCOPE_PAGE of each collection), so the page replaces, not appends */
export async function browseScoped(source: CinemaSource, scope: BrowseScope, f: BrowseFilters, page: number, date?: string): Promise<BrowseResult & { replace?: boolean }> {
  if (scope.service) return source.browse({ ...f, where: 'all', service: scope.service, page });
  if (!scope.collections.length || !source.getCuratedCollection) return { items: [], total: 0, page: 1, hasMore: false };
  const limit = Math.min(SCOPE_MAX, SCOPE_PAGE * page);
  const read = (id: string, at = limit) => source.getCuratedCollection!(id, { limit: at, date }).catch(() => null);
  const reads = await Promise.all(scope.collections.map((id) => read(id)));
  // a big list the server is still building answers partial (on 19 Dec Marvel's 5,000 read came back partial with 0 titles, complete 5 s
  // later): ask those again a few times before showing a short or empty list as the whole tile
  for (let round = 1; round <= PARTIAL_RETRIES && reads.some((r) => r?.partial); round++) {
    await new Promise((ok) => setTimeout(ok, PARTIAL_WAIT_MS * round));
    await Promise.all(reads.map(async (r, i) => { if (r?.partial) reads[i] = (await read(scope.collections[i]!)) ?? r; }));
  }
  // still being built after the retries (20 Dec 2026, live: Universal's limit=600 answered partial with no titles, and the page took it as the
  // end of the list): show the last COMPLETE step of that collection instead (the server has it cached), and keep "more" open so the next
  // scroll asks for the deeper list again. The list never shrinks and never stops early.
  let building = false;
  await Promise.all(reads.map(async (r, i) => {
    if (!r?.partial) return;
    building = true;
    for (let at = limit - SCOPE_PAGE; at >= SCOPE_PAGE; at -= SCOPE_PAGE) {
      const prev = await read(scope.collections[i]!, at);
      if (prev && !prev.partial) {
        if ((prev.row?.items.length ?? 0) > (r.row?.items.length ?? 0)) reads[i] = prev;
        return;
      }
    }
  }));
  // every read failed: say so (Browse shows "couldn't load" with Try again), never an empty "no titles match"
  if (reads.every((r) => r === null)) throw new Error('The collections behind this page did not load');
  const seen = new Set<string>();
  const all: TitleSummary[] = [];
  // Browse lists only titles that are out (like the server's own browse): a tile page's rows may show one greyed with its date, Browse all never
  for (const r of reads) for (const it of r?.row?.items ?? []) if (!isUnreleased(it.title) && !seen.has(it.title.id) && !!seen.add(it.title.id)) all.push(it.title);
  // '' and 'any' = every language on a scoped list (a studio or a service is not an English-only list)
  const items = applyFilters(all, { ...f, language: f.language && f.language !== 'any' ? f.language : undefined });
  return { items, total: items.length, page, hasMore: limit < SCOPE_MAX && (building || reads.some((r) => !!r?.hasMore)), replace: true };
}
