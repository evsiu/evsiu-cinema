# Sports hub, watch and league redesign (branch sports-league)

## Goals
A faster, calmer sports hub; a Watch view that plays what is live; league pages that read like a masthead plus tabs
instead of a long scroll. Fire TV (Chromium 85) first, phone must work, hide-scores respected everywhere.

## Options considered
1. Hub structure
   - A: keep one long page of lanes (rejected: many half-empty rows, 8+ requests on open).
   - B: two views, Watch and Leagues (chosen: keeps existing testids, one timeline, slim channel chips).
   - C: a tab per sport (rejected: too many D-pad stops).
2. Watch
   - A: poster rails of live games. B: stage with a live rail and one muted preview (chosen; one preview stream
     at most on TV, 500 ms dwell so skimming never opens a stream, OK plays full screen).
3. League header
   - A: giant hero (rejected: pushed content below the fold). B: compact masthead + sticky tabs/day strip (chosen).
4. Scores
   - A: separate live / upcoming / final rows. B: one merged "Live & upcoming" grid, capped at 24 cards (chosen).
5. Standings
   - A: plain table. B: table + qualification bands (ESPN `note`), L10 meter, streak tone, rank movement,
     team colour edge (chosen; all from real ESPN fields, optional so nothing is invented when absent).
6. Efficiency
   - One shared `useAround` fetch, one shared 30 s clock (`useNow`), memoised GameCard, DVR fetch gated to the
     overview, news and leaders fetched when near the screen, long rails capped around 20 cards.
7. Motion: transform/opacity only; prefers-reduced-motion disables animation.

## Data additions (all optional)
- `StandingRow.note` and `l10` from ESPN standings.
- Team colours from `/teams?limit=500`, fetched at most daily, failures swallowed.
- Pure helpers in `shared/sports-ui.ts` and `shared/sports-live.ts` (`pickHeroes`, `stageItems`), unit tested.

## Constraints kept
No aspect-ratio, :has, :is/:where, container queries, dvh or Array.at. Existing testids kept. Kids profiles get no sports.
GamePage, PlayerPage, TeamPage and ShotMap untouched.
