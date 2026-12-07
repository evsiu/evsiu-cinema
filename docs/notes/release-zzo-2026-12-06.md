# 0.17.27-zzo (2026-12-06): audit fixes

What changes for you:
- **Lips match.** Audio and picture line up on the web app, Fire TV and Tizen (they were 70 to 85 ms apart), after a seek
  too (up to almost a second before), and when switching audio language. 5.1 stays 5.1.
- **Fire TV shows the new design** after an update: the build now carries its version, the app's offline copy is renewed
  with every build, and a TV that starts on an old build switches to the new one at once.
- **D-pad Down moves one row per press** on Home. The Manage button of Up Next / Recently played is one press Up from the cards.
- **No time estimates.** Preparing says what it is doing (Finding a source, Almost there) with the real progress; smart start
  offers "Wait for full quality".
- Holiday rows load as fast as the rest of Home, also on kids profiles; Seerr discovery is fetched once for everyone.
- Phone fixes: empty-state buttons are full finger size, Prepare's buttons no longer touch, cricket scores no longer run into team names.
- Wording: "available to load", never "get".

Details and proof: docs/notes/audit-2026-12/REPORT.md.
