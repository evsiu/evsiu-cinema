# Sports player and team pages: redesign notes

Files: `web/src/pages/PlayerPage.tsx`, `TeamPage.tsx`, `web/src/components/athlete.tsx` (count-up, cutout, radar, mirrored bars, split averages), `web/src/styles/athlete.css`.
Rules: Chromium 85 safe (no aspect-ratio, :has, :is, color-mix, backdrop-filter; team colours reach CSS as `rgba(var(--ar), .x)` triplets), only transform and opacity animate, text 1.5rem on the TV layout, tabs with no data are not shown, D-pad via Focusable/FocusSection.

## Player
**Hero** (options: A centred cutout with name below; B text left, cutout centre, radar right; C full-bleed cutout with text over it). Chose B: the name needs room on a 10-foot screen and the cutout (ESPN 600x436 bust PNG) fits a centre column. Layers: team gradient wash, 12% jersey-number watermark, cutout standing in front, the stat strip overlapping the cutout's lower edge. Fallbacks: headshot in a circle, then initials. Colours too dark or too white fall back to the alternate colour.
**Season strip** (options: tiles inside the hero; separate row; overlapping card). Chose the overlapping card: 4 to 6 count-up numerals with league rank chips.
**Overview** (options: single column; bento; 8+4 grid). Chose 8+4: form bars with average line next to a next-game card, then Latest and Honours halves, then headlines.
**Game log**: full table, result dot, chart column highlighted, rows open the game.
**Splits**: season/career rows, plus home-vs-away and wins-vs-losses as mirrored bars computed from the last 20 games (columns that are all numeric only; needs 2 games per side).
**vs League** (options: percentile bars only; radar only; radar + mirrored bars). Chose radar + mirrored bars, linked: focusing a row lights its axis. Data is real: ESPN's qualified-player table (NBA, WNBA, NHL skaters, MLB hitters), percentiles and averages computed in `compareToLeague`. Not shown when the player is not in the table or for leagues without a clean table (NFL, soccer).
**Bio**: fact cards.

## Team
**Banner**: gradient from both team colours, ghost logo, big record, streak chip (only when scores are shown), arena, next/live game card. Options: record in a stat strip vs inline; chose inline.
**Overview**: top-4 numbers, form bars (scores shown only), coming up / last results, headlines.
**Schedule** (options: one chronological list; month grid; two columns). Chose two columns, upcoming and results, with vs/@ and W/L chips.
**Roster** (options: dense list; cutout cards; photo wall). Chose cutout cards over a team-gradient with number watermark, group chips (guards, offense, ...), injury badge.
**Stats** (options: tiles; table; bars from the league median). Chose rows with a bar growing from the median, from rank and the league's team count (`LEAGUE_TEAMS`); leagues missing there show the rank chip only.
**News**: team headlines (new `news` field).

## Data additions (all optional)
`PlayerPage.posAbbr`, `vsLeague`; `TeamPage.alt`, `venue`, `news`; `RosterPlayer.status`; game log kept to 20 games. Server: `normalizePool`, `compareToLeague`, team news fetch.
Mock: headshots use `/silhouette.png` (generic bust) so the demo shows the cutout layout.
