# Seasonal and holiday tiles: no heading, centred, name fitted to the tile (2026-11-06)

Branch `zk-seasonal` (from `rel-zj`). Not deployed.

## What changed
- The Home season / holiday row has no heading any more (`SeasonShelf` in `web/src/components/Brands.tsx`); the section keeps `aria-label="Seasons and holidays"`.
- The tiles are centred in the row: `web/src/styles/seasonal-tiles.css` gives the first tile `margin-inline-start:auto` and the last `margin-inline-end:auto`.
  When the tiles fit, the free space splits equally; when they overflow, the auto margins collapse to 0 and the row scrolls from its start as before
  (no `justify-content:center`, so no unreachable left overflow and nothing that old TV webviews lack).
- The name is fitted to the tile: `web/src/components/seasonFit.ts` (`fitLabel`) returns font-size / tile-width from the name's character count and word count
  (1 line, or 2 lines at the most balanced word break, whichever is larger; capped at 11.5% of the tile width and by the 35% height budget).
  The tile carries it as `--bt-r`; CSS multiplies it by the tile's width token `--bt-w` (no container-query units) and floors it (12 px; TV 22 px at 1080p, 15 px at 720p, the existing `--tv-lab`).
- The label strip is capped at `max-height:35%` of the tile; the art-derived scrim (`seasonTone.ts`, `--st-rgb/--st-a`) is unchanged.
  Weight 500, tracking -0.01em, `text-wrap:balance`, 2-line clamp as the last resort; the full name is in `title` and `aria-label`.
- The title box has `padding-bottom:.2em; margin-bottom:-.2em`: the glyph extent runs ~0.17em under the line box, which made `scrollHeight > clientHeight` (the old `h 53>49` clipped-text finding at 1080p TV).
- TV 1080p seasonal tiles are 19.5rem wide (they were 15.2rem): a 22 px two-line name cannot fit in 35% of a 137 px tile.
- The second text line ("In season now" / "This season") is visually hidden (still read by screen readers and `data-testid="season-line"`); a "coming up" tile shows a small chip top-right ("In 11 days", "Tomorrow").

## Test hook
`?seasonFx=<n|all>` (mock source only; the live source defines `getSeasonalFilled`, so it is ignored there) replaces the row with the first n synthetic tiles
(`seasonFixtures.ts`): Halloween, Thanksgiving (coming up), Christmas, Native American Heritage Month, Lunar New Year, Fourth of July Weekend, Black History Month.

## Tests
- `tests/unit/season-fit.test.ts`: length -> size mapping, 1 vs 2 lines, caps, height budget, floors.
- `e2e/zk-seasonal-tiles.spec.ts`: at tv1080, tv720, tablet 820, phone 390: no heading, centring for 1/2/3/5 tiles (bounding boxes), no clipping, label <= 35%, floors, full name in title/aria, D-pad reaches all 7 tiles of an overflowing row.
- `e2e/r13-brands.spec.ts` D-pad test adapted: the row is centred, so Down from its first card lands on the house nearest below it (not always the first); and the pointer is parked off the row (hover focuses).
