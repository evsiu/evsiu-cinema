# Is it out yet?

A film is fetched only once it is out for home viewing. `shared/release-gate.ts` (`filmVerdict`) decides, from everything known:

| Source | What is read |
|---|---|
| Radarr | digital and disc dates, cinema date, status |
| TMDB release list (through Seerr) | digital, disc and TV dates; cinema dates (a festival premiere only when there is nothing else) |
| Streaming services (TMDB / JustWatch, through Seerr) | services that stream it now; "buy" is ignored, stores list pre-orders there |

1. Any source with a home date that has passed, or a service that streams it: **out**.
2. Every cinema date is ahead or in the last 90 days: **not out**, "Still only in cinemas". Nothing overrides this.
3. The dates are missing, still ahead long after cinemas, or in conflict: **not out**, with an "It’s already out" button (`POST /api/mark-out`).
4. More than 90 days after cinemas with no home date: **out**.

A copy on an indexer is never evidence of a release, and cinema recordings are refused whatever the verdict (`theatreCopy` in `release-rank.ts`).

Episodes: the air day decides (TMDB's or Sonarr's, whichever has come); any episode can be marked as already out.

**Why was a title refused?** `GET /api/admin/release-checks` (admin) lists the last 300 refusals: the sources read, the date each gave and the rule that stopped it, plus every title marked as out. The same detail is in the audit log (`request.not-released`, `release.prefilter.not-released`, `release.mark-refused`).

New code that starts a film search must ask `homeGateOf` / `releasedMovieIds` (`server/src/arr/home-release.ts`) first.
