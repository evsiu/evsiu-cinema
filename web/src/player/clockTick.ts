// When a video timeupdate (4 a second) has to re-render the player.
//
// The player is one large component: setting its clock re-renders it and every control under it (about 30 components, a style
// recalculation and a layout) on each timeupdate, also while only the picture is on screen. Measured 9 Dec 2026 (desktop Chrome at
// 4x CPU, a film playing with the controls hidden): 306 ms of script, 53 ms of style and 32 ms of layout every 10 s, of which the
// clock was 80 % of the script and all of the style and layout.
//
// While anything that shows the clock is on screen (the bar, a panel, the strip, a paused frame, the corner player) every timeupdate
// still renders, as before. While only the picture shows, the clock renders once a second and at once at every moment the hidden
// player reacts to: a skip-intro/recap segment starting or ending, the credits (the Up Next card), the half-way and last-5-minutes
// marks (preparing the next episode); while the Up Next card (a countdown) is up it renders 4 a second again. Nothing on screen
// changes later than it did.

/** the positions (s) where something on screen or a background step changes, for a film or episode of `dur` seconds */
export function clockMarks(segments: { startSec: number; endSec: number }[], dur: number, creditsAt: number | undefined): number[] {
  const out: number[] = [];
  for (const s of segments) out.push(s.startSec, s.endSec - 0.5);
  if (dur > 0) {
    out.push(creditsAt ?? dur - Math.min(20, dur * 0.1), dur * 0.5, dur - 300);
  }
  return out.filter((x) => Number.isFinite(x) && x > 0);
}

/** should the clock move from `shown` (what the player last rendered) to `now`? */
export function clockRenders(shown: number, now: number, uiVisible: boolean, marks: number[]): boolean {
  if (now === shown) return false;
  if (uiVisible) return true;
  if (Math.floor(now) !== Math.floor(shown)) return true;
  for (const m of marks) if (shown < m !== now < m) return true;
  return false;
}
