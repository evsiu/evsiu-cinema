# Title colour audit

Runs the app's one title-colour rule (`web/src/fx/loaderPalette.ts` `analyseRgba`, read from `titleColourArt`) over real art from a running
evsiu Media and reports how it behaves. Read-only: it signs in to the first open profile, reads pages, downloads the 96 px art the app
itself samples, and signs out. The art stays on your machine (`local/` is gitignored).

1. `node scripts/colour-audit/collect.mjs` (reads `NAS_IP` from `local/network.env`, or `BASE=http://host:8473`) -> `local/colour/art/*`, `manifest.json`
2. `node scripts/colour-audit/sample.cjs local/colour` draws every picture at 24x24 in Chromium, exactly as `fx/artPalette.ts` does
3. `npx tsx scripts/colour-audit/report.ts local/colour` prints the numbers

12 Dec 2026, 5,493 pictures (1,732 posters, 1,810 backdrops, 1,951 logos):

| check | before | after |
| --- | --- | --- |
| same title, poster vs backdrop disagree (>45 degrees or one grey) | 42% of titles | 0 (one picture per title) |
| art judged "no colour" | 24.0% (1 in 3 of those were muted colour grades) | 12.7% (true black and white, white, black) |
| hue rounded to a 30-degree step (median / p90 error) | 7.4 / 13.2 degrees | 0 (weighted average) |
| progress fill fails 3:1 where the default fill passed | 391 of 3,093 tiles | 40 |
| loader main colour under 3:1 on black | 0 | 0 |

The unit test `tests/unit/colour-rule.test.ts` pins the same cases with synthetic art so CI checks them on every change.
