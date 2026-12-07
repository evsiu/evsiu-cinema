# Keep-while-watching: Maintainerr rules from the progress ledger

Maintainerr evicts on-demand titles to keep the library small. It must never evict something a profile is in the
middle of, or the episode someone is about to watch. Jellyfin alone can't tell it that reliably (its play state is per
item id and is lost when a title is evicted and re-imported), so the BFF computes the protected set from **every
profile's progress ledger** and publishes it as a tag in Radarr / Sonarr. Maintainerr only has to exclude that tag.

## The rule (shared/protect.ts)

A movie, or a whole series, is **protected** while ANY profile:

1. had activity on it in the last **30 days** (watching, finishing, rewatching — anything), or
2. started it, has **not finished** it, and has not been idle on it for more than **60 days**.

So a title becomes evictable only when every profile that started it has finished it or abandoned it (60 days idle),
and nobody touched it for 30 days. For a series, the episode each active viewer is on plus the **next 2 episodes** are
listed as well (`keepEpisodes`); the next episode's head is also kept in the BFF's RAM head store, so it starts instantly.

"Finished" = played (Jellyfin's Played flag or > 90 % watched). Played is sticky: a later partial rewatch doesn't make
a finished title "in progress" again unless the profile explicitly marks it unwatched.

## How it reaches Maintainerr

```
progress ledger (SQLite, every profile)
   └─► protectedTitles()  ──►  Radarr tag "evsiu-keep" on protected movies       (PUT /api/v3/movie/editor, applyTags add/remove)
                          ──►  Sonarr tag "evsiu-keep" on protected series       (PUT /api/v3/series/editor)
Maintainerr rule: "tag does not contain evsiu-keep"  ──►  only untagged titles can match the eviction rule
```

- Sync runs every `KEEP_TAG_EVERY_MIN` (60) minutes, first one a minute after start, and on demand from
  `POST /api/admin/protected/sync` (admin, audit-logged).
- The tag is created if missing (`POST /api/v3/tag`). Titles that stop being protected lose the tag; tags set by
  anything else are left alone.
- Radarr movies are matched by TMDB id; Sonarr series by TVDB id (or TMDB id where Sonarr has it).
- Config: `RADARR_URL`, `RADARR_API_KEY`, `SONARR_URL`, `SONARR_API_KEY`, `KEEP_TAG` (default `evsiu-keep`).

Contract tests (`tests/contract/round5.test.ts`) run the sync against fake Radarr / Sonarr and validate every request
against the published OpenAPI specs in `contracts/`.

## Maintainerr setup

Add the condition to each collection's rule group (Movies → Radarr, Shows → Sonarr) **with AND**, so it can only
narrow what the existing rules already select:

| Collection | Application | Property | Operator | Value |
|---|---|---|---|---|
| Movies — on demand | Radarr | Tags | not contains | `evsiu-keep` |
| Shows — on demand | Sonarr | Tags | not contains | `evsiu-keep` |

Keep your existing conditions (e.g. "Date added before 30 days", "Plex/Jellyfin — last viewed more than 30 days ago",
"not in a kept library"). Recommended: set the collection's "Delete after" delay to at least 1 day, so a profile that
starts a title right before a run still gets it tagged in time.

Episode-level protection: Maintainerr's Sonarr actions remove whole seasons or series; with the tag on the series the
whole series is kept while anyone watches it. If you use season-level rules, add `Sonarr — Season number` conditions
of your own; the BFF's `keepEpisodes` list (in `/api/admin/protected`) tells you which seasons are live.

## Checking it

- Settings → History → **Kept while someone is watching** (admin) lists every protected title, who is watching, where they are,
  why it's protected and until when (`GET /api/admin/protected`).
- Radarr/Sonarr → filter by tag `evsiu-keep`.
- The audit log (Settings → Security → Activity log) records each manual sync with the counts added / removed.

## After an eviction anyway

If a title is evicted (or deleted by hand) and requested again, the ledger still has every profile's position and
watched state. When the re-import appears under a new Jellyfin item id, the BFF writes the position back into
Jellyfin's UserData for that item (`POST /UserItems/{id}/UserData?userId=`), so Swiftfin / Infuse / Jellyfin apps see
the same resume point; Continue Watching kept showing it meanwhile, labelled "On demand".

## Ephemeral library (the janitor)

Streamed media doesn't stay on the NAS. `server/src/pipeline/janitor.ts` (policy: `shared/janitor-policy.ts`) runs every
`JANITOR_EVERY_MIN` (30) minutes, first 5 minutes after start, and removes files through Radarr / Sonarr:

| What | Leaves when |
|---|---|
| Movie | every profile that started it finished it (Played or > 90 %) and the last activity is > `JANITOR_FINISHED_GRACE_H` (24) h old · nobody started it within `JANITOR_UNSTARTED_DAYS` (7) of the import · every starter idle > `JANITOR_IDLE_DAYS` (3 — Play is temporary; a re-request resumes from the ledger. Downloads are different: that copy lives on the device, 14 days / 48 h after first play) |
| Episode file | every active viewer of the series finished it (or is past it) + 24 h · nobody started it within 7 days of its import · every viewer idle > 3 days. Never an active viewer's current episode or the next 2 |
| Series | no files left (or all leaving), nothing monitored-and-missing, nobody mid-series, added > 6 h ago → removed from Sonarr |
| Never | anything in the download queue; anything outside `JANITOR_ROOTS` (`/media/movies,/media/tv`) **and** the arr's own root folders; sports (Sportarr isn't handled) |

Actions (`JANITOR=on`): Radarr `DELETE /api/v3/movie/{id}?deleteFiles=true&addImportExclusion=false`; Sonarr
`DELETE /api/v3/episodefile/{id}` + `PUT /api/v3/episode/monitor {monitored:false}`, or `DELETE /api/v3/series/{id}?deleteFiles=true&addImportListExclusion=false`;
Jellyfin `DELETE /Items/{id}` for the removed items (a scan alone keeps items whose folder became empty), then a
library refresh; Seerr `DELETE /request/{id}` + `DELETE /media/{id}` for titles gone completely, so they show "On demand".
Jellyfin's Played / positions of every profile are imported first; if Jellyfin can't be read, the run deletes nothing.
`JANITOR=dry` audits what it would do; `off` disables it. Settings → **Storage on the NAS** (admin) lists everything with
size and leave date, and has **Clean up now**. The progress ledger is never touched, so a re-request resumes.
