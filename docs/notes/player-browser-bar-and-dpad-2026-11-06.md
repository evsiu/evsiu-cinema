# Player: the TV bar is the browser bar, and the remote works (branch zk-player2)

## In 3 lines
1. On Fire TV (`html.layout-tv`) the VOD and Live bar is now the desktop bar, only bigger: same title row, scrub bar, elapsed / chapter / remaining row, same button row, same icons.
2. Down with the bar hidden now shows the BOTTOM bar (cursor on the scrub bar). It used to open the TOP tab strip.
3. One capture-phase key handler (`web/src/player/playerKeys.ts` + `playerFocus.ts`) owns the player's keys, so no key is handled twice; Back goes menus -> bar -> exit.

## 1. Look (before / after, `docs/shots-zkf/`)
| | before (sleek pass) | after |
|---|---|---|
| layout | title; `elapsed | scrub | remaining` on one row; short control row (play, prev, next left; language icon, More right); chapter name and Volume hidden / moved | desktop layout: title + subtitle; scrub bar; times row under it (elapsed left, chapter centre, remaining right); play, volume left; Language (icon + word), prev, next, More right |
| Live | grid override of the live banner | the desktop live bar (channel + LIVE pill, now / next, progress, channel up / down, Record), scaled |
| head | pill 9x32 (shared) | the same pill, one step larger (12x44 at 1080p, x0.8 at 720p) |
| glass | frosted fallback, no blur | unchanged (glass-lite fallback on TV; `player-glass.css` focus capsule untouched) |

Files: `web/src/styles/player-sleek.css` is removed; `web/src/styles/player-browser.css` (TV-only, sizes only, imported last among the player styles in `main.tsx`). `Player.tsx`: the TV-only volume placement (`tvBar`) is gone, the mute button sits in the primary row like on the desktop.
Scale: `--tvs` = 1 at 1080p, 0.8 at <=1500 px wide (the root font is 16 px at both; rem alone made the 720p bar a third of the screen). Text floors: `--tv-lab` 22 / 15 px and `--tv-dat` 28 / 19 px (layout-floors.css) still apply to times, chapter, Language, More labels, live text. Bar bottom = 54 px safe edge, sides = gutter 96 px + 32 px. Weights <= 500, no new font family, no white borders, no blur.
Shots: `before-*` / `after-*` for `tv1080`, `tv720`, `desk` x `vod`, `live`; `after-tv1080-vod-*-focus.png` show the lit-glass cursor on the scrub bar / play button, `after-tv1080-vod-up-strip.png` the tab strip.

## 2. Remote key map (player on Fire TV; DOM-translated key names first, raw Android codes only for an event with no name)
| key | codes | does |
|---|---|---|
| Up / Down / Left / Right | `ArrowX` 37-40; raw Android 19-22 (no key name) | see state machine |
| OK / Select | Enter 13, Android 23 (also added to the D-pad engine's enter map) | bar hidden: show bar + play/pause; bar shown: the focused control; a held OK (auto-repeat) never repeats the action |
| Back | Escape 27, `GoBack`, `BrowserBack`, Tizen 10009, webOS 461, raw Android 4 | More row / panel / strip first, then hides a visible bar while playing, then leaves |
| Play/Pause | `MediaPlayPause` 179, 10252, raw 85, Space | toggle |
| Play / Pause | 415 / 19 (Tizen, with a name) ; raw 126 / 127 | play / pause |
| FastForward / Rewind | 417 / 412; raw 90 / 89 | +30 s / -30 s (VOD only) |
| Menu | `ContextMenu` 93, raw 82 | opens the tab strip (Info, InSight, Episodes, Subtitles, Audio), again closes it. New. |
| Channel up / down | 427 / 428, PageUp / PageDown, + / - | zap (Live only) |

## 3. State machine (what `decideKey` returns)
```
BAR HIDDEN (playing, timer ran out)
  Down / Up        reveal bar, cursor on SCRUBBER (Live: Play)         [was: Down opened the top strip]
  Left / Right     the same + one seek step (Live too, inside what the server keeps)
  OK               reveal + toggle play/pause
  Skip / Up-Next card has the cursor: its own arrows; Down goes to the bar
BAR SHOWN
  rows (top->bottom): [tab strip, only via Up] -> scrub bar (Live: channel row) -> controls -> More row
  Up   at the top edge of the bar -> open the tab strip (cursor on its Info tab);  otherwise one row up (engine geometry)
  Down at the bottom edge -> nothing (never opens the strip);                      otherwise one row down
  Left / Right  the control's own (seek steps 10,10,20,20,30,30,30,60 s while pressed in a row; the first press lands at once where the film is loaded, else one seek 350 ms after the last press)
  cursor lost (bar hid under it, element unmounted): the first arrow puts it back on the scrub bar
INSIDE strip / panel / More row / volume slider: the engine / the control keep their arrows
MODAL (resume, still watching, burn-in ask): every arrow and OK is the modal's
EVERY key (held too) resets the 4 s auto-hide; menus close with the bar
BACK: More -> (cursor back on More) / panel -> (cursor back on the control that opened it) / strip -> (cursor on scrub bar) / bar -> hide / exit
```
The root `.vp` is a `data-boundary`, so "is there a row above / below" never counts the page behind the player.

## 4. Bugs found and fixed
1. **Down with the bar hidden opened the top tab strip** (and Down from the control row did too). Fixed: hidden -> bottom bar; the strip only from Up at the bar's top edge.
2. **Double handling**: the player's bubble listener ran after the engine's, reading focus the engine had just changed (the Down bug), and Space / Enter could also click the focused button. Now one capture listener runs first and `stopImmediatePropagation`s what it owns.
3. **Back with only the More row open left the player** (the back handler knew strip and panel, not More; the Escape-only `closeMenus` listener ran after it). Now Back closes More first; the Escape listener is removed (one place).
4. **Back never hid the bar**: now menus -> bar -> exit, as specified. No exit-confirm setting exists in the app, so nothing to gate (if one is added it goes in this back handler).
5. **Back from a panel dropped the cursor** (the panel unmounted under it). Now it returns to the control that opened it (`vp-<panel>`), from the strip to the scrub bar.
6. **Held OK (Select long press) repeated play/pause** (every auto-repeat is an Enter keydown). Swallowed in the player.
7. **Hidden bar kept the cursor on an invisible control**: Left / Right / OK acted on it unseen (OK on a hidden More button toggled More). Now the first key reveals the bar and parks the cursor on the scrub bar.
8. **Raw Android codes** (DPAD 19-23, Back 4, 85 / 126 / 127 / 89 / 90, Menu 82) were ignored or, for 19, read as Pause: classified by `classifyKey`, only for events with no key name (Tizen's 19 is Pause and has one). `nav/spatial.tsx`: arrows 19-22 for unnamed events, Enter map gets 23, `isBackKey` gets 4 / `BrowserBack`.
9. The 'Menu' key did nothing in the player: now opens the tab strip.
10. Found while testing the new Back ladder: a keydown's state update is flushed in a microtask, i.e. BEFORE the app's Back listener runs, so resetting the auto-hide timer on every key (incl. Back) re-showed the bar and the back handler then hid it again forever (never exiting, seen in the Samsung AVPlay spec). Back no longer reveals the bar; the back handler resets the timer itself when it only closes a menu.

Existing specs adapted to the designed behavior: `e2e/cursor.spec.ts` (its random walk pressed Up on the scrub bar, which now opens the strip: the walk closes it and parks the episode between intro and credits), `e2e/c8-player.live.spec.ts` (the AVPlay test's Back: first hides the bar, then leaves).

## 5. Tests
- `tests/unit/player-keys.test.ts` (21): classification (named, raw Android, Tizen) and every state-machine row.
- `e2e/zk-player-keys.spec.ts` (12, `layout=tv`): keydown events with the key codes dispatched on the body, asserting the focused `data-testid` after each sequence: hidden Down / Up / Left / Right; rows scrub -> controls -> More and back with no escape; Back ladder (More, bar, exit); seek steps; OK hidden and held OK; Play / Pause / PlayPause / FF / Rew (named and raw Android); Space on a focused button; raw DPAD 19-23; Menu; keep-alive and auto-hide recovery; Language and speed panels (cursor returns); the Up Next card; Live (Down, channel row, strip, channel keys zap, no seek).

## 6. Needs a real Fire TV remote
- Which key events the WebView really delivers (named vs raw Android) for Select long press, Rewind / FF, Menu; the Back path from the native shell (it may reach the page as Escape or `GoBack`).
- Chromium 85 rendering of the bar (`calc()` inside `max()`, the `--tvs` custom property); frame time of the bar reveal.
- Feel of the Back ladder (two presses to leave while playing) and of Down-from-hidden landing on the scrub bar rather than Play.
- The Preparing and Up Next overlays were checked only for focus (Up Next); the Prepare screen's keys are unchanged (`PrepareView`, its own back handler) and not covered by the new spec.
