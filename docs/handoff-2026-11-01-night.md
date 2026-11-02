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
4. Not built yet: sports extras (PlayerCutoutCard + headshots, standings movement, F1 page, Olympics/Paralympics, VenueScene, live 2D/3D overlay, MLB pitch/spray, game-page spacing); previews on every tile page; Netflix tile art; persisting collection caches across restarts; per-tile TMDB accuracy audit run from the NAS (use the new audit + TMDB); alt-stream failover tuning (8 s per dead candidate).
