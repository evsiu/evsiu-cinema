// Dialects and regional variants (Edison, 10 Dec: "Chinese" must say Mandarin or Cantonese; the same for Latin American / Spain Spanish,
// Brazil / Portugal Portuguese, Canada / France French, and Simplified / Traditional Chinese subtitles). A variant is only ever read from
// evidence: the track's language tag (yue, cmn, pt-BR, es-419, zh-Hant...) or words in its title ("Cantonese", "Latino", "繁體", "VFQ").
// Without evidence a track stays plain "Chinese" / "Spanish": nothing is guessed. Codes are lower-case `<base>-<variant>` ('zh-yue').
// Pure; tests in tests/unit/lang-variant.test.ts.

/** the plain languages the app offers (code, name): Settings, the title menu, and names read back to codes */
export const BASE_LANGS: [string, string][] = [
  ['en', 'English'],
  ['es', 'Spanish'],
  ['fr', 'French'],
  ['de', 'German'],
  ['it', 'Italian'],
  ['pt', 'Portuguese'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['zh', 'Chinese'],
];

export interface VariantInfo {
  base: string;
  label: string;
  /** a speaker of one variant follows the other without subtitles (Spanish, Portuguese, French: yes; Mandarin / Cantonese: no) */
  mutual: boolean;
}

export const VARIANTS: Record<string, VariantInfo> = {
  'zh-cmn': { base: 'zh', label: 'Mandarin', mutual: false },
  'zh-yue': { base: 'zh', label: 'Cantonese', mutual: false },
  'zh-hans': { base: 'zh', label: 'Chinese (Simplified)', mutual: true },
  'zh-hant': { base: 'zh', label: 'Chinese (Traditional)', mutual: true },
  'es-419': { base: 'es', label: 'Spanish (Latin America)', mutual: true },
  'es-es': { base: 'es', label: 'Spanish (Spain)', mutual: true },
  'pt-br': { base: 'pt', label: 'Portuguese (Brazil)', mutual: true },
  'pt-pt': { base: 'pt', label: 'Portuguese (Portugal)', mutual: true },
  'fr-ca': { base: 'fr', label: 'French (Canada)', mutual: true },
  'fr-fr': { base: 'fr', label: 'French (France)', mutual: true },
};

/** the base language of a code ('zh-yue' -> 'zh', 'es' -> 'es') */
export const variantBase = (code: string): string => VARIANTS[code.toLowerCase()]?.base ?? code.toLowerCase().split(/[-_]/)[0]!;
/** a variant's display name ('zh-yue' -> 'Cantonese'; written Cantonese reads 'Chinese (Cantonese)'); undefined for a plain language */
export const variantLabel = (code: string | undefined, kind: 'audio' | 'sub' = 'audio'): string | undefined =>
  code ? (kind === 'sub' && code.toLowerCase() === 'zh-yue' ? 'Chinese (Cantonese)' : VARIANTS[code.toLowerCase()]?.label) : undefined;

/**
 * How well a track in `track` (a variant code, or a plain language) fits a wish for `want`: 2 = the same variant (or no variant wished),
 * 1 = the track doesn't say, or a variant its speakers follow (Latin American for a Spain viewer), 0 = no.
 * Mandarin for a Cantonese wish (and the other way round) is 0: they are different spoken languages. Bases must already agree.
 */
export function variantFit(want: string | undefined, track: string | undefined): 0 | 1 | 2 {
  const w = want && VARIANTS[want] ? want : undefined;
  const t = track && VARIANTS[track] ? track : undefined;
  if (!w || w === t) return 2; // no variant wished: every variant fits
  if (!t) return 1;
  return VARIANTS[w]!.mutual && VARIANTS[t]!.mutual ? 1 : 0;
}
