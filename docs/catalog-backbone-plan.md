# evsiu Media — catalog backbone plan (2026-11-01)

Edison's ask: every page, tile and sub-tile has a predictable structure, complete and correct content, related titles (sequels, franchises) side by side, few repeats, one consistent type system, and it all refreshes itself.

## 1. One row contract (every page: Home, Movies, Shows, services, brands, collections, genres)
Order of a page, always: **Personal** (Up Next, Continue, Recent, My List, Because you watched) → **Ranked / fresh** (Top 10, Trending, New, Leaving) → **In season** → **Categories** (grouped by family) → **Facets** (decades, rating, runtime, family/grown-up).
Implemented in `shared/rows.ts`: `balanceRows` (repeat cap) → `organizeRows` (tiers + families) → `groupFranchises` (sequels adjacent), applied centrally in `CatalogView`, so every page uses the same pipeline.

## 2. Repeats
A title appears in at most 2 row groups per page (3 only to top a thin service category up to 12). Personal and ranked rows are exempt.

## 3. Related titles together
`franchiseKey` = TMDB collection name, else the title stem without sequel markers (min 5 letters). Members are pulled next to each other in release order at the best member's position. Ranked/personal rows never reorder. Collection pages add a **Series** view (strips with "N films · 1995–2019") and a **Decades** view.

## 4. Completeness
- Service/brand categories read 3 discover pages (60 titles per kind) instead of 1, and top up with already-shown titles rather than collapse (Netflix romance was 4).
- Collections read 2 pages per query and, when a recipe is narrow (keywords + genre / rating bar), top up with the same genre ranked after the exact matches; the page asks for 80 titles. No collection is a sparse shelf.
- Still open: per-tile accuracy audit against live TMDB (sandbox cannot reach TMDB; run from the NAS), tile recipes with company/network ids.

## 5. Type system
Row titles use the app's one display font on every page (brand pages' per-brand lettering lives only in the brand mark and page heading). Collection pages use the display font with a per-group treatment.

## 6. Auto-refresh pipelines
Catalog snapshots rebuild on a timer (stale-while-revalidate) so pages never wait on TMDB; collections cache 6 h; seasonal windows and rotation are date-driven. Planned: nightly "catalog audit" job that runs `validatePage` over Home/Movies/Shows and every service, brand and collection, and writes the thin/duplicated/empty report to System health.

## 7. Things not yet asked for (proposed)
Per-profile "hide watched" toggle for collections; "Add the whole series to My List"; an Up-Next line for the next film in a franchise; a Requests shelf for missing franchise members; recording audit trail.
