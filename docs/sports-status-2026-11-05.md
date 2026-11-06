# Sports status, 2026-11-05 (batch 13)

**In three lines**
1. Every sport now has a scores page, a standings page, a game or event page, team pages, player pages and the .sx2 look (thin type, glass tiers, 96px TV safe zone).
2. New this batch: rugby (union and league), a cricket page, soccer and rugby match rail, baseball and hockey final depth, large athlete cutouts, odds line movement.
3. Not buildable without a data source: Olympics live results, cricket live scores, F1 and golf team pages (no teams in the feed). Details below.

Legend: **built** / **partial** / **not built**.

## Page types by sport

| Sport | Scores | Standings / rank | Game / event | Team | Player | Cutouts | Live visual |
|---|---|---|---|---|---|---|---|
| Basketball (NBA, WNBA, NCAA) | built | built | built | built | built | built | shot chart, quarters |
| Football (NFL, NCAA) | built | built | built | built | built | built | drive chart |
| Baseball (MLB) | built | built | built (diamond, inning by inning) | built | built | built | diamond, pitch map |
| Hockey (NHL) | built | built | built (rink, period by period) | built | built | built | rink shots |
| Soccer (EPL, MLS, UCL ...) | built | built | built (match rail) | built | built | built | match rail |
| Rugby union and league | built | built | built (halves, tries on the rail) | built | built | built | match rail |
| F1 | built | built | built (podium cutouts) | partial (constructors in standings, no team page) | built | built | grid and gaps |
| Tennis (ATP, WTA) | built | built (rankings) | built (face-off cutouts) | not built, tennis has no teams | built | built | set scores |
| Golf (PGA) | built | built (FedExCup) | built (podium cutouts) | not built, golf has no teams | built | built | leaderboard |
| MMA (UFC) | built | built (by weight class) | built (corner cutouts) | not built, no teams | built | built | bout card |
| Cricket | partial (live scores from ESPN header feed since batch 17, plus Cricsheet recent results) | not built | built (innings summary) | not built | not built | not built | not built |
| Olympics | partial (past medal tables, LA 2028 schedule, no live results) | partial | partial | not built | not built | not built | not built |

## Why the gaps

| Gap | Reason | What it would take |
|---|---|---|
| Cricket standings, teams, players | Live scores are now wired (batch 17, `kind=cricket-live`, ESPN scoreboard header feed). Standings, teams and players are still not in any free feed we found. | A licensed cricket API |
| Olympics live results, athletes | Past medal tables and the LA 2028 schedule are wired from Wikipedia (batch 17). Live results during a Games and athletes have no free keyless feed. | A feed from the games organiser |
| F1, tennis, golf, MMA team pages | These sports have no team entity in the feed. Constructors are shown in standings. | Nothing, by design |

## Cross-cutting features

- [x] Thin Apple-TV type: light and regular weights, numerals light, headings medium (`sports-b5.css`).
- [x] Large athlete cutouts through the signed `/api/img/portrait` route. A miss, or any kids profile, shows an initials silhouette of the same size, so nothing shifts.
- [x] Odds line movement (spread, total, moneyline, open to now): per-profile switch, off by default, never for kids, hidden when scores are hidden, stripped server-side by `gateMarket`.
- [x] Match rail for soccer and rugby: goals, penalties, tries and cards on the 90 minutes, steppable with the remote.
- [x] Chromium-85 safe: no `aspect-ratio`, `:has`, `color-mix`, `inset`; motion is transform and opacity only.
- [x] All new code is lazy and route-level; the initial bundle is unchanged.

## Checked

- Layout audit: 36 new and changed pages at six viewports (TV 1080, TV 720, desktop, tablet, phone, small phone), default and quiet day. No overflow, overlap, clipped text, or text below the floor (22/28px on a TV, 14px elsewhere, 44px tap targets).
- The audit gate `e2e/r47-sports-layout.spec.ts` now lists the new pages. Behaviour is covered by `e2e/r48-sports-b5.spec.ts` and `tests/unit/sports-b5.test.ts`.
- Screenshots were read by hand at TV 1080, TV 720, tablet and phone.

## Next

1. Pick a cricket data source if live cricket matters.
2. Decide whether Olympics needs a games-window feed.
3. Deploy: the new design is on this branch (`batch13`), not on the NAS yet.

## Batch 17 update (free keyless sources only)

Live cricket, UFC round state, Olympic medal tables and the LA 2028 schedule are wired. Details, cache, kill switches and what was live-verified versus not: `docs/sports-data.md`, section "Batch 17". The UFC in-progress round state is the one path not yet seen against a live card.
