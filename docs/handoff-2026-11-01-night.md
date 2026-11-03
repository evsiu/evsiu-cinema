# evsiu Media — status at 2026-11-01 21:50 (live build f0fabc8, deploy prefix 89)

## Deployed today (84–89)
- 84–85: holidays (Holi, Eid al-Adha, Golden Week), pending recordings sweep, hero scoring, logo Latin fallback, NHL/NBA shot maps.
- 86 (acee44c): sequels/franchises adjacent in every row (`groupFranchises` in CatalogView), service categories 3 pages deep + top-up (title in ≤3 rows only to fill a thin shelf), collection discover 2 pages, brand-page row titles in the one app font, "Inside X" placement, live/sports guide slimming.
- 87 (4d6a402): Collections redesign — generative covers (`CollectionCover`), numbered chapter shelves, per-group page personas, Series/Decades/Newest/Top views, relevant-only top-up (`TOP_UP_BELOW` 24). Design review in docs/collections-design-review.md.
- 88 (f49cc2a): Fire TV diagnostics — client errors/long tasks/slow-home posted to /api/client-log; a launch that never painted turns on lite Home next time (no brand shelf/seasonal/lanes); 15 s watchdog offers "Use the lighter page".
- 89 (f0fabc8): Catalog audit (Settings → System health, `/api/admin/catalog-audit`, nightly ~04:10); channel logos load only near the screen (was ~1400 requests per Live open).
- NAS: arr stack upgraded 2026-11-01 21:17 after config backups at /mnt/tank/backups/arr-pre-upgrade-20261101-2117 (prowlarr 2.7.0.5723, sonarr 4.0.20.3014, radarr 6.4.4.10685, bazarr, seerr, lidarr, byparr, gluetun on :latest; altmount/rclone/flaresolverr stay pinned).

## Findings
- Usenet-Crawler "failing" = its free tier returns 429 TooManyRequests; Prowlarr backs it off automatically (6 s → 13 min). Not a bug. Option: cap its Query Limit in Prowlarr, or rely on NZBgeek.
- Right after the upgrade Prowlarr showed "indexer proxies unavailable" while byparr was still starting; recheck.
- No dead files / unused exports found (script check); repo is tidy.

## Still open
1. Fire TV: read /api/client-log breadcrumbs after one relaunch on 89 (what: js-error, longtask, boot:home-slow, boot:previous-launch-never-painted).
2. Needs a real device: ad-timing precision, live pause + adaptive quality, touch-rail stuck scroll.
3. Needs Edison: second Usenet provider login.
4. Built since this handoff (verified against `git log` / code on 2026-11-03; the old "Not built yet" list was stale):
   - Sports: transparent ESPN headshots + `ap-cutout` player hero and roster cutout cards (36d713a, 4d5c05c; `isCutout` in `web/src/components/athlete.tsx`); standings movement vs the previous day (b920da2, a182dd5); F1 and Olympics pages redesigned league-style (8713b19); `VenueScene` live play-location overlay (rink / court / field, gated, 2D only) on the game page and the live player overlay (ad296a6, a182dd5); MLB pitch card and spray chart (a182dd5, 2aa335a); game-page redesign (217bb00). **The 3D court was scrapped by Edison**: there is no 3D overlay and none is planned.
   - Tile previews: landscape/episode cards, Search top hit, hero and title page, louder on TV (ce5b083, e6212e7, 7801939, 75de73e). Poster-grid pages (Browse all, My List, collections, brand pages) use the same cards; no tile surface is known to lack them, but there is no automated per-page check.
   - Netflix tile art (dea08a2, 6d9149e). Collection / brand / studio row caches persist across restarts (bdd3ce4 seerr, 1228d2c rows).
   - TMDB accuracy audit: the tool exists (`npm run audit:tiles`, `shared/catalog/tile-audit.ts`, 429 retry b206e16) and fixes landed (e6212e7, a489e40). **Still open: a full run from the NAS against the live catalog and its findings.**
   - Alt-stream failover tuning: done, 4.5 s per dead candidate (14a440e, was 8 s); fail-fast race with a remembered winner (3d6adc8).
   Genuinely not built: nothing from the old list; the open items are the real-device checks in 2 and the NAS audit run above.
