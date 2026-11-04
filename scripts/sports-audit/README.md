# Sports screen audit

`sports-screens.spec.ts` screenshots the sports hub, league tabs and a game page in the TV (1920x1080, layout-tv) and phone (390x844) layouts against the mock data. It is a design-review aid, not part of the suite.

Run it by copying it next to the other specs (Playwright's testDir is `e2e/`), then:

    cp scripts/sports-audit/sports-screens.spec.ts e2e/_sports-screens.spec.ts
    npx playwright test e2e/_sports-screens.spec.ts --project=mock
    rm e2e/_sports-screens.spec.ts

Pictures land in `test-results/audit/`.
