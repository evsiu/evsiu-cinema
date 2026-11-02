# Sports game page redesign (round 43)

The project research docs were not readable from this worktree (no Projects tool), so the brief was taken from the task text.

## Layout (all states)
Hero, then LiveRail, then a sticky tab bar, then a two-column Overview (main 1.28fr / side 1fr; one column under 860px). Columns are stacks, not grid rows, so a tall panel on one side no longer leaves gaps on the other (the old spacing complaint). Gap is 1.6rem on the web and 2.2rem on the TV.

## Options considered per area (chosen marked)
- **Hero**: (a) flat dark with logos; (b) **split radial team-colour gradient + faded logo watermark + 6.4rem tabular numerals, state pill with live pulse, countdown pre-game, network chips**; (c) full-bleed arena photo (no licensed imagery, rejected). Colours are rgba() computed in JS (no color-mix on Chromium 85); near-black teams are lifted, near-identical pairs get a contrasting home colour.
- **Tabs**: (a) chips in flow; (b) **sticky chip bar (solid gradient on TV, blur off the TV)**; (c) left rail (collides with the TV sidebar). Lineups/Standings tabs rejected: ESPN's summary has no usable lineup for most sports (box score covers it) and the standings block is a stub.
- **Overview per state**: pre = countdown, predictor, odds strip ("For information only"), last five, head to head, players to watch, season averages. Live = Live-now card (last play, situation), win-probability, line score, latest scoring, performers. Final = recap, win-probability, line score, performers, scoring summary, stat preview.
- **Win probability**: (a) static area; (b) **area + scoring-play dots (HTML dots over a stretched SVG so they stay round), scrub with D-pad left/right, pointer, or Previous/Next chips, readout with period, clock, score, play and win chance**; (c) separate scrub bar (more focus stops). Dots shrink when there are more than 30 scoring plays (basketball).
- **Team stats**: (a) paired bars; (b) **mirrored bars growing from the centre, label centred, leader highlighted in team colour, trailing bar dimmed, lower-is-better for turnovers/fouls/penalties**; (c) radar (unreadable).
- **Top performers**: (a) list rows with circle faces; (b) **cutout cards on team-colour gradient, ESPN PNG headshot bottom-right, circle with initials when the image is absent**; (c) horizontal carousel (hides data). First 3 categories, then "All N categories".
- **Plays**: (a) one list; (b) **Scoring / All plays filter, period headings, scoring rows tinted by team, 30 per page with "Show more"** (focusable rows so the D-pad scrolls); (c) tabs per period (extra stops).
- **Box score**: (a) per-team scrolling grid; (b) **same with a sticky first column, zebra rows, team switch with team-colour underline**.
- **Shot map**: stays its own tab (it needs width); tab says "Spray chart" for baseball.

## Spoiler rules (unchanged in effect)
With scores hidden for a started game: no score, winner styling, recap, win probability, line score, plays, box score, performers, shots, series or the stat preview. Matchup, team stats tab and Game info behave as before.

## Data (optional fields only)
`winProbMarks` (scoring plays located on the win-probability line via the feed's playId), `allPlays` (last 200), `live` (last play + situation lines), `info.broadcasts`. Fixtures: `sum_nba_final`, `sum_nhl_final` (real ESPN, trimmed). ESPN publishes no win-probability for NHL, so hockey shows no chart.
