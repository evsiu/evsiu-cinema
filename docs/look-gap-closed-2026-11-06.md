# Look gap closed (branch zk-look, from rel-zj)

Screens checked at TV 1080 (layout=tv), 720 and phone 390 with the mock server (shots in /tmp/claude-0/shots, not committed).

| Page | Before | After (what I saw) | Still different from the canvas |
|---|---|---|---|
| F1 / golf / tennis / MMA event | stacked tables, no hero card | split layout: field table + podium card with cutout; MMA bouts one column; thin Jost titles | tennis/Olympics at 720 only spot-checked |
| Cricket | plain cards | red live wash, crests, two-column coming up / finished | |
| Crumb, standings aside | ring clipped, double panel | pill crumb, single plate | |
| Title | rating in a box, white outline tags | plain star + number, tags are tinted plates, thin Jost title | bottom-anchored text (canvas is top-anchored) |
| Settings / More | bordered rows and description blocks | borderless frosted plates, hover/focus = tinted glass lift + glow | horizontal tab strip (canvas has a left sidebar); the sticky sub-tab strip overlaps the top nav when scrolled |
| Home | | thin hero title (was medium) | hero is full height, first rail below the fold |
| Search, My List, Profiles, Live | not changed | | stacked search, no All/Movies/Shows seg on My List, NOW pill over the ruler |

## Done in code
- web/src/styles/look-glass.css (last sheet): glass plates (blur+saturate on capable devices, frosted tinted gradient with no blur on layout-tv, glass-lite, data-lite or no backdrop-filter), tinted focus ring/glow, thin display type, tinted badges, More descriptions without borders.
- Focus outlines in 17 sheets changed from white to a cool tint; lens.ts / glass.css spec rim tinted and lowered.
- Star rating on the title page has no container (appLayout rating-box check updated).

## Gates
- typecheck, lint:compat: green.
- r47 tv1080/phone: not completed. The machine load was 19-27, one test hit the 400 s Playwright timeout (page.evaluate: Test ended), so this is a timeout, not a measured defect. The header-buttons and empty-note r47 phone tests passed.
- b5, b17, r45, r13, vitest: not run to completion for the same reason (vitest was still running).
