# Is it out yet?

The usual gate comes first: Radarr's own verdict where it knows the film, else TMDB's date (`movieGate`, `tmdbDateGate` in `shared/release-gate.ts`). A film it lets through is not looked at again.

When it says "not out", one wrong or missing date must not decide alone, so `filmVerdict` reads every source:

| Source | What is read |
|---|---|
| Radarr | digital and disc dates, cinema date, status |
| TMDB release list (through Seerr) | digital, disc and TV dates; cinema dates (a festival premiere only when there is nothing else) |
| Streaming services (TMDB / JustWatch, through Seerr) | services that stream it now; "buy" is ignored, stores list pre-orders there |

1. A home date that has passed, or a service that streams it: **out**.
2. Every cinema date is ahead or in the last 90 days (in any country): **not out**, as the usual gate says.
3. The date is late (its cinema run ended over 90 days ago), missing although TMDB calls the film released, or in conflict: **Play works as usual** and the page mentions the listed day in small text. Pressing Play is remembered, so later searches don't wait for that date. When nobody has a copy, the waiting screen says so.
4. Nothing speaks against the date: **not out**, as the usual gate says.

A copy on an indexer is never evidence of a release.

Episodes: the air day decides (TMDB's or Sonarr's, whichever has come). An episode dated ahead although a later one of its season has aired plays as usual too, with the listed day under it.

**Why was a title refused?** `GET /api/admin/release-checks` (admin) lists the last 300 refused films: the sources read, the date each gave and the rule that stopped it, plus the films Play was pressed on despite their date.

## Cinema recordings

Recordings made in a cinema (CAM, TELESYNC, TELECINE) and screeners are a quality rule like any other: refused for every film, whatever its release dates, also as the last resort (`theatreCopy` in `release-rank.ts`). Nothing else depends on whether a film is in cinemas.

**Radarr's own searches** get the same rule: the app keeps a custom format "Cinema recording or screener" in Radarr, scored -10000 in every profile (`server/src/arr/theatre-format.ts`), and puts it back within an hour when Recyclarr's nightly sync resets it. A score somebody set by hand is left alone.

## Label check
A film's file is compared with what its release name promised (`server/src/pipeline/label-check.ts`), before it is called ready and in the healer's sweep. Radarr has read the file already, so it costs nothing extra. Release dates play no part.

| Promise | Refused when |
| --- | --- |
| 2160p, 1080p, 720p | both sides of the picture fit the class below |
| the data rate | a REMUX under 10,000 (2160p) or 4,000 kbit/s (1080p); any copy under 1,000 / 300 / 150 kbit/s |
| the length | shorter than 45 % of the film's listed length |
| 5.1 or 7.1 | the only track is mono or stereo |

What a label doesn't promise isn't judged, so an honest mono, stereo, 4:3, small or DVD copy passes. Length and sound only refuse a copy while another one is known, and only once per film; at most 3 copies of a film are refused. Files put there by hand, files older than a day and files that played well are never judged.

It can't see a recording that was saved at the promised size with 5.1 sound: the numbers are right, the picture is not. It covers films, not episodes.
