# Sports screen audit

`sports-screens.spec.ts` screenshots the sports hub, league tabs and a game page in the TV (1920x1080, layout-tv) and phone (390x844) layouts against the mock data. It is a design-review aid, not part of the suite.

Run it by copying it next to the other specs (Playwright's testDir is `e2e/`), then:

    cp scripts/sports-audit/sports-screens.spec.ts e2e/_sports-screens.spec.ts
    npx playwright test e2e/_sports-screens.spec.ts --project=mock
    rm e2e/_sports-screens.spec.ts

Pictures land in `test-results/audit/`.

## Layout audit (sports-layout.spec.ts)

`sports-layout.spec.ts` walks every sports page (hub, each league tab, game, team, player, event, F1 analytics, Olympics, the NCAA bracket) at six viewports
(`tv1080`, `tv720`, `desk1080`, `tablet`, `phone`, `small`) and measures, per page: horizontal overflow, the 96px / 54px TV safe zone, the phone gutter, overlapping text boxes,
clipped or ellipsised text, the text floors (28px figures / 22px labels on a 1080p TV, 15 / 19 at 1280, 14px elsewhere), 44px touch targets, card radii, layout shift and the D-pad focus ring.
The measuring code is `e2e/support/sportsLayout.ts`; the gate that runs in the suite is `e2e/r47-sports-layout.spec.ts`.

    cp scripts/sports-audit/sports-layout.spec.ts e2e/_sports-layout.spec.ts
    AUDIT_VP=tv1080,phone AUDIT_PAGE=atp E2E_PORT=47100 E2E_LIVE_PORT=47101 npx playwright test -c playwright.local.config.ts --project=mock e2e/_sports-layout.spec.ts
    rm e2e/_sports-layout.spec.ts

Pictures land in `test-results/audit/<viewport>-<page>.png` and the numbers in `report-<viewport>.json` (`AUDIT_VP` / `AUDIT_PAGE` narrow the run; both default to everything).
Known by-design exemptions: rails and any horizontally scrolling strip run to the screen edge; hover-only rail arrows overlap their rail; the ten form bars on the player page are not 44px wide.
