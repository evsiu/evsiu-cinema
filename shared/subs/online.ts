// The subtitle track a play offers when the copy has none in the viewer's language and none to translate from: the server looks for one
// on the subtitle sites while the title plays, and serves it window by window as soon as it is there (server/src/app.ts, evsiu/f/).
// Pure; tests in tests/unit/online-subs.test.ts.
import { langName } from '../lang-names';
import { lang2, lang3 } from '../lang-codes';
import { variantLabel } from '../langvariant';
import type { Track } from '../types';

/** numbered after the translated tracks (translated.ts) */
export const ONLINE_BASE = 950_000;

const partial = (t: Track) => /\b(forced|signs?|songs?|commentary)\b/i.test(t.label);

/** a full track in this language that the copy carries itself */
export const hasOwnSubtitles = (subs: Track[], lang: string): boolean =>
  subs.some((t) => !t.dup && !t.translated && !t.online && !partial(t) && lang3(t.language) === lang3(lang));

/** the languages to look for: the viewer's, then the one being heard; none for a language the list already offers, translated included */
export function onlineLanguages(subs: Track[], want: (string | undefined)[]): string[] {
  const codes = want.map((l) => lang2((l ?? '').toLowerCase()).split('-')[0]!).filter((l) => /^[a-z]{2}$/.test(l) && l !== 'xx');
  return [...new Set(codes)].filter((l) => !hasOwnSubtitles(subs, l) && !subs.some((t) => t.translated && lang3(t.language) === lang3(l)));
}

export function onlineTrack(lang: string, i: number, cues: string): Track {
  return { index: ONLINE_BASE + i, label: `${variantLabel(lang) ?? langName(lang)} · Found online`, language: lang, format: 'vtt', cues, online: true };
}
