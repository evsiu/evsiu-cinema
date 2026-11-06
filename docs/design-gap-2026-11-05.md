# Design gap analysis, 2026-11-05

Branch `design-gap` (from batch16 e8fe963). Designs: "Sports Studio and refinements" (M9sDuFtwL6749AVWEkivGi) and "app-wide look" (ShgQvHKsmXF3o655x9UWMD).

## Why the user sees the old look (root causes)

1. The Studio design was never implemented. No page, class or token from the Studio canvas existed in the repo: no Barlow Condensed numerals/caps, no `#080b10` ground with accent `#8ec1ff`, no silhouette pop-out cutouts, no team-colour wash, no momentum bar, no glass tiers. Earlier batches restyled the older "sx2" look only. This is the main cause, and it is the same on every device.
2. The app-wide tokens (type pairing, pill top bar, white focus ring, plates for settings rows) were never applied; the app still used Jost/Roboto and the old nav.
3. Not a cache problem. `sw.js` is network-first for navigations and hashed `/assets/*` are immutable; the BFF sends `ETag` + `no-cache` for index.html. A stale shell is only possible with the BFF process keeping an in-memory index.html after a web rebuild (restart the server after deploying).
4. Not a flag problem. fx lite/full and `layout-tv` change sizes and effects but both used the same old look. Mock-only features were not involved.
5. Roboto-only / weight <= 500 rules: `.sx2 * { font-weight: 400 !important }` flattened every numeral, so even where a bold face was available it rendered thin.

## What changed

- Fonts: Barlow Condensed 500/700 and Inter 400/500/700 bundled as woff2 (`web/src/styles/studio-fonts.css`). Chromium 85 safe, no weights above 700.
- `studio.css`: night tokens, display/UI font tokens, uppercase titles, pill top bar with solid active tab, white focus ring + scale, settings plates.
- `sports-studio.css`: Barlow numerals under `.sx2`, hub title and section headings, the Studio live hero card (`StudioLiveCard`: wash, jersey/code watermark, cutout, badge, clock, score, momentum bar), plates, My teams cutout cards, phone breakpoints, TV size floors.
- `sports-studio-league.css`: page wash, league header (tile, caps h1, accent kicker, pill chips, red live pill), day pills, featured game as Studio card, caps block headings.
- `sports-studio-pages.css`: team hero cutout, game hero with flanking cutouts and 8.6rem score, player name in Barlow caps, event tables.
- `components/studioCards.tsx` (new): `Cut`, `sideCode`, `scoreShare`, `BoardInner`, `StudioLiveCard`. The cutout shows the team code, never an invented jersey number. The momentum bar is the score share and is hidden when scores are hidden or the game is pre.
- `sportsHome.tsx`, `leagueParts.tsx`, `leaguePage.tsx`, `TeamPage.tsx`, `GamePage.tsx`, `athlete.tsx`: use the above. Test ids and focus keys kept.
- Initial JS stays about 241 KB gz (budget 250).

## Design element to implemented to fix

| Design element | Before | After |
|---|---|---|
| Barlow Condensed caps titles and numerals | no | yes (bundled font, selector list) |
| Inter body | no | yes |
| bg #080b10, accent #8ec1ff, live #ff5a5f | no | yes (tokens) |
| Pill top bar, solid active tab | no | yes |
| White 4px focus ring + scale 1.04 | partial | yes on tabs, buttons, chips, cards |
| Sports hub live hero card (wash, watermark, cutout, momentum) | no | yes, first 3 live games |
| My teams cutout cards | no | yes |
| League header tile + caps h1 + accent kicker | no | yes |
| League day pills, featured game card | partial | yes |
| Team hero cutout + colour wash | no | yes |
| Game hero flanking cutouts, big score | no | yes |
| Player hero (cutout bust fallback, caps name) | partial | yes |
| Glass tiers G0/G1/G2 plates | partial | plates on hub, league, team, player, settings |
| Standings/leaders/news boards | old | type and plates only; layout unchanged |
| F1, golf, tennis, MMA, Olympics | old | type, headings, table caps only |
| Cricket, modules, NewElements, Refine punch-list | old | not done beyond global type and colour |
| Real portrait photography / silhouette art from the design | no | not possible: design art is placeholder; busts are CSS |
| Phone boards A-G, BeforeTv/BeforePh | partial | sports hub phone rules (snap scroll, 2-col plates); other phone boards unverified |

## Not finished

- Event pages (F1, golf, tennis, MMA, Olympics), cricket, modules and the NewElements/Refine punch-list only got the global typography and colour pass, not their layouts.
- App-wide boards for Home, Movies, Shows, Title, Live, Search, MyList, Profiles, PlayerTv, Prepare were only given the global tokens, nav and focus treatment.
- The two canvases disagree on whether non-sports pages are restyled; the newer Studio canvas was followed.
- Remaining visual nits: league standings aside shows a double panel; cutout heads can touch the tabs row at 1280 wide.
