# Art fitting and preview volume (2026-11-06, branch zk-art-volume)

Feedback (photo of the Fire TV, Movies hero for "Spider-Man: Brand New Day"): the actor's forehead was cut off at the top edge of the hero. "Make sure posters are
being sized properly ... fit them all properly." And: "change it so preview volumes default matches the actual volume your content plays at."

## A. Art fitting

### What was wrong
1. **Hero crop.** `.hero` is 92.6 vh tall and full width: 1920x1000 on a TV, a 1.92:1 box. A 16:9 backdrop (1.78:1) covers it by width, so 80 px of height is
   lost, and `object-fit: cover` with the default `50% 50%` took 40 px from the top. TMDB stills often have the head 3-8 % from the top, so the forehead went.
   The trailer `<video>` on top of the still had the same crop.
2. **Poster / tile overscan.** `.fx-art` is 10 px larger than its card on every side (room for the tilt parallax) and the card clips it. On a TV there is no
   tilt (glass-lite), but the 10 px was still cut: 3 % off the top of a 2:3 poster, 4 % off each side.
3. **Pictures of the wrong shape for their slot.** A 2:3 poster used as a hero backdrop was zoomed to a 1/3.6 horizontal slice (a face-sized strip of a poster, upscaled);
   a 2.39:1 banner in a poster tile the same the other way; a 4:3 still in a 16:9 tile lost its top (heads).
4. Not wrong: nothing was stretched anywhere (every `.art` is `object-fit: cover`/`contain`), image widths come from `art/sizes.ts` (laid-out width x DPR x lift, TV: 1x and
   never above 1920), `decoding=async`, lazy by IntersectionObserver, 2:3 / 16:9 tile sizes come from `--poster-w` / `--land-w` and are unchanged.

### What changed (all in `web/src/styles/art-fit.css`, plus small hooks)
* **Focal point.** `--focal-x` / `--focal-y` (default `50% 22%`; `12%` on layout-tv, `8%` in the TV hero, where the slack is only 80 px and the bottom is under the scrim)
  drive `object-position` of the hero still, the Ken Burns layer, the hero / title trailer, tile previews, tile art and the genre header. A picture can carry its own focal point:
  `ImageRef { kind: 'url', focal?: { x, y } }` (0..1). `Art` applies it inline, `Hero` sets the two variables on `.hero-art` so the still and the trailer agree.
  **Neither Jellyfin nor TMDB provides a focal point** (checked the server maps and image proxy: no face / focal data in either), so today every picture uses the default; the
  hook is there for a future server-side detection (sharp `attention` crop, or a Jellyfin plugin).
* **Letterbox, no stretch.** `Art` stamps a loaded image with `data-ar` (`portrait | square | land | wide`, `web/src/art/fit.ts`) and `--art-src` (its own URL).
  Portrait / square art in a landscape slot (hero, title backdrop, 16:9 tiles, tile previews) and landscape / wide art in a 2:3 poster slot is shown whole
  (`object-fit: contain`) over a darkened zoomed copy of itself. No blur filter (a full-screen filter pass is what a Fire Stick cannot afford). In the hero a portrait picture
  sits at the right (text is on the left) and below the nav bar (6.5 rem of top padding). On a phone a portrait picture fills the portrait hero (cover).
* **Overscan.** `.fx-art` is exactly the card on TV / glass-lite / reduced motion; desktop keeps the 10 px for the tilt.
* A poster slot shows the top of a taller-than-2:3 picture (`50% 8%`).

### Left as it is (decisions)
* Phone / tablet hero: a 16:9 backdrop in a portrait box is a slice by design (height-bound, so nothing is lost vertically; x focal stays 50 %). Recommended later: use the portrait
  poster art for phone heroes.
* A source picture much smaller than its slot (tiny 60x90 poster) is upscaled by the browser; the proxy never enlarges. Not hidden.
* Up Next episode stills, player bar, downloads: other agents' areas; their images are measured by the same sweep and pass (no stretch, right width).

### Test tooling
* `?artTest=1` (mock build only, `web/src/art/procedural.ts`): poster / backdrop / still art comes from `/api/img?src=art:<variant>:<seed>`.
* `e2e/support/artFit.ts`: answers those requests with synthetic pictures: 2:3, 1:2, square, tiny, 2.39:1, 16:9, 4:3, a poster as a backdrop; each has a "face" circle whose top
  edge is 3 % from the picture's top, a yellow frame (any crop shows), a green square (distortion shows), diagonals and a label.
* `e2e/zk8-art-fit.spec.ts` (TV 1080, TV 720, tablet, phone; "mixed" and "normal" passes): no stretched `<img class="art">`; requested width not too small / not oversized (TV never above 1920);
  hero `object-position` y <= 25 % and `--focal-y` <= 25 %, and the head's top edge is not cropped; a picture of the wrong shape is `contain`. `ART_SHOTS=1` writes
  `test-results/art-fit/<vp>-<pass>-<page>.png`. Local run without the repo's webServer: `playwright.zk8.config.ts` against a running mock server (`E2E_PORT=6083`).
* `tests/unit/art-fit.test.ts`: shape classification and focal handling.

## B. Preview volume

* **One persisted value.** The player keeps its volume in `localStorage` `evsiu.cinema.player.volume` = `{ v, muted }` and mirrors it to the profile settings `playerVolume` / `playerMuted`.
  `shared/previewVolume.ts` (`PLAYER_VOLUME_KEY`, `playbackVolume`, `resolvePreviewVolume`) reads exactly that: this device's value first, else the profile setting, else 100.
* **Default = match.** New setting `previewVolumeMode: 'match' | 'custom'` (default `match`; profiles saved before it exist get `match` from the defaults merge, so everyone switches over,
  including those who still have the old stored `previewVolume: 60`). `match`: the preview slider position equals the playback one, and the same taper (`previewGain` = `playerGain` = x^1.5)
  gives the same level, on web and TV (`TV_VOLUME_SCALE` is 1). Playback muted: previews silent. `custom`: the old `previewVolume` level, never above the playback volume.
* **Where.** `usePreviewVolume()` / `usePreviewSound()` in `Preview.tsx` (hero, title page, tile previews). Moving the hero / title slider picks `custom`.
* **Settings.** The existing Previews group: "Preview volume: Match playback (default) / Custom"; the old "Custom preview volume" row shows only in Custom.
* **Fade.** Sound fades in over 900 ms (was 400 ms; fade-out stays 400 ms); changes of level glide over 150 ms.
* **Unchanged rules.** Autoplay policy (start muted when the browser refuses audible autoplay, one click on the toggle enables it), Settings > Preview sound, Autoplay previews, and no
  trailers on cellular / Save-Data / 2G-3G (`previewsAllowed`).
* Tests: `tests/unit/art-volume.test.ts` (resolution, clamping, never above playback), `e2e/zk8-preview-volume.spec.ts` (hero preview volume equals the player's saved value; muted player;
  the player writes the value the next preview reads).

## Not verified here
Real Fire TV / Fire Stick (decode cost, the actual crop on the user's TV, audio levels of real trailers: trailers are mastered louder than films, so "match playback" may feel louder than the old 60 %
default; `custom` is one tap away), real TMDB art (the head positions in the sweep are synthetic).
