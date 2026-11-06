# D-pad / remote-control audit, 2026-11-06 (branch `zk-dpad`)

Scope: every page and overlay except the player (zk-player2 owns `web/src/player/*` and its keys). Target: Fire TV Stick 4K 2018 (Chromium 85
WebView), also Samsung / LG remotes, keyboard, gamepad. Everything below was measured on the TV layout (`layout=tv`, 1920x1080) against the
mock server with real key events. **Nothing here was run on a Fire TV**; section 7 is the 10-minute checklist for that.

## 1. In three lines

* The navigation model is sound (flat geometry over every focusable, one governor, per-boundary trapping); the bugs were at the edges: keys the
  WebView can send that were not understood, key **repeats** that were treated as new presses (held OK, held Back), pages that put focus
  nowhere or somewhere odd, and controls only a pointer could press.
* 14 defects fixed with regression specs (`e2e/dpad-keys.spec.ts`, 23 tests; `tests/unit/dpad-keys.test.ts`, `tests/unit/dpad.test.ts`),
  plus an automated crawler (`e2e/dpad-crawl.spec.ts`) that walks every route and reports focus lost / unreachable / dead ends / pointer-only controls.
* Open (not fixed here, needs a decision or another owner): Back on Home does not exit (native shell), white literal outlines in 18 sports CSS
  rules, `sn:` auto-keyed focusables on ~20 pages (position restore falls back to the nearest key), player (other agent).

## 2. The model (how it works today)

| Concern | Mechanism | Where |
|---|---|---|
| Registering targets | `<Focusable focusKey>` (a `button` / `div`, class `focusable`, attribute `data-fk`) wraps norigin's `useFocusable`; `<FocusSection>` groups (`data-sk`, `row`, `top`, `boundary`). `focusable={false}` / `disabled` => `data-nofocus`, skipped. No key given => norigin auto key `sn:focusable-item-N` (changes every mount). | `nav/spatial.tsx` |
| Choosing the move | norigin's own arrow scoring is **off** (`setKeyMap({left:[],...})`). `onArrowKey` (window keydown) asks the focused control's `onArrow` first (`false` = handled: sliders, guide grid, OSK stepping, season jump), else `nextFocusKey()` => pure geometry `pickNext()` over every `[data-fk]` in the nearest `[data-boundary]`. Rules 1-8 are in `docs/dpad-navigation.md`. | `nav/dpad.ts`, `spatial.tsx` |
| Lazy rows | unmounted rows carry `data-ph` + `registerPlaceholder()`; an Up/Down that picks one builds it (`flushSync`) and re-resolves (<= 8 rounds). | `components/cards.tsx` |
| Key governor | one move per painted frame (2 rAF), >= ~70 ms apart (less on a fast device); repeats arriving meanwhile are dropped, distinct presses queue (4), a press older than 500 ms is not replayed; 220 ms watchdog so a starved page never leaves the remote dead. `html.nav-hold` while a key repeats (+250 ms) silences decorative transitions. | `spatial.tsx` (`lock`, `release`, `noteHold`) |
| Scrolling into view | `revealFocused` from `Focusable.onFocus`: rail -> least horizontal scroll plus a peek; a shelf row rests on the 30 % line; others the least scroll into the 14-90 % band; sheets scroll inside; one rAF ease-out (`scrollAnim.ts`) retargeted by the next press. Only while `html.kbd`. | `spatial.tsx`, `scrollAnim.ts`, `railReveal.ts` |
| Hold-Select | window **capture** listener: OK on a focused `[data-hold]` tile charges (`hold.ts` state machine, 350/450/600 ms from Settings); released early = `click()`, held = the sub-tile layer (`SubtileLayer`, a `boundary` section). Menu / ContextMenu / 82 / 403 / `i` open it at once. | `nav/holdKeys.ts` |
| Back | one window keydown in `App.Shell`: `runBackStack()` (topmost `useBackHandler` first: Modal, TitleMenu, SubtileLayer, trailer, season menu ...), then sidebar, then route rules (profiles -> back / Profiles; top-level tab -> Home on the TV layout; Home -> nothing; deeper -> `nav(-1)`). Android shell sends Back as Escape (`MainActivity.onBack`); a quick double Back on a top-level page quits the app natively. | `App.tsx`, `nav/keys.ts` |
| Focus restore | `installPositionMemory` (page y, scrolled rails, focus key) restores on history Back / tab return; `flipBack` zooms the poster back into its card; `useInitialFocus` stands down while a restore runs. Auto-keyed (`sn:`) controls are not remembered. | `nav/restore.ts`, `nav/flip.ts` |
| Trapping | `FocusSection boundary` (Modal, TitleMenu, SubtileLayer, season menu, trailer bar, player panels): candidates are limited to the boundary; Modal also takes focus on open and gives it back on close. | `spatial.tsx`, `components/ui.tsx` |
| Key aliases | WebView delivers Arrow* (37-40), Enter (13), Escape (27) for Back, ContextMenu / 82 Menu, MediaPlayPause 179. Samsung Return 10009, LG Back 461. | `nav/keys.ts` |

## 3. Method

`e2e/support/dpadCrawl.ts` + `e2e/dpad-crawl.spec.ts` (run: `DPAD_GROUP=home npx playwright test -c playwright.dpad.config.ts e2e/dpad-crawl.spec.ts`
against a running mock server, `E2E_PORT` default 6883; groups `home browse title sports live search lists settings profiles`).

1. **Graph pass** (in the page): from the default focus, `setFocus` + settle + `nextFocusKey` x4 for every reached node (a rail's cards past the third are
   chained by Right/Left only, every sixth visited for real; 80 real visits per page). Checks each node as drawn: hidden / zero-size, outside the
   viewport after the reveal, inside the 48 px side / 32 px bottom safe margin, smaller than 24 px, dead ends (a direction finds nothing although a
   focusable lies that way), unreachable focusables (live in the DOM, no key path), auto-keyed controls, pointer-only controls (visible button / link /
   role=button / input that is not a D-pad target), no initial focus.
2. **Walk pass** (fresh page, real `KeyboardEvent`s with keyCodes, 24 presses of a mixed Down/Right/Up/Left script): compares every press with the
   graph's prediction (`stuck`, `double` = moved to something other than predicted), focus lost, and the key-to-focus time (`lag` > 450 ms).
3. **Scenario specs** (`e2e/dpad-keys.spec.ts`) for what geometry cannot show: Back on every platform code, held Back / held OK, raw Android codes,
   dialog trapping, hold-select layer, toast action, OSK, season menu, focus recovery, Settings order, See all.

Limits: mock data (sports pages show 13-54 focusables, no live game states); one profile; Chromium 12x not 85; no real key-repeat timing (repeats are
synthesised with `repeat: true`); machine load (load average 10-25 on 2 cores) makes `lag` numbers upper bounds.

## 4. Defects: before -> after

"Before" = the old build (rel-zj) via the key specs / first crawl (`test-results/before-raw`); "after" = this branch, final crawl of 42 routes.
Severity: S1 = remote does the wrong thing or dies; S2 = focus ends somewhere odd / item not reachable; S3 = polish.

### 4a. Engine and key handling (shared, S1-S2)

| # | Sev | Defect (before) | Fix | Proof |
|---|---|---|---|---|
| 1 | S1 | Held **Back** (key repeat) ran Back once per repeat: a hold walked several pages back, or closed a dialog and then left the page. | Back handler ignores `e.repeat`. | spec "held Back = one step" (failed on the old build) |
| 2 | S1 | Held **OK** fired `onEnter` on every repeat (norigin has no repeat check): a held OK on a toggle flipped it back and forth, on a Download button started it many times. | Capture listener swallows repeat Select (except `/play`, text fields). | spec "held OK = one press" (failed on the old build) |
| 3 | S1 | Raw Android key codes 19-22 / 23 / 4 (some Fire TV firmware / bluetooth remotes in the WebView) did nothing. | `nav/keys.ts`: `dirOfKey` / `isSelectKey` / `isBackKey` accept them only when `e.key` is empty or `Unidentified` (so letters / digits with the same code are not hijacked). Engine keymap `enter:[13,'Enter',23]`. | unit `dpad-keys.test.ts`, specs "raw 4 / 23" (before: dead) |
| 4 | S1 | Back key variants: Samsung 10009, LG 461, `GoBack`, `BrowserBack` were handled in several copies that disagreed. | One `isBackKey`, used by App, Modal-like handlers and the Android shell path. Backspace counts only outside text fields. | unit tests |
| 5 | S1 | Focus could end on **nothing** (focused tile removed by a re-render, a dialog closing) and every arrow was then dead until a mouse move. | `recoverFocus()` (first on-screen control in reading order, `pickFirst`) on an arrow with no live focus, plus a 1.8 s safety net in App while `html.kbd`. | spec "focus recovery" (kills the focused node, presses Down) |
| 6 | S2 | Toast **Undo** (and similar action toasts) was pointer-only. | Menu / ContextMenu / 82 / 93 / 403 runs the newest action toast (`nav/toastKey.ts`); label shows "(Menu)" on the TV layout; Hold-Select stands aside while a toast action is pending. | spec "Menu runs the toast action" |
| 7 | S2 | Page scroll left a rail scrolled; the fixed top bar then overlapped the rail's first card. Focus on the tab bar did not scroll the page to 0. | `revealFocused`: `.tabbar-wrap` focus scrolls to 0. | crawler (Genre / Shows tab bars) |
| 8 | S2 | Rails not made of `.row-track` (hub shelves, Settings jump chips, avatar tabs) were not scrolled horizontally to the focused item. | `hScroller(el)` finds the nearest horizontal scroller from bounding rects. | crawl before: Genre 8, Service 8, Brand 3, Browse 5 **unreachable/offscreen**; after: 0 |
| 9 | S2 | Rails with a "See all" title link: the link was pointer-only, and the last card's Right went nowhere. | Trailing focusable "See all >" card when the whole list is shown (`seeall-<row>`). | spec "see all"; Home / Movies / Shows: `unreachable` 0 |

### 4b. Pages (S2-S3)

| # | Sev | Page | Before | After |
|---|---|---|---|---|
| 10 | S2 | Settings | Opened with focus on the first jump chip or nowhere; chips auto-keyed. | Initial focus = first row (`SET-picture`), or `SET-jump-profile` when there is no profile; chips keyed `SET-jump-<id>`. Order spec: Down walks groups in page order. |
| 11 | S2 | Search | Recents "Clear" and the chips were pointer-only / auto-keyed; no way to clear the typed text from the OSK. | Clear is a focusable; chips `S-recent-i` / `S-try-i`; OSK key `KEY-clear` ("Clear all"). |
| 12 | S2 | Home (slow server) | The "Retry / Lite mode" buttons that appear on a slow load were pointer-only. | `SlowActions` focusables, initial focus `HOME-slow-retry`. |
| 13 | S2 | Kind pages (Movies / Shows) | Browse / language chips auto-keyed (restore fell back). | Keys `KIND-<kind>-browse`, `KIND-<kind>-lang`. |
| 14 | S2 | Downloads (browser without storage), unknown league | Page with text only: **no focusable below the top bar, no initial focus**. | Unknown league uses `EmptyState` with an "All sports" action; Downloads unsupported shows "Back to Home". |
| 15 | S3 | Focus ring | `--focus` was near-white. | Tinted glass: `rgba(132,208,222,.92)` night / `rgba(15,111,128,.92)` day (tokens only; Apple-TV agent restyles the rest). |

### 4c. Crawl summary (42 routes, TV layout, mock data)

| Kind | Before (6 routes crawled on the old build) | After (42 routes) |
|---|---|---|
| lost / hidden / offscreen / stuck / double / noinitial (hard) | 0 offscreen in those 6, 24 unreachable | **0** |
| unreachable | 24 (Genre 8, Service 8, Brand 3, Browse 5) | **0** |
| dead end | 0 | 0 |
| lag > 450 ms | 1 | 2 (Shows, Up from a lazy row, 810-1205 ms, machine load 8-17; one press each; see 5) |
| pointer-only | 22 | 43 (more routes; see 5) |
| auto-keyed focusables | 2 | 22 (one per page: sports / live / settings chips) |
| unsafe (inside the 48 px side margin) | 0 | 2 (the two empty-state buttons above, x = 0 / -1; see 5) |

Per route reachable / total focusables at the end: Home 156/244, Movies 189/120, Shows 175/184 (reachable > total means lazy rows were built by the walk), Browse 162/101,
Genre 145/145, Service 167/167, Brand 140/140, Title movie 47/47, Title show 53/53, Sports 35/35, League 53-54, Game 19/19, Team 31/31, Live guide 22/22, Search 71/71,
Settings 69/69, Profiles 6/6, My List 14/14, Downloads 11/11.

## 5. Open items (not fixed here)

| Sev | Item | Why not fixed | Suggested |
|---|---|---|---|
| S2 | **Back at Home does nothing** in the web code (by design: "only at Home prompt exit or no-op"). The Android shell quits on a quick double Back on a top-level page, but that is native code I could not run. | Needs the real shell. | Verify with the checklist, step 1. |
| S2 | Pointer-only: the 43 flagged are (a) the row title "X, see all" links (now also reachable through the trailing See-all card), (b) plain text inputs (Search box, invite code, profile name, TMDB key): on a TV these are reached through the OSK / the system keyboard, (c) credit links in About (TMDB, Open-Meteo), (d) a few inline text buttons ("Part of the ... collection" on the Title page, a note link, "Clear search", poster-title buttons in Shows / Movies hubs). | None blocks a remote user; (b) and (c) are real but low value. | Make (d) focusable if anyone uses them. |
| S3 | 22 pages have one auto-keyed (`sn:`) focusable: position restore after Back falls back to the nearest key instead of the exact chip. Mostly sports chips, Olympics `sn:32`, Live chips. | Many files owned by the sports agents; restore works for tiles (keyed). | Give each chip a `focusKey` when those files are next touched. |
| S3 | 18 literal `#fff` / `white` outlines in sports CSS (focus / selected states) that do not go through `var(--focus)`. | CSS is being restyled by others. | Replace by `var(--focus)`. |
| S3 | Empty-state buttons sit at x = 0 / -1 (left edge), inside the 48 px safe margin. Only the "unknown league" and "downloads unsupported" corner cases. | Cosmetic. | Give `.state-actions` the page gutter. |
| S3 | Shows: Up from a lazy rail took 810-1205 ms in two presses (builds the previous placeholder row). | Under load (17); p95 on Home 69 ms. | Re-measure on the device. |
| info | `/browse` hung the first crawl for 7 min once (page.evaluate timed out) and passed in 16 s on the next three runs. Not reproduced; most likely machine load. | | Re-run if it reappears. |
| info | Player, Live **player** (zk-player2), sports with real game states, PIN / manage flows with a real PIN. | Out of scope or no data. | Checklist. |

## 6. TV-safety review

* **Focus ring**: tinted glass now; `--focus` was never defined, so every sports/studio `var(--focus, #fff)` ring drew white: it is now tinted; 18 literal white outlines remain (see 5). No hover-only controls found other than the pointer-only list above.
* **Text floors** (22/28 px at 1080p, 15/19 px at 720p): not changed here; the existing `b5-app-layout -g 'tv1080|tv720'` spec asserts them and is a gate below.
* **Safe zone** (96 px design, crawler checks 48 px side / 32 px bottom as the hard floor): all routes clean except the two corner cases.
* **Cursor / air mouse**: `html.kbd` set by keys, cleared by a real pointer move; the cursor.* specs are a gate below.
* **Long vs short press**: OK short = click, long = sub-tile layer (350/450/600 ms setting); repeats no longer re-trigger (defect 2).
* **Held Right on rails**: governor drops repeats arriving inside the same frame; walk pass p95 key-to-focus 26-87 ms on 40 routes.

## 7. Manual checklist for Edison (about 10 minutes, Fire TV remote)

Tick each; note the page if one fails.

1. [ ] (1 min) **Back at Home**: press Back on Home. Expect nothing, or an exit prompt. Press Back twice quickly: the app should quit. Hold Back for 2 s on a Title page: should go back exactly one page.
2. [ ] (1 min) **Hold OK** on a poster: ring charges, the sub-tile layer opens. **Short OK** opens the title. Hold OK on a toggle in Settings: flips once.
3. [ ] (1 min) **Menu button** on a poster opens the sub-tile layer at once. Remove from My List to get a toast: Menu runs Undo.
4. [ ] (1 min) **Held Right** along Home's first rail to the end, then to "See all >": smooth, no stutter; OK on See all opens the list.
5. [ ] (1 min) Open a title from the middle of a rail, press Back: lands on the **same tile**, same scroll.
6. [ ] (2 min) **Settings**: Down through every group in order; sliders: Left / Right change, Up / Down leave; a dialog traps focus, Back closes it.
7. [ ] (2 min) **Search**: OSK all keys reachable, Clear all works, results Down, filters, Back from results returns to the OSK.
8. [ ] (1 min) **Genre / Shows / Service** pages: Up to the tab bar and back down; nothing hidden under the top bar.
9. [ ] (30 s) **Air mouse / cursor**: move it, then press an arrow: the ring returns; no stuck cursor.
10. [ ] (30 s) **Sports**: league page tabs, a game page, Back each time. (Mock data only here, so this matters.)

## 8. How to re-run

```
npm run build:web && MODE=mock PORT=6883 HOST=127.0.0.1 WEB_DIR=dist/web node server/dist/index.js &   # restart after every build (index.html is cached)
npx playwright test -c playwright.dpad.config.ts e2e/dpad-keys.spec.ts                                     # 23 key specs
DPAD_GROUP=home npx playwright test -c playwright.dpad.config.ts e2e/dpad-crawl.spec.ts                    # one group at a time
```
JSON per route: `test-results/dpad-crawl/<group>--<route>.json`. Env: `DPAD_MAX` (nodes, 80), `DPAD_WALK` (presses, 24), `DPAD_DEBUG=1`.

## 9. Shared-engine changes (small, tested)

`nav/keys.ts` (new, pure), `nav/toastKey.ts` (new), `nav/dpad.ts` +`pickFirst`, `nav/spatial.tsx` (enter keymap, repeat-Select swallow, `recoverFocus`,
`hScroller`, tab-bar scroll-to-0, `__evsiuNav.recoverFocus/hasOwnArrow`), `nav/holdKeys.ts` (stands aside for toast Menu), `App.tsx` (Back ignores repeat,
`/service` `/brand` use `nav(-1)`, recovery net), `components/ui.tsx` (toast key), `components/cards.tsx` (See-all stop). 

## 10. Gates (run on the final build, machine load 5-10)

| Gate | Result |
|---|---|
| `npm run typecheck` (web, server, tests) | clean |
| `npm run lint:compat` | clean |
| `npx vitest run` | 279 files, 3826 tests pass (includes b9-budget) |
| `e2e/dpad-keys.spec.ts` | 23 / 23 |
| crawler, 42 routes | 0 hard defects (see 4c); `/browse` timed out once under load, passes in 16 s |
| `e2e/cursor.spec.ts` | 2 pass, **1 fails**: "cursor on the TV layout (full glass): focused play button" expects >= 3 box-shadow layers on `vp-playpause`. Player glass CSS, which this branch does not touch (my only style change is the `--focus` token): not caused here, not fixed here. |
| `e2e/r28-player.spec.ts` | 6 / 6 |
| `e2e/b5-app-layout.spec.ts -g tv1080` | **fails**: Home `.bt-title` "Native American Herita..." clipped (53 > 49 px). The seasonal-tile text, other agent's area. |
| same, `-g tv720` | passes |
