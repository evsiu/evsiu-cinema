# Batch 17: Hold-Select on more tiles, hold speed per profile, liquid tab indicators

## 1. Hold-Select (same holdKeys / subtile mechanism, no new backend)
New kinds in `web/src/components/subtileRegistry.ts` (a tile opts in with `useSubtiles(kind, ctx, title)`):
- `sportGame`: GameCard (league pages), Home band card, My teams tile, Tonight row, ticker chip. Watch (when a channel carries it), Open game / event, Follow / Unfollow each side (`settings.favoriteTeams`, team sports with a team id), More <league>.
- `profile`: Who's watching tiles. Switch to X (the page's own PIN / admin handlers), Manage profiles (admin PIN).
- `channel`: Live -> Channels tiles. Watch, Favorite (`setChannelFavorite`), Record this (not on kids; not on a placeholder block).
- `guideCell`: the guide is one focusable with a virtual cursor, so the host is the grid and `useSubtiles(..., { anchor: '.gp.focused' })` points the layer (spotlight and placement) at the focused cell. Watch now (if airing), Programme details (the sheet; `GuideGrid.onSheet`), Record / Cancel recording / Record every new episode, Favorite. A pointer press on a cell focuses it first.
`SubtileEnv` gained `setChannelFavorite`, `record`, `cancelRecording`, `favoriteTeams`, `setFavoriteTeams`.

## 2. Hold speed per profile
`Settings.holdMs` (350 / 450 / 600). `shared/hold.ts` holds the speeds, the default and the validation. `PUT /api/settings` answers 400 for any other `holdMs`; `GET` drops a stored invalid one. Missing = 450. A profile without one adopts this device's old local value once (LiveSource / MockSource `getSettings`). `AppProvider` feeds the detector from `settings.holdMs`; the Settings row saves through `setSettings`. Tests: `tests/contract/b17-hold-speed.test.ts`.

## 3. Liquid-gooey on the Live and Sports tab indicators
`SegGoo` (`web/src/fx/Libs.tsx`) draws the same lazy `GooeyTabsImpl` behind `.seg.on` in the Live tabs, Sports Home / Watch / Leagues and a league's tabs. Same gate as the other pieces (`useCanAfford`: Effects = Full, not TV). Nothing is rendered otherwise.
Spec: `e2e/b17-holdsel.spec.ts`.
