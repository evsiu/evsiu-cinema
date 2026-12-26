# Is it out yet?

The usual gate comes first: Radarr's own verdict where it knows the film, else TMDB's date (`movieGate`, `tmdbDateGate` in `shared/release-gate.ts`). A film it lets through is not looked at again.

When it says "not out", one wrong or missing date must not decide alone, so `filmVerdict` reads every source:

| Source | What is read |
|---|---|
| Radarr | digital and disc dates, cinema date, status |
| TMDB release list (through Seerr) | digital, disc and TV dates; cinema dates (a festival premiere only when there is nothing else) |
| Streaming services (TMDB / JustWatch, through Seerr) | services that stream it now; "buy" is ignored, stores list pre-orders there |

1. A home date that has passed, or a service that streams it: **out**.
2. Every cinema date is ahead or in the last 90 days: still **not out**, and it can't be marked as out.
3. The dates are missing, still ahead, or in conflict: **not out**, with an "It’s already out" button (`POST /api/mark-out`), which starts the fetch.

A copy on an indexer is never evidence of a release.

Episodes: the air day decides (TMDB's or Sonarr's, whichever has come); any episode can be marked as already out.

**Why was a title refused?** `GET /api/admin/release-checks` (admin) lists the last 300 refused films: the sources read, the date each gave and the rule that stopped it, plus everything marked as out.

## Cinema recordings

Recordings made in a cinema (CAM, TELESYNC, TELECINE) and screeners are a quality rule like any other: refused for every film, whatever its release dates, also as the last resort (`theatreCopy` in `release-rank.ts`). Nothing else depends on whether a film is in cinemas.
