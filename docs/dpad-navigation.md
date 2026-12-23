# D-pad navigation (Fire TV / Android TV / Tizen / webOS remotes)

Arrow keys are routed by `web/src/nav/dpad.ts` (pure geometry, unit-tested in `tests/unit/dpad.test.ts`) and the DOM glue in
`web/src/nav/spatial.tsx` (`onArrowKey`, `nextFocusKey`). The `@noriginmedia/norigin-spatial-navigation` engine is still used for
`setFocus`, Enter, focus keys and the remembered child of a section, but its own arrow scoring is switched off
(`setKeyMap({left: [], …})`): it looked at sibling *sections* first and picked a section's remembered child, so Down from a
card could land on the first card of the next rail, an in-line neighbour in another section was passed over, and the top bar
swallowed moves that had a nearer row.

## The rules

1. **Flat candidates.** Every focusable leaf (`.focusable[data-fk]`) on the page is a candidate, measured at its layout size around its
   on-screen centre (the focused card's own scale never changes what is beside it). A leaf with `focusable={false}` / `disabled`, or
   inside a `FocusSection focusable={false}`, carries `data-nofocus` and is skipped.
2. **Focus boundaries.** If the focused control sits inside a `FocusSection boundary` (sheet, menu, player panel, trailer bar), only
   that section's leaves are candidates, so a sheet can never leak focus to the page behind it.
3. **Direction half-plane.** A candidate must have its centre beyond the focused element's centre and must not start behind its near
   edge.
4. **Left / Right = the same row first.** Candidates overlapping the focused element on the vertical axis (≥ 30 % of the thinner
   one, capped at 12 px) come first and the nearest wins, so an in-line neighbour is never skipped. Only when the row has nothing
   further along is the nearest element about one row off taken (never a far diagonal). The row end is a dead end (no wrapping).
5. **Up / Down = the nearest row.** The row is found by the primary-axis gap (a short row is never jumped over); inside it the element
   horizontally closest to the focused one wins, aligned ones before unaligned ones. Elements whose centre is off-screen horizontally
   (a rail's cards beyond the edge) are reached by Right, never by Down / Up. A focused element wider than 70 % of the screen (the
   player's seek bar, the guide) has no meaningful centre, so the row below is measured from its left edge (Down from the seek bar
   lands on Play).
6. **Remembered column is only a tiebreak.** Coming back along the way you came (A → B by Down, B → A by Up) lands on A when A is in
   the chosen row and about as close as the best; there is no per-section "last focused child" in arrow routing.
7. **Own handlers first.** A `Focusable`'s `onArrow` runs before the geometry: return `false` to say "handled" (sliders, the seek bar,
   the guide grid, the on-screen keyboard's key-by-key stepping, Up to the season picker); anything else falls through to the rules.
   If the handler itself calls `setFocus`, the geometry step is skipped.
8. **Back / Menu / Enter are untouched** (`useBackHandler`, the engine's Enter). Held Up / Down is still limited to one row per landed
   press (`initSpatialNav` capture listener), and focus reveal (`revealFocused`: rail scroll-into-view, sheet scroll, page scroll) runs
   from `Focusable.onFocus` exactly as before.

## Windowed lists

`VirtualGrid` (Browse, keys `BROWSE-<index>`) mounts only the rows near the viewport, so the candidates are the mounted cards; the
window follows the scroll that focus reveal causes, one row ahead and behind. The Live guide is a single focusable with its own
`onArrow` (`moveFocus`); it returns `true` only at its edges, where the rules above take over (Up → tabs).

## Auditing

`node scripts/dpad-audit.mjs --base http://127.0.0.1:<port> --out audit.json [--max 60] [--only /movies,/live] [--raw]` (Chromium, a
`MODE=mock` server, TV layout, 1920×1080) presses ← → ↑ ↓ for real from every focusable (stratified sample of `--max` per route)
and flags, against the page geometry at that moment:

| flag | meaning |
|---|---|
| `skip` | an in-line neighbour was passed over for a farther in-line element |
| `jump` | focus went somewhere not in line (other row / column) although an in-line neighbour exists (Up / Down: unless the target is a nearer row) |
| `rowjump` | Left / Right changed rows |
| `col` | Up / Down reached the right row but not its horizontally closest element (remembered column / first child) |
| `dead` | nothing moved although an in-line neighbour exists |
| `lost` | focus ended on no live focusable |
| `asym` | the opposite key from the target does not come back |

`window.__evsiuNav` exposes `setFocus`, `getCurrentFocusKey`, `doesFocusableExist` and `nextFocusKey(key, dir)` for the audit and e2e.
`e2e/dpad.spec.ts` covers Home / Movies / the title page / Settings with real key presses.

## Writing a page

* Prefer plain `Focusable`s laid out in rows / columns; geometry does the rest. Do not rely on a section remembering a column.
* Use `onArrow` only for behaviour the geometry cannot express (value controls, custom grids); return `false` when you handled it.
* Put sheets, menus and panels in a `FocusSection boundary`.
* A control that must not be a target in some layout takes `focusable={false}` (it gets `data-nofocus`), not `display: none` tricks.

## Batch 7: unbuilt rows, the key governor, the scroll animator (Fire TV smoothness)

What was wrong (reproduced with a held Down at 45 ms on Home, `scripts`-free: `e2e/b7-nav.spec.ts`):

* **Skipped rows / jump to the bottom or the top bar.** `RowView` builds a row's cards only within one screen of the viewport; a row further away is
  a placeholder with no focusable in it. Geometry only knows mounted focusables, so a press that arrived before the next row had mounted passed
  over it: Down from `ROW-leaving-0` landed on the last button of the page, Up on the top bar. Now every placeholder carries `data-ph` and registers
  with `registerPlaceholder()`; Up / Down count it as a candidate row, and when it is the pick the press builds it synchronously (`flushSync`) and
  works the move out again (at most 8 rounds). A page that lazily builds rows should do the same.
* **Top bar.** Up skips the top bar's controls (`.tabbar-wrap`) while any other row lies above, so the bar is entered from the first row only.
* **Column drift.** A run of Up / Down keeps the x it started at (`runX`, re-anchored when the landed row has nothing under it) and orders the next
  row's cards by distance to it; the tiles passed through are kept as a trail, so N Downs then N Ups retrace the same tiles.
* **Held keys.** One move per painted frame (two rAFs) and at least ~70 ms apart (shorter when frames are quick); auto-repeats that arrive meanwhile
  are dropped, distinct presses wait in a queue of three. The old rule (wait for the focus to change, up to 280 ms, drop repeats within 55 ms)
  could not tell "not caught up" from "no target".
* **Scroll.** `nav/scrollAnim.ts`: one rAF loop, exponential ease-out (~200 ms), time based, retargeted in place by the next press, cancelled by
  wheel / touch; `data-fx="off"` and reduced motion jump. A shelf row rests on the 30 % line of the screen (one row of scroll per Down); other
  things move the least that brings them back into the band. Rails scroll the least that clears the edge plus a peek of the next card (was: the
  card to the left gutter, i.e. a screen at a time).
* **Held-key hush.** `html.nav-hold` is on while a key repeats and for 250 ms after: decorative transitions (backdrop crossfade, ambient glow, tab
  bar tint) wait (tv.css).
* **Lanes.** Columns side by side (Search: keyboard and results; Settings: its list and the open page) carry `data-nav-lane`. Up / Down stay in
  the lane and past its end go to the top bar, never into the other column. A lane can name the focus key Left leaves it for as the
  attribute's value (Settings: the open category).
* **Probe.** `nav/perfProbe.ts` records frame durations and long tasks while arrow keys are used; Settings > About shows the line
  (`window.__evsiuPerf.snapshot()` for scripts).
