// Reading a track's dialect / regional variant from its tag and title (shared/langvariant.ts has the codes and labels). Kept apart so
// the web's first-load bundle carries only the small label table; this runs on the server (and in tests).
import { VARIANTS } from './langvariant';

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

