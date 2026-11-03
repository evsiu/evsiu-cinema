# Touch rails: the "stuck horizontal scroll" report (backlog 3)

**Repro / regression:** `e2e/r44-touch-rails.spec.ts` (Pixel 7 emulation, raw CDP touch events) swipes every kind of rail from a spot on a tile, reverses, flicks,
taps a card and swipes again, plus a press-and-hold-then-drag on a card (Movies): Home and Movies rows, the sports time rail, the score ticker and the sports game grids (the last two skip when the
mock data does not overflow). Older checks: `e2e/r42-touch-rail.spec.ts` (Home row before/after a tap, vertical pass-through, the stall
watchdog), `e2e/r41-tile-previews.spec.ts`.

## What the investigation found

* In Chromium touch emulation every rail follows the finger, reverses and flicks, from the gutter and from a tile, before and after a tap. No
  rail is trapped by scroll-snap any more (`proximity` everywhere, `none` on the sports time rail), no CSS `touch-action` on a tile or on an
  ancestor of a rail blocks a pan, and the three programmatic writers of `scrollLeft` (D-pad reveal `nav/railReveal.ts`, position restore
  `nav/restore.ts`, sports `goLive`) all stand down for touch / user input (`byTouch`, `input` counter on `touchstart`).
* **No root cause was reproducible in emulation.** One defensive change was made on the way: a card that takes focus from a finger could arm
  the expanded-tile panel (`Preview.tsx tileDwell(..., byFocus = true)`, 1.2 s), i.e. a video decoder and a layer growing over the rail the finger
  is dragging. Touch input now never arms the focus dwell (`inputIsTouch()` from `nav/railReveal.ts`; D-pad / keyboard focus clears touch input
  and still dwells). In Chromium emulation a touch does not reach that path (the hold-then-drag spec passes with and without the change), so this
  is a guard against the device case, not a proven fix; the unit test `tests/unit/rail-reveal.test.ts` pins it.
* The runtime safety net from backlog 2 stays: `nav/railWatch.ts` posts a `rail-stall` client-log breadcrumb (with the rail's computed
  snap / touch-action / overflow and the active element) and loosens the rail when a horizontal drag is ignored. If the reported symptom is a
  device-only one (iOS Safari rubber-band inside a rail, Android WebView pointer capture), the next report arrives as that breadcrumb with the
  exact rail state: look for `rail-stall` in the client log.

## Not reproducible here (device only)

iOS Safari's own scroll chaining and rubber-banding, and Samsung / Fire TV WebView touch handling, cannot be driven from Chromium
emulation. A rail that still sticks on an iPhone should leave a `rail-stall` breadcrumb; without one the cause is outside the page's scripts.
