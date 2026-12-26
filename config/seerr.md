# Seerr (Jellyseerr) servers: regular, 4K and an optional 8K

Seerr only knows two kinds of server per service: **regular** and **4K**. evsiu Media maps its two quality lanes onto
them; Prowlarr, AltMount and rclone are resolution-agnostic (they move whatever release Radarr/Sonarr pick).

| Lane in the app | Seerr | Radarr / Sonarr instance | Profile (config/recyclarr.yml) | Root folder |
|---|---|---|---|---|
| **Play now** (default) | regular server, **Default server** on | `radarr` / `sonarr` | Best available (4K first) — 4K, then 1080p, own language; anime: Best available (anime) | `/mnt/media/movies`, `/mnt/media/tv` |
| **Best quality** | **4K server** on | `radarr-4k` / `sonarr-4k` | Best quality (Remux 2160p) — UHD remux, TrueHD Atmos / DTS:X | `/mnt/media/movies-4k`, `/mnt/media/tv-4k` (= `LIBRARY_4K_PATHS`) |
| 8K (optional) | the same 4K server, profile override | `radarr-4k` / `sonarr-4k` | 8K (optional) | same as Best |

## Settings → Services

Radarr (and the same for Sonarr):

1. **Radarr (Play now)** — Default server ✓, 4K server ✗, quality profile *Best available (4K first)*, minimum
   availability *Released*, tags as you use them (the BFF's pre-warm tag, see MAINTAINERR.md), **Enable scan** ✓.
2. **Radarr 4K (Best quality)** — Default server ✓ (default *for 4K*), **4K server ✓**, quality profile *Best quality
   (Remux 2160p)*, root `/mnt/media/movies-4k`, Enable scan ✓.

Jellyfin settings in Seerr: enable the library sync for both the regular and the 4K libraries, so `mediaInfo.status4k`
and `jellyfinMediaId4k` fill in (the app's Best-quality lane reads them).

## Users and permissions

- Everyone who should be able to ask for Best quality needs **Request 4K** (and **Request 4K Movies / Series**). Kids
  profiles: regular requests only.
- Quotas per profile are set by evsiu Media (Settings → Profiles → edit → Limits) through Seerr's
  `/user/{id}/settings/main`.

## 8K — only with an 8K display

There is no 8K server type in Seerr and no 4320p quality in Radarr/Sonarr (8K releases parse as 2160p). If an 8K
screen ever joins the house:

1. Import `config/radarr-cf-8k.json` / `config/sonarr-cf-8k.json` (custom format "8K (4320p)") and give it +10000 in the
   *8K (optional)* profile; Recyclarr creates the profile.
2. In Seerr, request with **Advanced → Quality profile: 8K (optional)** on the 4K server (admins, or users with
   *Advanced Requests*). Don't make it the 4K server's default: a 4K TV would then get 8K files the NAS has to scale
   down in real time, which the app warns about and avoids whenever a 4K version exists.

The S95 is a 4K panel (Samsung UHD models decode at most 4096×2160): for it, Best quality = 4K remux.

## Audio

Seerr doesn't choose audio — the Radarr/Sonarr profiles do (TrueHD Atmos > DTS:X > DD+ Atmos > lossless > lossy, TRaSH
scores), and evsiu Media chooses the track per device at play time (DD+ Atmos on the TV, TrueHD Atmos on the Shield).
