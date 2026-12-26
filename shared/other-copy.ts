// "Get another copy" on a title's "..." menu (26 Dec 2026: a friend's Naruto came as a French copy with nothing in English). Offered when
// the copy here has neither sound nor subtitles in the viewer's language; the server then looks for one made for other viewers
// (server/src/pipeline/copy-swap.ts). One rule for the button and for the server's own check.
import { lang2 } from './lang-codes';

const base = (c: string): string => lang2(c.toLowerCase()).split('-')[0]!;

/** does the copy have nothing in any of these languages? Tracks without a language tag say nothing; no known sound at all = can't tell */
export function lacksLanguage(audio: string[] | undefined, subtitles: string[] | undefined, yours: string[]): boolean {
  const mine = new Set(yours.filter(Boolean).map(base));
  const sound = (audio ?? []).filter((c) => c && base(c) !== 'und').map(base);
  if (!mine.size || !sound.length) return false;
  return ![...sound, ...(subtitles ?? []).filter(Boolean).map(base)].some((c) => mine.has(c));
}
