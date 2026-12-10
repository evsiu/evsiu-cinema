// Dialects and regional variants (Edison, 10 Dec: "Chinese" must say Mandarin or Cantonese; the same for Latin American / Spain Spanish,
// Brazil / Portugal Portuguese, Canada / France French, and Simplified / Traditional Chinese subtitles). A variant is only ever read from
// evidence: the track's language tag (yue, cmn, pt-BR, es-419, zh-Hant...) or words in its title ("Cantonese", "Latino", "繁體", "VFQ").
// Without evidence a track stays plain "Chinese" / "Spanish": nothing is guessed. Codes are lower-case `<base>-<variant>` ('zh-yue').
// Pure; tests in tests/unit/lang-variant.test.ts.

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

/** ISO 639-2/B and -T and common 3-letter tags of the four languages with variants -> their 2-letter base */
const BASE3: Record<string, string> = { chi: 'zh', zho: 'zh', yue: 'zh', cmn: 'zh', spa: 'es', por: 'pt', pob: 'pt', fre: 'fr', fra: 'fr' };

/** a tag alone that names the variant (Jellyfin / ffprobe / OpenSubtitles spellings) */
const BY_TAG: Record<string, string> = {
  yue: 'zh-yue', 'zh-yue': 'zh-yue', cmn: 'zh-cmn', 'zh-cmn': 'zh-cmn',
  'zh-hans': 'zh-hans', 'zh-cn': 'zh-hans', 'zh-sg': 'zh-hans', chs: 'zh-hans', zhs: 'zh-hans',
  'zh-hant': 'zh-hant', 'zh-tw': 'zh-hant', 'zh-hk': 'zh-hant', 'zh-mo': 'zh-hant', cht: 'zh-hant', zht: 'zh-hant',
  'es-419': 'es-419', 'es-mx': 'es-419', 'es-la': 'es-419', 'es-ar': 'es-419', 'es-co': 'es-419', 'es-us': 'es-419', ea: 'es-419',
  'es-es': 'es-es',
  'pt-br': 'pt-br', pob: 'pt-br', pb: 'pt-br', 'pt-pt': 'pt-pt',
  'fr-ca': 'fr-ca', 'fr-fr': 'fr-fr',
};
/** zh-tw / zh-hk name a script for text, not what is spoken: for audio only the spoken tags count */
const SCRIPT_ONLY = new Set(['zh-hans', 'zh-hant']);

/** words in a track title; [variant, rule, for, needsTag]: 'audio' = only spoken, 'sub' = only written, 'any' = both. needsTag: a short
 *  token ("LA", "BR", "TC") that means something else in an untagged title, so it only counts when the tag already says the language */
const WORDS: [string, RegExp, 'audio' | 'sub' | 'any', boolean?][] = [
  ['zh-yue', /cantonese|粵語|粤语|廣東話|广东话|粵|粤/i, 'any'],
  ['zh-cmn', /mandarin|國語|国语|普通話|普通话|華語|华语/i, 'audio'],
  ['zh-hans', /simplified|简体|簡體|简中|zh[-_]?(?:hans|cn|sg)(?![a-z])/i, 'sub'],
  ['zh-hans', /(?:^|[^a-z])(?:chs|zhs|sc|gb)(?![a-z])/i, 'sub', true],
  ['zh-hant', /traditional|繁體|繁体|繁中|zh[-_]?(?:hant|tw|hk)(?![a-z])/i, 'sub'],
  ['zh-hant', /(?:^|[^a-z])(?:cht|zht|tc|big5)(?![a-z])/i, 'sub', true],
  ['es-419', /latin|latino|latam|lat\.?\s*am|hispanoam|mexic|es[-_](?:419|mx|la)(?![a-z0-9])/i, 'any'],
  ['es-419', /(?:^|[^a-z])la(?![a-z])/i, 'any', true],
  ['es-es', /castil|castellano|spain|españa|espana|european|(?:^|[^a-z])es[-_]es(?![a-z])/i, 'any'],
  ['pt-br', /brazil|brasil|dublado|(?:^|[^a-z])pt[-_]?br(?![a-z])/i, 'any'],
  ['pt-br', /(?:^|[^a-z])br(?![a-z])/i, 'any', true],
  ['pt-pt', /portugal|european|(?:^|[^a-z])pt[-_]pt(?![a-z])/i, 'any'],
  ['fr-ca', /canad|qu[ée]b[eé]c|qu[ée]becois|(?:^|[^a-z])(?:vfq|fr[-_]ca)(?![a-z])/i, 'any'],
  ['fr-fr', /france|parisian|(?:^|[^a-z])(?:vff|truefrench|fr[-_]fr)(?![a-z])/i, 'any'],
];

/** the 2-letter base of a tag ('chi' / 'yue' / 'zh-Hant' -> 'zh'); undefined when it isn't one of the variant languages */
function baseOf(tag: string): string | undefined {
  const t = tag.toLowerCase();
  const head = t.split(/[-_]/)[0]!;
  if (['zh', 'es', 'pt', 'fr'].includes(head)) return head;
  return BASE3[head];
}

/**
 * The variant code of a track ('zh-yue'), or undefined when the tag and title don't say. `kind` matters for Chinese: "Simplified" /
 * "Traditional" are scripts (subtitles), "Mandarin" is speech (audio). A title is only read when the tag is one of the four variant
 * languages or unknown, so an English track called "English (Latin America sub)" can't turn into Spanish.
 */
export function trackVariant(language: string | null | undefined, title: string | null | undefined, kind: 'audio' | 'sub'): string | undefined {
  const tag = (language ?? '').trim().toLowerCase().replace('_', '-');
  const byTag = BY_TAG[tag];
  if (byTag && !(kind === 'audio' && SCRIPT_ONLY.has(byTag))) return byTag;
  const base = tag && tag !== 'und' ? baseOf(tag) : undefined;
  if (tag && tag !== 'und' && !base) return undefined;
  const text = title ?? '';
  if (!text) return undefined;
  const hits = WORDS.filter(([v, rx, k, needsTag]) => (k === 'any' || k === kind) && (base ? VARIANTS[v]!.base === base : !needsTag) && rx.test(text)).map(([v]) => v);
  // "European" alone fits Spain and Portugal: the base decides; two different answers left = no answer
  const uniq = [...new Set(hits)];
  if (uniq.length === 1) return uniq[0];
  if (uniq.length === 2 && uniq.every((v) => v.endsWith('-es') || v.endsWith('-pt')) && base) return uniq.find((v) => VARIANTS[v]!.base === base);
  return undefined;
}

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
