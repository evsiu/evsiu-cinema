# Batch 16: what changed and why (one note per fix)

## 1. Resolve-ahead is called by the UI
`shared/resolve-ahead.ts` (pure targets + a 10 min memo) and `web/src/data/resolve.ts` call `POST /api/resolve` (search + verify, **grabs nothing**).
Title page open, Play focused (dwell), Home rows (first two Up Next / Continue / My List cards, after 1.5 s), Player (next episode, and the item about to play).
Tests: `tests/unit/b16-resolve-ahead.test.ts`.

## 2. Batch 5 leftovers
- creditsAtSec is a column on the ledger row (`progress.credits_at_sec`, migrated with ALTER TABLE) and survives a merge.
- Janitor second guard: `keepEntries(sinceDays, now)` (the ledger's in-progress + up-next list) holds a deletion. It is asked for the janitor's own idle window and clock, so a title idle longer than the policy says still leaves.
- U3: a series-only match (Seerr-built seasons) is "on demand", never a Ready episode. P3: one `get.episode` for prewarm + Play (Coalescer, 3 s). P2: a Jellyfin "Played" without a date counts as watched but never feeds Up Next / Recently played (pinned by test).
- Prepare: "Importing" and "That source didn't work / Try another source" states (`prepareNotice`).
- Layout, measured: Shows badge (NETFLIX chip vs availability mark) now one `--chip-h`; seasons shelf title 2 px above tiles -> same gap as other rows. Gear and toggles were already centred (within 0.01 px): no change.
- Home Live band shows the dock's counts (`DockCounts`), the "yours" mark is a star.

## 3. Sports
Dock panel closes on Back / Escape and returns focus to its segment. Home "My teams" with followed teams; `?mockFollow=1|0` gives a followed-team day in the mock. Spec: `e2e/b16-sports.spec.ts`.

## 4. Android onPause
`MainActivity.onPause`: when the in-page player (`/play`) is showing, the `<video>` is paused before the WebView is frozen, so the saved position is the one it resumes from. Not compiled here (no Android toolchain in this environment); change is five lines using symbols already imported in the file.

## 5. Dead channels
`shared/channel-health.ts`: two failures in 10 min (or "every stream down") mark a channel dead for 10 min, doubling to 6 h; a first segment clears it; nothing is stored on disk.
Hooks: relay first-segment 404 is retried once, then counted; `/api/play` for a channel retries once on 5xx, then counts; all-streams-failed counts at once. The guide marks `dead`, greys the tile, lists it last (a favourite stays in place), the dock timeline leaves it out. A press is still allowed (it is a fresh probe).
Tests: `tests/unit/b16-channel-health.test.ts`, `tests/contract/b16-dead-channels.test.ts`.

## 6. Flaky tests: root causes
- `r12-janitor` "Storage on the NAS": the fake Radarr seeded Meridian 2 days ago but unstarted titles now leave after 24 h (JANITOR_UNSTARTED_H) -> it was already due. Seed is 6 h ago.
- `c8-player.live` :44: "Ask before resuming" has been opt-in since the TV auto-resume change; the spec expected the prompt without opting in. Also: recovery position is the `<video>` time (segment-aligned), so the 30:00 check allows 10 s; the "Preparing" check follows the fast no-release state (`data-verdict="no-release"`).
- `round2` avif: a cold miss answers the original while encoding when the encode is slower than IMAGE_ENCODE_WAIT_MS (a loaded CPU). The test asks again until the variant is served.
- `r43` "lower rail": the "before" snapshot was taken after a fixed sleep, mid-settle. `settled()` reads twice 250 ms apart. The sports-hub case used keys (`SW-n`) that the Home redesign renamed (`HB-n`).
- Not reproduced after the above: `r45` iPad 3 px, `r42` /live (both pass in a full spec run). Still failing, and failing the same on the batch11 tip: r43 "home: scroll down ... Back" (restore overshoots by 60-260 px), "held D-pad" (context destroyed by a navigation).

## 7. Game route wiring
`tests/contract/b16-sports-game-route.test.ts` fakes ESPN + Open-Meteo at the fetch: models only with prob=1, weather only for open-air, unfinished games, none for finished / indoor, kids profile gets 403 and no upstream call.
