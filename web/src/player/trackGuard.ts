// Kept apart from subs.ts (which loads libass / PGS code) so the guard is tiny and testable on its own.
type Dispose = () => void;

/**
 * Only the subtitles the person picked ever show. A browser may switch a text track on by itself after the page set the modes
 * (Chrome's caption preference picks the FIRST <track>, which on Spider-Man was a sideloaded Arabic file; hls.js adds its own
 * tracks): every later 'addtrack' / 'change' puts the modes back. `keep` names the track(s) that may show.
 */
export function guardTextTracks(video: HTMLVideoElement, keep: (tt: TextTrack) => boolean): Dispose {
  const list = video.textTracks;
  const apply = () => {
    for (const tt of Array.from(list)) {
      if (!keep(tt)) {
        if (tt.mode !== 'disabled') tt.mode = 'disabled';
      } else if (tt.id && tt.mode !== 'showing') tt.mode = 'showing';
    }
  };
  apply();
  list.addEventListener?.('addtrack', apply);
  list.addEventListener?.('change', apply);
  return () => {
    list.removeEventListener?.('addtrack', apply);
    list.removeEventListener?.('change', apply);
  };
}
