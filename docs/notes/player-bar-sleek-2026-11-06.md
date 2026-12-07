# Sleek player bar, bigger Play glyph, swarm-only loaders (branch zk-player)

## What changed
1. **VOD bar on the TV layout (`html.layout-tv`, 1080p and 720p)** now matches the Live bar: title (one thin line), then
   `elapsed | scrub bar | remaining` on ONE row, then a short row of primary controls: play, previous, next on the left;
   language (icon only) and More on the right. Removed from the primary row on TV: the "Language" word, the chapter name,
   the volume button (it lives first in the More row; the remote owns volume). Every other capability is unchanged and still on D-pad:
   audio / subtitles / info / InSight / episodes on the tab strip (D-pad Down), the rest behind More.
   Files: `web/src/styles/player-sleek.css` (new, TV-only), `web/src/player/Player.tsx` (volume placement via `tvBar`).
2. **Live channel info**: in release rel-zj it is already INSIDE the one glass bar (`LiveBar inline`, no floating tile) in the
   mock on TV, 720p and phone; I did not find a separate tile to remove. The Live bar got the same spacing / weights as the VOD bar.
3. **Play triangle**: `PlayWheel` (title page, hero, poster chips) draws a larger triangle (a plain Play triangle roughly 2x the old
   area; a slightly larger one inside the Resume ring) and the wheel in capsules is 2.3 rem (2.7 rem TV, 2.1 rem phone).
4. **Loaders**: every player / Live / guide loader was already `GlassLoader` (swarm). The only non-swarm loader left was the
   `fx-sliver` bar (3 px accent bar sweeping across the top) rendered by every `<Spinner/>` (Live guide, recordings, route
   fallback): removed. The avatar studio's "Loading…" text now uses a small swarm. Skeletons (cards, `art-loading`) kept.

## Screens (docs/shots-zk4/)
before2-tv-vod / after-tv-vod, before2-tv-live / after-tv-live, before2-tv-title / after-tv-title, after-tv-home (hero Play),
after-720-*, after-phone-*, after-tv-liveload.

## Not verified
Real Fire TV Stick 4K 2018 (Chromium 85 WebView): grid + `display: contents` are Chromium 85-safe but were only run in desktop Chromium.
