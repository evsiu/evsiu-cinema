# Search and catalog coverage (2026-11-06, branch `zk-search`, from `rel-zj`)

User report: searching "christmas" showed 12 movies. Search, recommended and every list must show everything, search must work by theme and
holiday, and Home must show what is available (library plus obtainable), what is new and what is popular without anything missing.

## 1. Findings, ranked

Line numbers are on `rel-zj` (before this branch). Every row is covered by a test that fails on `rel-zj` and passes here (see section 6).

| # | What | Where (rel-zj) | Effect | Fix on this branch |
|---|------|----------------|--------|--------------------|
| 1 | Obtainable side of a search reads **one** Seerr search page (20 mixed results: movies, shows and people) | `server/src/catalog/catalog.ts:1260` `this.cs.search(q, seerrUserId)` | About 10 to 12 movies for "christmas". **Root cause of "12" when the Seerr keyword path is not taken.** | `SearchService` pool reads 3 pages per step, extended on load-more up to 30 pages (`server/src/catalog/search-service.ts`, `pool`, `buildSources`) |
| 2 | Library side is a Jellyfin **title-only** `searchTerm` capped at 30 | `server/src/catalog/catalog.ts:1260` `searchTerm: q, limit: 30` | Library films that mention Christmas only in overview, tags, genre or studio are missed; more than 30 title matches are cut | Whole library read into a per-user index (`libraryAll`, pages of 500), searched on title, original title, tagline, overview, genres, tags, keywords, studios, people, collection (`search-service.ts` `library()`, `shared/search/engine.ts`) |
| 3 | Hard `slice(0, 40)` on movies and shows | `shared/search/rank.ts:141-142` | When the Seerr keyword/discover path works, 40 is the ceiling, silently. **Second root cause of "12 / 40".** | Slices removed; the page builder pages with totals (`shared/search/page.ts`) |
| 4 | Search answer has no total, no page, no "load more"; UI prints "Movies" with a count of what was cut | `shared/types.ts` `SearchResults`, `web/src/pages/Search.tsx` `Group` | A person cannot tell 12 of 12 from 12 of 90 | `SearchPage` with `total`, `counts`, `hasMore`; UI shows "N results", library and available counts, Load more on D-pad Down / scroll |
| 5 | Browse "On your NAS" read 200 items and page 2 was empty | `server/src/catalog/catalog.ts:963-972` (`limit: 200`, `page > 1 ? []`) | A library over 200 titles is not browsable | Browse nas branch pages the whole library snapshot, 60 per page, with total and hasMore |
| 6 | Home "Ready to play" is the newest 20, with no See all | `server/src/catalog/catalog.ts:693,727` (`latest(..., 20)`), `shared/rows.ts` `readyRow` | New additions beyond 20 are unreachable from Home | `READY_ROW_MAX = 60` plus `seeAll: /browse?where=nas&sort=added` |
| 7 | No theme or holiday concept; "xmas", "christmas movies", "holiday" find different sets | n/a | "Search must work by themes and holidays" not met | `shared/search/themes.json` (92 themes), synonym layer, theme keyword discover, theme landing pages |
| 8 | Only fuzzy title matching; no stemming, synonyms or accent folding | `shared/search/fuzzy.ts` | "christmases", "xmas", "rom com", "wwii" miss | `shared/search/text.ts` (fold, stem, synonyms), prefix and typo tiers in the index |
| 9 | Search results cached per query for 5 minutes with no invalidation on library events | `jf.userCached('search:...')` at `catalog.ts:1260` | A title that just finished importing is not searchable for up to 5 minutes | Library snapshot TTL 5 min **and** `invalidateLibrary()` hooked into `invalidateIndex` and `onTruthChange` |
| 10 | No way to see what a rail returned vs what qualified | n/a | A missing title cannot be told apart from a capped rail | Admin `GET /api/diag/catalog-coverage` and Settings > About "Catalog coverage" |
| 11 | Seasonal shelves could be removed by Home's own de-duplication when trending shows the same titles | `shared/rows.ts:195` `KEEP_WHOLE` | An in-season shelf could silently lose its titles | `season-` rows are kept whole |

### Proof of the root cause of "12"

The same fixtures were run against `rel-zj` (old pipeline, measured): the synthetic Christmas dataset is 60 films and 20 series upstream (28 films
and 8 series in the library), plus 200 unrelated fillers and 2 Holiday-genre films.

* scenario A (Seerr keyword discover works): **40 movies, 20 shows**, the 4 library films that only mention Christmas in tags / overview missing.
  This is the `slice(0, 40)` of finding 3.
* scenario B (no keyword id; only the Seerr search): **10 movies, 6 shows**. This is finding 1: the first of Seerr's search pages is 20 mixed results.

On this branch the same legacy endpoint returns all of them (`tests/contract/zk-search-legacy.test.ts` pins 60+ movies and 20+ shows;
`tests/contract/zk-search.test.ts` covers the paged endpoint).

Which of A or B happened on the real NAS is **not proven** from here (see section 5, item 1); the diagnostics below show it.

## 2. What changed

Shared (also used by the demo):

* `shared/search/text.ts` fold (accents, case, punctuation), stem, stop words, synonyms (xmas, sci-fi, rom com, wwii, true story ...).
* `shared/search/engine.ts` `SearchIndex`: inverted index with field weights (title 10, original title 7, tags 6, keywords 6, collection 5, genres 4,
  studios 4, people 4, tagline 3, overview 2), exact / prefix / typo tiers, AND of terms with a relaxed OR fallback, phrase bonus, library bonus,
  did-you-mean. `compileTheme` for theme landing pages.
* `shared/search/page.ts` `buildSearchPage`: filters, facet counts, library-first order, sort, paging, top hit, theme chips, related themes,
  did-you-mean under 3 results; `pageFromLegacy` (structured queries: person, decade, runtime, 4K) as a `SearchPage`; `buildThemeList`.
* `shared/search/themes.ts` and `themes.json`: the taxonomy (section 3).
* `shared/types.ts`, `shared/api.ts`: `SearchQuery`, `SearchPage`, `ThemeList`, `CatalogCoverage`, `ThemeChip`; routes `/api/search/page`, `/api/themes`,
  `/api/themes/:id`, `/api/diag/catalog-coverage`.
* `shared/catalog/plan.ts`: `PageRow.eligible` and `cap` (for the coverage readout).
* `shared/rows.ts`: `season-` rows are kept whole.

Server:

* `server/src/catalog/search-service.ts` (new): per-user library snapshot (all of Jellyfin, ghosts, duplicates and kids-disallowed items dropped and counted),
  `KeywordStore` (TMDB keyword ids by name via Seerr `/search/keyword`, cached in `CACHE_DIR/search-keywords.json`, 30 day TTL, 3 day miss TTL),
  obtainable `Pool` (multi-search for the query and theme labels, theme keyword discover movie and tv, studio and keyword catalogues, genre discover;
  3 pages per step, up to 30 on load-more; cached 10 minutes, 60 entries, single-flight), `search`, `themeList`.
* `server/src/catalog/catalog.ts`: `searchPage`, `themeList`, `seasonalRows` (up to two in-season shelves with at least 4 titles, shortest window first, See all
  to `/theme/:id`), `coverage`, per-rail stats (returned / eligible / dropped reasons), `READY_ROW_MAX = 60`, Browse nas paging. The legacy `/api/search`
  stays for old clients: plain, theme and genre queries delegate to the new pipeline (up to 120 in one answer); structured queries keep the discover path
  without the 40 cut.
* `server/src/upstream/jellyfin.ts` `libraryAll`; `server/src/app.ts` routes.

Web:

* `web/src/pages/SearchMore.tsx`: `usePagedSearch` (debounce 150 ms, `AbortController`, stale answers ignored), `FilterBar` (Type: All / Movies /
  Shows / People; Place: Everything / In your library / Available to get; Sort; Genre, Decade, Rating), `ResultsList` ("N results", library and available
  counts, two windowed grids, load more), `ThemeChips`, `ThemeShelves` (empty Search: in-season shelf with See all, then every theme by group).
* `web/src/pages/Search.tsx` uses one paged call; testids kept. `web/src/pages/Theme.tsx` is `/theme/:id`. `web/src/styles/search-more.css`.
* `web/src/pages/Settings.tsx` Catalog coverage (admin only).
* `web/src/data/mock/searchMock.ts`: the same engine and page builder over the demo catalog (lazy chunk), `?synthSearch=N` pads it with N Christmas
  films and N/3 series, `?seasonDate=YYYY-MM-DD` fixes the date for seasonal Home.

## 3. Taxonomy (`shared/search/themes.json`)

92 themes: holidays 16, moods 10, occasions 9, plots 32, real 11, styles 14. Fields:

| field | meaning |
|-------|---------|
| `id`, `label`, `group`, `blurb` | identity and chip text |
| `aliases` | other names a person types ("xmas", "festive") |
| `strong` | words that count in any field (overview included) |
| `weak` | words that count only in title, original title, tags, keywords, collection |
| `genres`, `genreOnly` | genre names; with `genreOnly` the genre alone qualifies a title (horror, western, documentary ...) |
| `keywords`, `keywordIds` | TMDB keyword names (resolved to ids through Seerr and cached) and ids already known. Only `christmas` carries a verified id (207317); the rest resolve by name at runtime |
| `season: {from, to}` | MM-DD window; wraps the new year; evaluated in the America/Phoenix day. Christmas starts mid-November, Halloween in October |
| `kids` | `false` hides the theme and its landing page (403) on a kids profile |
| `related` | theme ids offered next |

To add a theme: append an object to `themes.json` (keep ids unique, lower-case, hyphenated). No code change; the tests in
`tests/unit/zk-search-engine.test.ts` check the count and that every `related` id exists.

## 4. Diagnostics

`GET /api/diag/catalog-coverage` (admin only; 403 otherwise; Settings > About > "Catalog coverage" shows it):

* `library.jellyfinReports` vs `library.searchable`: what Jellyfin says it holds vs what the index holds, and `library.dropped` (reason, count, examples:
  ghost = no TMDB id match, duplicate = 4K / HD pair, kids-disallowed).
* `library.fieldCoverage`: how many library items have an overview, tags, genres, people, studios, tagline, original title, TMDB id. A library with
  no overviews or tags is visible here, and explains why only the title matches.
* `rails[]`: for Home, Movies and Shows, every rail's `returned`, `eligible`, drop reasons, `seeAll`, `capped` (cap hit with no See all) and a sample.
* `themes`: count, in season today, keyword ids resolved and the names still unresolved.
* `notes[]`: plain-language remarks (for example, TMDB keyword discovery returned nothing).

## 5. Must be verified against the real NAS (not provable from fakes)

| # | Item | How |
|---|------|-----|
| 1 | Which scenario produced "12" (Seerr page 1 vs keyword discover cut at 40) | Open the admin readout, then search "christmas" and compare `sources.library` / `sources.obtainable` and `complete` (`GET /api/search/page?q=christmas`). On `rel-zj` the same query returns about 12 |
| 2 | Jellyfin `searchTerm` semantics and that `libraryAll` really returns every item (`TotalRecordCount`) | Readout: `jellyfinReports.total` must equal `searchable.total + dropped` |
| 3 | The library carries overviews and tags | `fieldCoverage`; if the counts are low, run a Jellyfin metadata refresh (the search can only match what Jellyfin stores) |
| 4 | TMDB keyword name resolution through Seerr `/search/keyword` (only `christmas` has a verified id) | `themes.keywordsResolved` and `keywordsUnresolved`; unresolved themes still work through their words and genres, but lose the TMDB membership |
| 5 | Kids profiles: an obtainable title with an unknown certification is dropped (fail closed) | Search "christmas" on a kids profile: fewer obtainable titles than the admin sees is expected |
| 6 | Library badges (4K, HDR) are absent on search cards because `MediaStreams` is not requested for the whole library | Look at a library card in results; request the field only if wanted (it makes the snapshot read slower) |
| 7 | Pool depth: "N+" means more obtainable titles exist upstream than were read | Press Load more; the count becomes exact when `sources.complete` is true |
| 8 | Index build time and memory with the real library size | `library.indexMs` in the readout |
| 9 | Seasonal windows on the TV (today is inside Thanksgiving and Diwali windows, so those shelves appear on Home only if they have 4 titles) | Look at Home on the TV after deploy |

## 6. Tests and checks (all run in `/home/claude/wt-zkc`)

* Unit: `tests/unit/zk-search-engine.test.ts` (23), `tests/unit/zk-search-page.test.ts` (7: paging adds up with no duplicates, library first, counts,
  filters, theme page sort, taxonomy size and season, seasonal rail kept whole).
* Contract / BFF with 200+ synthetic items: `tests/contract/zk-search.test.ts` (14), `tests/contract/zk-search-legacy.test.ts` (2).
  `tests/contract/bff.test.ts` was updated: the old assertion expected a Jellyfin `searchTerm` / `limit=30` call, which no longer exists.
* E2E (mock): `e2e/zk-search.spec.ts` (5): "christmas" counted and every page loads, library vs available split with filters, Browse by theme and the
  theme page, seasonal Home with See all, D-pad Down reaches the available titles. `e2e/audit-fixes.live.spec.ts` now intercepts `**/api/search/page?*`.
* `npm run typecheck`, `npm run lint:compat`: clean. `npx vitest run`: 3860 tests; the only failures in the first full run were the legacy baseline
  (superseded, see above), the bff assertion (updated) and one live-relay timing test that passed when run alone (machine load).
* `b5-app-layout -g 'tv1080|tv720'`: pass. The layout audit also caught the first version of the theme tiles (text floor, clamped blurb), fixed.
* Initial JS 246.3 KB gzip (limit 250), initial CSS 56.7 KB (limit 60): `tests/unit/budget.test.ts` passes. Tight: the engine, taxonomy and
  demo search are lazy chunks (`Search`, `SearchMore`, `Theme`, `searchMock`); do not import them from the entry.
* 'Native American Heritage Month' (`.bt-title`, 53>49 on the TV home audit, present because today is in November): fixed in `layout-floors.css`
  (three-line clamp and a line box that holds the glyphs).
* Screenshots: `docs/search-coverage-2026-11-06-shots/` (Search empty / themes, "christmas" results, theme page at 1920x1080 layout=tv, 1280x720
  layout=tv, 390x844), taken from the mock build with `?synthSearch=60&seasonDate=2026-12-05`.

## 7. Decisions taken (recommended options)

* "In your library" means playable now (`ready` or `partial`); everything else is "Available to get".
* A theme landing page and Search both list library titles first.
* The legacy `/api/search` stays (old clients), delegating to the new pipeline.
* Home shows up to two in-season shelves, each only when it has at least 4 titles.
