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
