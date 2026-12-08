# F1 and Olympics pages (round 44, branch f1)

## Goals
Bring the F1 and Olympics pages into the league-page language (masthead, cards on a quiet surface, big tabular numerals, one accent),
usable on Fire TV (D-pad, 10-foot sizes) and at phone width. No new APIs.

## F1
- Masthead: next race (countdown, next session in the viewer's local time, LIVE while a session runs) beside the latest race
  (podium and fastest lap; "Result hidden" under hide-scores).
- Not spoilers, so always shown: next race, race-weekend sessions, circuit card, calendar. A calendar pick (D-pad Enter) switches
  the weekend and circuit card to that round.
- Behind the veil (hide-scores): points race, drivers (movement arrows vs the table before the last round), constructors (same),
  top three, latest result (gap, FL badge, places gained) and the starting grid.
- Data: only what `server/src/sports/f1.ts` already fetched. New fields are folded from the same Jolpica responses: schedule session times
  (`FirstPractice`, `Qualifying`, `Sprint` ...), race `time`, circuit lat/long and locality, per-round constructor points, `FastestLap.rank`.
  The "qualifying grid" is the race's starting grid (`grid` on each result): Q1/Q2/Q3 times are a separate endpoint and are not fetched.
- Pure helpers: `shared/f1-ui.ts` (movement, sessions, grid, fastest lap, countdown), tests in `tests/unit/f1-ui.test.ts`.

## Olympics and Paralympics
- ESPN has no Olympics feed, so there is no medal table. Nothing is invented: `shared/olympics.ts` holds the IOC calendar
  (LA 2028 and its Paralympics, French Alps 2030 and its Paralympics, Brisbane 2032).
- Out of season: countdown to the next Games, a calendar to switch between Olympics and Paralympics countdowns, the sports
  programme (Summer / Winter toggle), plus the guide's Olympic coverage when any airs.
- In season: "Day N of M" replaces the countdown, coverage is "Today's coverage".
- If the calendar runs out the page says so instead of rendering empty.
- Batch 17: two sections between the coverage and the programme. **Medal tables** of completed Games (chips switch Milano Cortina 2026, Paris 2024, Beijing 2022, Tokyo 2020 and the Paralympics; top 10 with "Show all"; hidden with hide-scores). **Los Angeles 2028 schedule**: a strip of July 10 to 30 with the gold-medal events per day, the selected day lists the sports competing (Pacific time). Both read `/api/sports/open` (Wikipedia, see `docs/sports-data.md`) and have an inline "unavailable" note; there is still no live results feed during a Games.

## Constraints kept
No aspect-ratio, :has, :is/:where, container queries, dvh, Array.at; no color-mix or inset in new CSS; transform/opacity only.
