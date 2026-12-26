# Position restore audit: cursor (D-pad focus) and scroll across every navigation path

Round 43. Branch `restore-position`. Code: `web/src/nav/posStore.ts` (pure store + restore plan, unit-tested in
`tests/unit/pos-store.test.ts`), `web/src/nav/restore.ts` (DOM side), wired in `web/src/App.tsx`, `nav/spatial.tsx`, `components/cards.tsx`.
Tests: `e2e/r43-position-restore.spec.ts` (every path below, run against the mock build).

## In 3 lines

1. Before: only the *poster card a title was opened from* was remembered (`nav/flip.ts`), and only for Back from a `/title/*` page. Every other
   page, tab, rail and scroll position was thrown away, and the router shell scrolled to the top on every route change.
2. Now: every page visit has a snapshot (page scroll, scrolled rails and lists, the D-pad key, the page's own selections) that is saved
   cheaply while you move and restored on history Back / Forward and the in-app Back key. A new page, and any page opened by a tab
   press (15 Dec 2026), starts fresh.
3. It is bounded (60 snapshots, 12 hours), never restores into content that is gone (nearest valid key, clamped offsets) and gives way
   the moment you press a key.

## 1. How focus and scroll were saved before (inventory)

| Mechanism | Where | What it kept | Limits |
|---|---|---|---|
| `last` card key | `nav/flip.ts` (`flipFrom` on a card press, `flipBack` on Back) | the focus key of the card a **title** was opened from; reverse zoom | only `/title/*` -> non-title Back; card must be mounted (Home rows mount 8 cards, so any card past the 8th was gone: Back landed on the hero); no scroll offset, no rails |
| `Shell` effect | `App.tsx` | -- | `window.scrollTo(0, 0)` on **every** pathname change except `/play` and the flip-back case |
| `positions` Map | `components/VirtualGrid.tsx` | grid card index per Browse list (8 lists) | Browse grid only; `listCache` in `Browse.tsx` keeps the loaded pages for Back |
| `useData` cache | `data/pages.ts` | page data (stale-while-revalidate) so a page re-renders at once | data only, no position |
| `sessionStorage evsiu.sports.view` | `pages/misc.tsx` | Watch / Scores pick on the Sports hub | one value |
| URL `?q=` (`setParams(..., {replace:true})`) | `pages/Search.tsx` | the search text | text only; results refetched, focus lost |
| `saveLastFocusedChild` | `FocusSection` (norigin engine) | last focused child of a section | lives only while the section is mounted |
| `sidebar.restoreKey` | `nav/sidebar.ts` | focus to return to when the sidebar closes | not a navigation memory |
| `useState` per page | Title `season`, League/Team/Player/Game `tab`, Live `favOnly` / `group` / `find`, `FindBand` text, Settings, Live guide cursor | page UI selections | all lost on unmount (every route change) |
| Mount-time scroll resets | `Episodes` effect (`scrollTo left 0` on season), `SportsTimeline` (parks on "now"), Live `GuideGrid` (parks on "now") | -- | would undo a restore, so they now stand down when an offset is remembered |
| `useInitialFocus` | every page | the page's default focus | wins over a restore unless `setRestoring` holds it back |

Root cause of the reported bug (title page, scroll the episodes, open an episode, Back): the title page is **unmounted** while `/play/:id`
is shown (`<Route path="/play/:id" element={null}/>`; the player lives in `PlayDockHost`), so the selected season (`useState`), the
episodes rail's `scrollLeft`, the focused episode and the page scroll all vanished; on Back the page mounted fresh, focused
`TITLE-play` and `Shell` scrolled to the top.

## 2. Matrix: navigation path x restored before x restored now

Measured with Playwright against the mock build (`E2E_PORT` unique per run), "before" on `integration` @ af983b9, "after" on this branch.
Each row: P = page scroll, C = D-pad cursor, R = horizontally scrolled rail, S = page's own selection.

| # | Navigation path (test in `e2e/r43-position-restore.spec.ts`) | Before (integration @ af983b9) | After |
|---|---|---|---|
| 1 | Title (show): scroll page, episodes rail to the 7th episode, Play it, **browser Back** | top of page, focus `TITLE-play`, rail at 0 (the reported bug) | P 755 = 755, C `EP-1-6`, R 1654 = 1654 |
| 2 | Same, **in-app Back key** (Escape / Backspace; Tizen 10009 and webOS 461 map to the same handler) | top, focus fell on a stray `SKIP-btn` | restored as #1 |
| 3 | Title: season 2 selected, episode 6 focused, open it, Back | season reset to the "next episode" season, top, `TITLE-play` | S season 2, C `EP-2-5`, R, P restored |
| 4 | Title -> a "You might also like" title -> Back | top, `TITLE-play` | P 1865 = 1865, C `MORE-5` |
| 5 | Home: scroll 4 rows, 9 cards along a row, open a title, Back (key) | focus `HERO-play`, top (the card was past the 8 mounted cards, so `flip.ts` found nothing) | P 1778, C `ROW-trending-9`, R restored |
| 6 | Tab round trip Home -> Live -> Home (click) | top, `HERO-play` | P 938, C `ROW-upnext-6`, R 1654 |
| 7 | Tab round trip Movies -> My List -> Movies with the D-pad on the top bar | top, `HERO-movie-list` | P 1163, C `ROW-cat-action-5` (content focus, not the tab) |
| 8 | Held Down x24 (fast move, 10 700 px deep, in a lazy collection lane), Shows tab, Home tab | top, `HERO-play` | same row focus `COLL-more-home-btn`, P within 1 % |
| 9 | Browse grid (virtualised): 6 rows down, open a title, Back | **already worked** (`VirtualGrid` positions + `listCache`) | unchanged: P 2467, C `BROWSE-37` |
| 10 | Search `?q=the`, focus the 4th suggestion, open it, Back | query restored from the URL, focus on `KEY-a` | query, C `S-TYPE-3` |
| 11 | Sports hub: focus a tile, open it, Back | top, `SPORTS-view-watch` | P 623, C `SW-2` |
| 12 | Live: channels tab, channel 25 focused, Home tab, Live tab | tab opened the guide (`/live`) at the top | back on `/live/channels`, P 239, C `CHT-24` |
| 13 | Brand page: scroll, rail moved past the mounted cards, open a title, Back | top, `HERO-brand-play` | P 903, C `ROW-col-disney-animation-7`, R 206 |
| 14 | Settings: focus a setting 1400 px down, My List tab, Back | top, `SET-theme` | P 1409, C `SET-seasonalDecor` |
| 15 | Forward navigation to a **new** page (Home -> a title) | fresh | fresh: P 0, `TITLE-play` (must stay) |
| 16 | Stale snapshot (cursor `EP-1-99`, scroll 99 999 on an 8-episode title) | n/a | C `EP-1-7` (nearest existing), P clamped to the page's end 2310 |
| 17 | Switch profile after scrolling Home | fresh | fresh, store cleared |

Paths with no dedicated e2e but covered by the same mechanism (generic code, plus `usePageState` for their own selections): Collections hub
and curated collection (`/collections`, `/collections/:id`: rows and `FindBand` text), My List (`FindBand` text, grid focus), Movies / Shows
(same Home code), Kids profile (same pages; a profile switch clears the store), League page (tab, leaders, pill, date offset), Team page (tab,
group), Player page (tab), Game page (tab), Sports directory (sport filter), F1 / Olympics / Person / Genre / Service (page scroll + focus),
Live guide (row + time cursor via `useUiEcho`, `data-rk="live-guide"` scroller, no re-park on "now"), Sports timeline rail (no re-park on
"now" when an offset is remembered), return from the player (the title page is restored exactly like #1; on non-TV the player docks as a
mini player over the restored page).

## 3. The mechanism

```
 leave a page ........ pushState / popstate / scroll+focus (debounced) ........ exact capture ----> PosStore (60 x 12 h, sessionStorage)
 enter a page ........ prepareRoute (render) -> commitRoute (layout effect) -> poll <= 2 s: scroll offsets, then focus
```

* **Snapshot** (`PosSnapshot`): `y` (window), `scrollers` (`id -> [scrollLeft, scrollTop]`), `focus` (content key), `ui` (page selections and
  row chunk sizes), `at`, `path`.
* **Scroller ids** are stable: `data-rk` when a page sets one (Live guide), else the nearest *named* `FocusSection` (`data-sk`, now rendered
  on every section) plus the scroller's index inside it, e.g. `EPISODES-2#0`, `ROW-trending#0`. The engine's auto keys (`sn:...`) are skipped.
* **Saving**: a capture-phase passive `scroll` listener and `Focusable.onFocus` only arm one trailing timer (~350 ms, run in idle time), so a
  held D-pad costs two cheap calls per key and one DOM read of ~30 `scrollLeft`s per ~350 ms. An exact capture also runs right before
  `history.pushState` (the old page is still on screen), on `popstate` (Back / Forward / WebView `goBack`), and when the page is hidden.
  Chrome (top bar, Back chip, sidebar, sheets, `sn:` keys) is never stored as the cursor: a tab round trip returns to the *content* focus.
* **What restores what** (`restoreKeyFor`): history Back / Forward -> that entry's snapshot (keyed by `location.key`); a tab press
  (top bar / phone bar) -> **nothing**, even when the press is a step back in history (15 Dec 2026, Edison: a friend searched "cnn" on
  Live, switched tab and came back to the search still there; `freshTabVisit`, the page is also remounted: `routeVisitKey`); TV Back to
  Home or another forward step onto a tab -> that tab's last snapshot; a forward navigation to any other page -> **nothing** (fresh, top,
  its own initial focus); Search always opens empty.
* **Restoring** (`planRestore`, pure): each 50 ms tick applies a scroll offset only once the content is long enough to hold it (a half-loaded
  page never clamps it), then moves focus to the remembered key; while it waits, `setRestoring` keeps the page's own initial focus from
  winning, and the restore ends only once the engine has actually taken the focus. A key that is gone falls back to the nearest smaller index
  in the same list (`EP-2-7` -> `EP-2-6` ...); offsets are clamped; after 2 s the page's own initial focus applies. A key / wheel / touch /
  click ends the restore at once (the user's own move wins).
* **Rows**: the Home/Movies/Shows rows mount only 8 cards and grow as you move; the chunk size (`lim:ROW-x`) is part of the snapshot so the
  cursor card exists on Back, and a row that mounts later (they unmount after 4 s off-screen) takes its remembered `scrollLeft`
  (`applyRemembered`), which also fixes a row resetting after scrolling away and back *within* a page.
* **Page selections**: `usePageState(name, init)` is `useState` that is remembered with the visit (Title season; League / Team / Player /
  Game tab; Sports directory filter; Live favourites / group / find; `FindBand` text; Live guide row and time).
* **Bounds / staleness**: 60 snapshots (LRU), 12 h TTL (30 min forgot the place during a film), cleared when another profile signs in; a snapshot is used only for the same
  `pathname`; `history.scrollRestoration = 'manual'` so the browser does not fight the restore.
* **Coexistence with `flip.ts`**: the reverse poster zoom and its focus return still run for `/title` -> non-title Back; the restore has
  already put the scroll and the cursor there, so the zoom lands on a card that is on screen.

## 4. Path-by-path notes

* **Title / episodes.** The reported bug. The page is unmounted while `/play/:id` is shown, so everything on it was lost. Now the
  season (`usePageState('season')`, validated against the seasons the title has now), the `EPISODES-<season>#0` rail offset, the `EP-s-i`
  key and the page scroll are all in the snapshot. The `Episodes` effect that resets the rail on a season change no longer fires on the
  first render (it would have undone the restore).
* **Home / Movies / Shows rows.** Rows mount 8 cards and grow as you move right; the chunk size is stored (`lim:ROW-x`) so the card the
  cursor was on exists on Back. A row mounts only near the viewport and unmounts 4 s after leaving it, which used to reset its offset even
  within a page; the track now calls `applyRemembered` when it mounts. Rows are mounted by an `IntersectionObserver` after the window scroll
  is restored, so the restore waits (up to 2 s) for the cursor card to appear.
* **Tabs.** A tab press (top bar, phone bar) opens the tab fresh: no find text, filter, sub-tab (Live Guide, Sports view), scroll or
  cursor carried over (15 Dec 2026). Back on TV that goes Home still restores Home's last snapshot, and history Back to a tab restores it
  as it was left. Pressing the tab you are on scrolls to the top. Search always opens empty (its snapshot is used only by history Back).
* **History Back vs in-app Back.** Both end in `navigate(-1)` -> `popstate`; the exact capture runs on `popstate` before React re-renders,
  so the page being left is saved exactly as it is on screen. `history.scrollRestoration` is `manual`.
* **Fast held D-pad.** Focus changes and scroll events only arm one 350 ms timer; the capture itself is a single idle-time read of ~30
  `scrollLeft`/`scrollTop` values plus a `Map` write. Nothing in the key handler reads layout. Verified by #8 (24 held Downs, then a tab round
  trip).
* **Pages that re-park themselves on mount** (Live guide to "now", Sports timeline to "now") check `hasRemembered(el)` and stand down.
* **Search.** The page replaces its own URL as you type (`replace: true`); a restore in progress carries over to the new location key
  instead of being cancelled (this was a real bug found by #10).
* **Never restoring into stale content.** Offsets are applied only when the content is long enough and are clamped at the deadline; a
  missing cursor key falls back to the same list's nearest existing key (`nearestSibling`), else the page's own initial focus; a snapshot
  is used only for the same `pathname`, only within 12 hours, and only for the same profile.
* **User wins.** Arrow / Enter / wheel / touch / mouse-down during a restore ends it at once (`useInitialFocus` then proceeds as before).

## 5. What only a device can confirm

* Fire TV Stick 4K (Chromium 85) / Tizen / webOS: the key-to-paint cost of a held D-pad with the two new listeners (expected negligible: no
  layout reads in handlers) and that the capture timer never lands inside a scroll animation frame; the restore of the Home rows on a slow
  device (rows mount via `IntersectionObserver` + `startTransition`, so the 2 s window may be tight on a cold, loaded stick; the failure mode
  is falling back to the page's normal initial focus, never a stuck page).
* `history.pushState` is wrapped for the exact capture: confirm the Android native shell's WebView `goBack()` / the Back key goes through
  `popstate` (it does in Chrome; the native app's own Back handling was not exercised here), and that a process death/restart (which clears
  `sessionStorage`) simply starts fresh.
* Tizen `file://` HashRouter build: the same `pushState` path; not exercised by `r43` (it runs against the BFF build), only covered by the
  unchanged `tizen.spec`.
* Touch devices: a finger swipe on a rail during a restore ends it (as intended); real inertia scrolling and iOS rubber-banding were not
  checked.
* webOS/Tizen Back keycodes (10009 / 461) reach `isBackKey` -> `nav(-1)` unchanged; the restore itself does not depend on them.
* The real catalogue: rows and lanes with live data load slower than the mock; lanes that arrive after 2 s (the "Meridian Cycle" style
  lazy collection lanes) can miss the window, in which case the cursor lands on the page's initial focus but the scroll is still restored.

## 26 Dec 2026: "Back takes me to the top, and the lists are all scrolled randomly"

A friend's report from a TV. The plain cases above worked; these did not, and are now covered by `e2e/back-place.spec.ts` and
`e2e/back-place.live.spec.ts`:

* **A film longer than 30 minutes**: the snapshot had expired. It is kept 12 hours.
* **A slow server**: the restore's clock ran out while the page still showed its spinner, so the page stayed at its top and only some rows took
  their sideways offsets. The clock now starts when the page has something to show (`RESTORE_LOADING_MS`, 30 s at most), and a restore that never
  reached the page's scroll forgets the row offsets it has not applied (`giveUp`). Pages that fetch their own lists keep the answer for Back
  (`keepForBack` / `keptForBack`).
* **A press right after Back on a slow TV** ended the restore. Arrows wait (`holdPress`, from the moment of Back) and are made from the remembered
  title; OK is dropped, since nothing was under the ring yet. After `RESTORE_HOLD_MS` without a place the presses go through from wherever the ring is.
* **The list changed meanwhile**: a snapshot also holds the title (`item`) and its height on the screen (`top`). Keys are positions in a row, so the
  title is looked up (`followItem`), and until the first press `keepOnScreen` keeps the ring on it and at that height when rows arrive above.
* **Filters, sorting and "Show more"** of the search, theme, person, collection and service pages are page state (`usePageState`).
* **A page that links to another of its own kind** (collection to collection) is mounted anew per address (`Own` in `App.tsx`).
