// The arr's own ranking for releases the arr has not ranked, and the audio language the viewer chose (9 Dec 2026).
//
// Pure re-ordering (nothing is dropped, nothing is grabbed here, the arr's decision engine still decides on every push):
//
// 1. rank(): hits found through Prowlarr (resolve-ahead before Play, the hedged search when the arr is slow) never saw the quality profile.
//    They were ordered by hedged-search.ts roughRank, which puts 1080p above 2160p and knows nothing of HDR, Atmos, x265 penalties or group
//    tiers: resolve-ahead verified, and Play then grabbed, a 1080p release while the profile ("Best available (4K first)") wanted 4K.
//    Here every title goes through the arr's GET /api/v3/parse (2-16 ms, the arr's own parser and custom-format engine, works for titles of
//    items the arr does not have) and is sorted exactly like the arr sorts: quality (profile order), then custom-format score.
//    Formats that depend on the item (language specs: "Language: Not Original" fires for every unmatched title) or on the size (parse has
//    none) are left out of that score; the arr applies them on push.
//
// 2. The viewer's audio language (Edison, 9 Dec: "the fastest release in the language we select, no extra languages"): the profile's audio
//    language (Settings), or the one picked for this title. When it IS the title's original language (the usual case) nothing moves: the
//    arr's best release is already in it. When it is another language (an English dub of an anime, a Spanish track of an English film), the
//    releases that carry it go first, each group still in the arr's quality order; with none that carries it, the order stays as it is.
//    No extra-languages preference any more: a bigger multi-language file is not preferred.
//
// 3. Anime only (Edison, 22 Dec 2026: "Both, if quality is equal"): a copy with Japanese AND English audio goes before the copy it would
//    replace when it is as good as that one (asGoodAs); otherwise the best Japanese copy stays first. Works inside the groups of 2, so a
//    language picked for the title still wins. Titles already fetched are left alone: nothing here scores a format in the arr, so no upgrade
//    of a file in the library starts from it. ANIME_BOTH_AUDIO=off turns only this off.
// RELEASE_RANK=off disables both (the order is then exactly as before).
import { variantFit, VARIANTS } from '../../../shared/langvariant';
import { THEATRICAL, cutOfRelease } from '../../../shared/cuts';
import { arrCall } from '../arr/arrhttp';
import type { ArrEndpoint } from '../arr/arrstatus';
import { envNumber, envOff } from '../envparse';
import { pickQualityProfile } from './episodeget';
import { looksLikePack } from './hedged-search';
import type { ArrRelease } from './release-prefilter';
import type { TriageCandidate } from './release-triage';

export interface RankConfig {
  mode: 'on' | 'off';
  /** parses running at once against one arr */
  concurrency: number;
  /** wall cap for parsing one list: titles not parsed by then keep their order after the parsed ones */
  deadlineMs: number;
  /** titles parsed per list (NZBgeek answers 100 per query) */
  maxParse: number;
  profileTtlMs: number;
  /** anime: Japanese + English audio first at equal quality */
  bothAudio: boolean;
}

export function rankConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RankConfig {
  const m = (env.RELEASE_RANK ?? 'on').toLowerCase();
  return {
    mode: envOff(m) ? 'off' : 'on',
    concurrency: Math.max(1, Math.min(32, Math.floor(envNumber(env.RANK_PARSE_CONCURRENCY, 12)))),
    deadlineMs: Math.max(100, envNumber(env.RANK_DEADLINE_MS, 1500)),
    maxParse: Math.max(1, Math.floor(envNumber(env.RANK_MAX_PARSE, 120))),
    profileTtlMs: envNumber(env.RANK_PROFILE_TTL_MIN, 10) * 60_000,
    bothAudio: !envOff((env.ANIME_BOTH_AUDIO ?? 'on').toLowerCase()),
  };
}

// ---------------------------------------------------------------- audio languages in a release name (pure)

/** language words a release name uses for its audio tracks; matched only AFTER the year / SxxEyy marker, so "The French Dispatch" is not French */
const LANGS: [string, RegExp][] = [
  ['en', /^(?:english|eng)$/],
  ['fr', /^(?:french|fre|fra|vff|vfq|vf2|vfi|truefrench|vf)$/],
  ['de', /^(?:german|ger|deu)$/],
  ['es', /^(?:spanish|spa|esp|castellano|latino)$/],
  ['it', /^(?:italian|ita)$/],
  ['pt', /^(?:portuguese|por|ptbr)$/],
  ['ja', /^(?:japanese|jpn|jap)$/],
  ['ko', /^(?:korean|kor)$/],
  ['zh', /^(?:chinese|chi|mandarin|cantonese|chs|cht)$/],
  ['ru', /^(?:russian|rus)$/],
  ['hi', /^(?:hindi|hin)$/],
  ['pl', /^(?:polish|pol|pldub)$/],
  ['nl', /^(?:dutch|nld)$/],
  ['sv', /^(?:swedish|swe)$/],
  ['no', /^(?:norwegian|nor)$/],
  ['da', /^(?:danish|dan)$/],
  ['fi', /^(?:finnish|fin)$/],
  ['tr', /^(?:turkish|tur)$/],
  ['ar', /^(?:arabic|ara)$/],
  ['hu', /^(?:hungarian|hun)$/],
  ['cs', /^(?:czech|cze|ces)$/],
  ['uk', /^(?:ukrainian|ukr)$/],
  ['th', /^(?:thai)$/],
  ['he', /^(?:hebrew|heb)$/],
  ['el', /^(?:greek|gre)$/],
  ['vi', /^(?:vietnamese|vie)$/],
  // every other ISO 639-1 language by its English name (Edison, 14 Dec: any language in the world), plus the 3-letter tags Indian
  // multi-language releases use ("Tam.Tel.Hin.Mal.Kan"); short codes that are also English words (ice, lit, per...) are left out
  ['ab', /^(?:abkhazian)$/],
  ['af', /^(?:afrikaans)$/],
  ['am', /^(?:amharic)$/],
  ['an', /^(?:aragonese)$/],
  ['as', /^(?:assamese)$/],
  ['av', /^(?:avaric)$/],
  ['ae', /^(?:avestan)$/],
  ['ay', /^(?:aymara)$/],
  ['az', /^(?:azerbaijani)$/],
  ['ba', /^(?:bashkir)$/],
  ['bm', /^(?:bambara)$/],
  ['be', /^(?:belarusian)$/],
  ['bn', /^(?:ben|bengali)$/],
  ['bi', /^(?:bislama)$/],
  ['bo', /^(?:tibetan)$/],
  ['bs', /^(?:bosnian)$/],
  ['br', /^(?:breton)$/],
  ['bg', /^(?:bulgarian)$/],
  ['ca', /^(?:catalan)$/],
  ['ch', /^(?:chamorro)$/],
  ['ce', /^(?:chechen)$/],
  ['cv', /^(?:chuvash)$/],
  ['kw', /^(?:cornish)$/],
  ['co', /^(?:corsican)$/],
  ['cy', /^(?:welsh)$/],
  ['dv', /^(?:divehi)$/],
  ['dz', /^(?:dzongkha)$/],
  ['eo', /^(?:esperanto)$/],
  ['et', /^(?:estonian)$/],
  ['eu', /^(?:basque)$/],
  ['fo', /^(?:faroese)$/],
  ['fa', /^(?:farsi|persian)$/],
  ['fj', /^(?:fijian)$/],
  ['ff', /^(?:fulah)$/],
  ['gd', /^(?:gaelic)$/],
  ['ga', /^(?:irish)$/],
  ['gl', /^(?:galician)$/],
  ['gn', /^(?:guarani)$/],
  ['gu', /^(?:guj|gujarati)$/],
  ['ht', /^(?:haitian)$/],
  ['ha', /^(?:hausa)$/],
  ['sh', /^(?:serbocroatian)$/],
  ['hr', /^(?:croatian|hrv)$/],
  ['hy', /^(?:armenian)$/],
  ['ig', /^(?:igbo)$/],
  ['iu', /^(?:inuktitut)$/],
  ['ie', /^(?:interlingue)$/],
  ['ia', /^(?:interlingua)$/],
  ['id', /^(?:indonesian)$/],
  ['ik', /^(?:inupiaq)$/],
  ['is', /^(?:icelandic)$/],
  ['jv', /^(?:javanese)$/],
  ['kl', /^(?:kalaallisut)$/],
  ['kn', /^(?:kan|kannada)$/],
  ['ks', /^(?:kashmiri)$/],
  ['ka', /^(?:georgian)$/],
  ['kr', /^(?:kanuri)$/],
  ['kk', /^(?:kazakh)$/],
  ['km', /^(?:khmer)$/],
  ['ki', /^(?:kikuyu)$/],
  ['rw', /^(?:kinyarwanda)$/],
  ['ky', /^(?:kirghiz|kyrgyz)$/],
  ['kj', /^(?:kuanyama)$/],
  ['ku', /^(?:kurdish)$/],
  ['lo', /^(?:lao)$/],
  ['lv', /^(?:latvian)$/],
  ['li', /^(?:limburgan)$/],
  ['ln', /^(?:lingala)$/],
  ['lt', /^(?:lithuanian)$/],
  ['lb', /^(?:luxembourgish)$/],
  ['mh', /^(?:marshallese)$/],
  ['ml', /^(?:mal|malayalam)$/],
  ['mr', /^(?:marathi)$/],
  ['mk', /^(?:macedonian)$/],
  ['mg', /^(?:malagasy)$/],
  ['mt', /^(?:maltese)$/],
  ['mn', /^(?:mongolian)$/],
  ['mi', /^(?:maori)$/],
  ['ms', /^(?:bahasa|malay)$/],
  ['my', /^(?:burmese)$/],
  ['nv', /^(?:navajo)$/],
  ['ng', /^(?:ndonga)$/],
  ['ne', /^(?:nepali)$/],
  ['nn', /^(?:nynorsk)$/],
  ['nb', /^(?:bokmal)$/],
  ['ny', /^(?:chichewa)$/],
  ['oc', /^(?:occitan)$/],
  ['oj', /^(?:ojibwa)$/],
  ['or', /^(?:oriya)$/],
  ['om', /^(?:oromo)$/],
  ['os', /^(?:ossetian)$/],
  ['pa', /^(?:panjabi|punjabi)$/],
  ['ps', /^(?:pashto|pushto)$/],
  ['qu', /^(?:quechua)$/],
  ['rm', /^(?:romansh)$/],
  ['ro', /^(?:romanian)$/],
  ['rn', /^(?:rundi)$/],
  ['sa', /^(?:sanskrit)$/],
  ['si', /^(?:sinhala)$/],
  ['sk', /^(?:slovak)$/],
  ['sl', /^(?:slovene|slovenian)$/],
  ['sm', /^(?:samoan)$/],
  ['sn', /^(?:shona)$/],
  ['sd', /^(?:sindhi)$/],
  ['so', /^(?:somali)$/],
  ['sq', /^(?:albanian)$/],
  ['sc', /^(?:sardinian)$/],
  ['sr', /^(?:serbian|srp)$/],
  ['ss', /^(?:swati)$/],
  ['su', /^(?:sundanese)$/],
  ['sw', /^(?:swahili)$/],
  ['ty', /^(?:tahitian)$/],
  ['ta', /^(?:tam|tamil)$/],
  ['tt', /^(?:tatar)$/],
  ['te', /^(?:tel|telugu)$/],
  ['tg', /^(?:tajik)$/],
  ['tl', /^(?:filipino|tagalog|tgl)$/],
  ['ti', /^(?:tigrinya)$/],
  ['tn', /^(?:tswana)$/],
  ['ts', /^(?:tsonga)$/],
  ['tk', /^(?:turkmen)$/],
  ['ug', /^(?:uighur|uyghur)$/],
  ['ur', /^(?:urd|urdu)$/],
  ['uz', /^(?:uzbek)$/],
  ['vo', /^(?:volapuk)$/],
  ['wa', /^(?:walloon)$/],
  ['wo', /^(?:wolof)$/],
  ['xh', /^(?:xhosa)$/],
  ['yi', /^(?:yiddish)$/],
  ['yo', /^(?:yoruba)$/],
  ['za', /^(?:zhuang)$/],
  ['zu', /^(?:zulu)$/],
];
const MARKER = /(?:^|[ ._\-[(])(?:(?:19|20)\d{2}|s\d{1,2}e\d{1,4}|s\d{1,2}|\d{1,2}x\d{2,3})(?=$|[ ._\-\])])/i;
const MULTI = /(?<![a-z0-9])(?:multi(?![ ._-]?subs?(?![a-z]))|multi[ ._-]?(?:audio|lang(?:uage)?s?))(?![a-z0-9])/i;
const DUAL = /(?<![a-z0-9])dual(?:[ ._-]?audio)?(?![a-z0-9])|(?<![a-z0-9])(?:german|ger)[ ._-]dl(?![a-z0-9])/i;

/** a language as an ISO 639-1 code: "es", "spa", "Spanish", "Castellano" -> "es"; unknown -> undefined (pure) */
export function langCode(x: string | null | undefined): string | undefined {
  const w0 = (x ?? '').trim().toLowerCase();
  if (!w0) return undefined;
  // a dialect / variant wish ('es-419', 'zh-yue') carries its language; releaseVariant tells the variants apart
  const w = VARIANTS[w0] ? VARIANTS[w0]!.base : w0 === 'cn' || w0 === 'yue' || w0 === 'cmn' ? 'zh' : w0;
  for (const [code, rx] of LANGS) if (w === code || rx.test(w)) return code;
  return /^[a-z]{2}$/.test(w) ? w : undefined;
}

/** the audio languages a release name says it carries (after the year / SxxEyy marker; subtitles are not audio) (pure) */
export function audioLanguages(title: string | null | undefined): { named: Set<string>; multi: boolean; dual: boolean } {
  const t = (title ?? '').replace(/\.(?:mkv|mp4|nzb)$/i, '');
  const m = MARKER.exec(t);
  const tail = m ? t.slice(m.index + m[0].length) : t;
  const words = tail.toLowerCase().replace(/[-_ .](?:subs?|subbed|subtitles?)(?![a-z])/g, ' sub').split(/[^a-z0-9]+/);
  const named = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w || words[i + 1] === 'sub') continue;
    for (const [code, rx] of LANGS) if (rx.test(w)) named.add(code);
  }
  return { named, multi: MULTI.test(tail), dual: DUAL.test(tail) };
}

/** release-name words that name an audio variant (after the year / SxxEyy marker): LATINO / CASTELLANO, VFQ / VFF, PT-BR, CANTONESE (pure) */
const RELEASE_VARIANTS: [string, RegExp][] = [
  ['es-419', /(?<![a-z0-9])(?:latino|latam|lat|spanish[ ._-]?latin(?:o|[ ._-]?american?)?)(?![a-z0-9])/i],
  ['es-es', /(?<![a-z0-9])(?:castellano|castilian|cast|spain)(?![a-z0-9])/i],
  ['fr-ca', /(?<![a-z0-9])(?:vfq|quebec(?:ois)?|french[ ._-]?canadian)(?![a-z0-9])/i],
  ['fr-fr', /(?<![a-z0-9])(?:vff|truefrench)(?![a-z0-9])/i],
  ['pt-br', /(?<![a-z0-9])(?:pt[ ._-]?br|ptbr|dublado|nacional|brazilian)(?![a-z0-9])/i],
  ['pt-pt', /(?<![a-z0-9])(?:pt[ ._-]?pt|european[ ._-]?portuguese)(?![a-z0-9])/i],
  ['zh-yue', /(?<![a-z0-9])(?:cantonese|yue)(?![a-z0-9])/i],
  ['zh-cmn', /(?<![a-z0-9])(?:mandarin|cmn)(?![a-z0-9])/i],
];
/** the audio variants a release name names ('es-419' for LATINO) (pure) */
export function releaseVariants(title: string | null | undefined): Set<string> {
  const t = (title ?? '').replace(/\.(?:mkv|mp4|nzb)$/i, '');
  const m = MARKER.exec(t);
  const tail = m ? t.slice(m.index + m[0].length) : t;
  return new Set(RELEASE_VARIANTS.filter(([, rx]) => rx.test(tail)).map(([v]) => v));
}

/**
 * Subtitles burned into the picture (Edison, 9 Dec: never). Radarr's own rule, after the year / SxxEyy marker: "HC", "SUBBED",
 * "HARDSUB(S)", "HARDCODED", and any "<word>SUB(S)" such as KORSUB, HCSUBS, except soft ones (SOFTSUBS, MULTISUBS, ESUBS) (pure).
 */
export function hardcodedSubs(title: string | null | undefined): boolean {
  const t = (title ?? '').replace(/\.(?:mkv|mp4|nzb)$/i, '');
  const m = MARKER.exec(t);
  const tail = m ? t.slice(m.index + m[0].length) : t;
  return /(?<![a-z0-9])(?:hc|subbed|hard[ ._-]?subs?|hardcoded(?:[ ._-]?subs?)?)(?![a-z0-9])/i.test(tail)
    || /(?<![a-z0-9])(?!(?:soft|multi|e|no)subs?(?![a-z0-9]))[a-z]+subs?(?![a-z0-9])/i.test(tail);
}

/**
 * Does this release carry audio in `want`? true / false, or undefined when it can't be told. A name with no language in it is the original
 * language. "Dual audio" is original + English (anime, German.DL: German + original); "MULTi" is original + French (the scene's use) (pure).
 */
export function carriesLanguage(title: string | null | undefined, parsed: string[], want: string, original?: string): boolean | undefined {
  const a = audioLanguages(title);
  for (const n of parsed) { const c = langCode(n); if (c) a.named.add(c); }
  if (a.named.has(want)) return true;
  if (a.dual && (want === 'en' || want === original || (want === 'de' && /german|ger/i.test(title ?? '')))) return true;
  if (a.multi && (want === original || want === 'fr')) return true;
  if (!a.named.size && !a.multi && !a.dual) return original ? want === original : undefined;
  if (want === original && (a.multi || a.dual)) return true;
  return a.named.size ? false : undefined;
}

// ---------------------------------------------------------------- the profile

interface FormatInfo {
  score: number;
  name: string;
  /** depends on the item (language) or the size: left out of a parse-based score */
  itemDependent: boolean;
}

export interface RankProfile {
  id: number;
  name: string;
  /** quality id -> position in the profile (higher = better); qualities not allowed are absent */
  order: Map<number, number>;
  formats: Map<number, FormatInfo>;
  minFormatScore: number;
}

interface ProfileItem {
  quality?: { id: number; name?: string };
  name?: string;
  allowed?: boolean;
  items?: ProfileItem[];
}
interface ArrProfile { id: number; name?: string; items?: ProfileItem[]; formatItems?: { format: number; name?: string; score: number }[]; minFormatScore?: number }
interface ArrFormat { id: number; name?: string; specifications?: { implementation?: string }[] }

/** a quality profile + the arr's custom formats as a RankProfile (pure) */
export function toRankProfile(p: ArrProfile, formats: ArrFormat[]): RankProfile {
  const order = new Map<number, number>();
  // the API lists items worst first; a group shares one position
  (p.items ?? []).forEach((it, i) => {
    if (!it.allowed) return;
    if (it.quality) order.set(it.quality.id, i);
    for (const sub of it.items ?? []) if (sub.quality) order.set(sub.quality.id, i);
  });
  const byId = new Map(formats.map((f) => [f.id, f]));
  const out = new Map<number, FormatInfo>();
  for (const fi of p.formatItems ?? []) {
    const f = byId.get(fi.format);
    const impl = (f?.specifications ?? []).map((s) => s.implementation ?? '');
    out.set(fi.format, { score: fi.score, name: f?.name ?? fi.name ?? String(fi.format), itemDependent: impl.some((x) => /Language|Size/i.test(x)) });
  }
  return { id: p.id, name: p.name ?? String(p.id), order, formats: out, minFormatScore: p.minFormatScore ?? 0 };
}

// ---------------------------------------------------------------- one release, as the ranker sees it

export interface RankRow<T> {
  item: T;
  idx: number;
  /** undefined: not parsed (kept after the parsed ones, in their old order) */
  qualityId?: number;
  qualityName?: string;
  formatIds: number[];
  size?: number;
  /** audio languages the arr's parser found in the name */
  langNames?: string[];
}

const TIERISH = /\btier\b|\bscene\b/i;

/** quality position, whole score, picture+sound score, any negative format (pure) */
export function rowFacts(row: Pick<RankRow<unknown>, 'qualityId' | 'formatIds'>, p: RankProfile, o: { skipItemDependent?: boolean } = {}): { q: number; score: number; core: number; negative: boolean } {
  let score = 0;
  let core = 0;
  let negative = false;
  for (const id of row.formatIds) {
    const f = p.formats.get(id);
    if (!f || (o.skipItemDependent && f.itemDependent)) continue;
    score += f.score;
    if (f.score < 0) negative = true;
    if (f.score >= 250 && !TIERISH.test(f.name)) core += f.score;
  }
  return { q: row.qualityId === undefined ? -2 : p.order.get(row.qualityId) ?? -1, score, core, negative };
}

/**
 * The arr's order: allowed quality, quality position, score; unparsed rows last; ties keep the old order. A copy the profile refuses for its
 * score goes behind every copy it takes, whatever its quality: Prisoners' 2160p AI upscale led the real 2160p and 1080p copies on 26 Dec 2026 (pure).
 */
export function arrOrder<T>(rows: RankRow<T>[], p: RankProfile): RankRow<T>[] {
  const f = new Map(rows.map((r) => [r, rowFacts(r, p, { skipItemDependent: true })]));
  return [...rows].sort((a, b) => {
    const fa = f.get(a)!;
    const fb = f.get(b)!;
    const taken = (x: typeof fa): number => (x.q >= 0 && !(x.negative && x.score < p.minFormatScore) ? 1 : 0);
    return taken(fb) - taken(fa) || fb.q - fa.q || fb.score - fa.score || a.idx - b.idx;
  });
}

/** what the viewer wants to hear: ISO 639-1 codes (langCode) */
export interface LangWish {
  want?: string;
  original?: string;
}

/**
 * The viewer's language first when it is not the original (header, 2). Stable: inside each group the arr's order stands. Returns the rows
 * and the release that now leads when it changed (pure).
 */
export function preferLanguage<T extends { title?: string | null }>(rows: RankRow<T>[], wish: LangWish | undefined): { rows: RankRow<T>[]; promoted?: RankRow<T> } {
  const want = langCode(wish?.want);
  const original = langCode(wish?.original);
  // the original must be known: otherwise an English viewer of an English film would see every "ENG"-tagged name jump ahead
  if (!want || !original || !rows.length || want === original) return { rows };
  // a variant wish (LATINO for 'es-419'): a release naming that variant first, then one that doesn't say; never Mandarin for Cantonese
  const wantV = VARIANTS[(wish?.want ?? '').toLowerCase()] ? wish!.want!.toLowerCase() : undefined;
  const origV = VARIANTS[langVariantCode(wish?.original) ?? ''] ? langVariantCode(wish?.original) : undefined;
  const fit = (r: RankRow<T>): number => {
    if (carriesLanguage(r.item.title, r.langNames ?? [], want, original) !== true) return 0;
    if (!wantV) return 2;
    const named = [...releaseVariants(r.item.title)].filter((v) => VARIANTS[v]!.base === want);
    // an untagged name carries the original language, in the original's own variant
    const vs = named.length ? named : want === original && origV ? [origV] : [];
    if (!vs.length) return 1;
    return Math.max(...vs.map((v) => variantFit(wantV, v)));
  };
  const score = rows.map(fit);
  const top = Math.max(0, ...score);
  if (top === 0 || score[0] === top) return { rows };
  const out = [2, 1, 0].flatMap((k) => rows.filter((_, i) => score[i] === k));
  return { rows: out, promoted: out[0] };
}

// ---------------------------------------------------------------- anime: Japanese + English audio at equal quality

/**
 * Japanese anime, by what the arr or Seerr says of the title: Japanese original language (Sonarr's "anime" type or TVDB's Anime genre is
 * enough when no language is given) and animation. An American or Chinese show filed under anime is not (pure).
 */
export function isJapaneseAnime(t: { seriesType?: string; genres?: unknown; originalLanguage?: unknown }): boolean {
  const genres = (Array.isArray(t.genres) ? t.genres : []).map((g) => String((g as { name?: string } | null)?.name ?? g).toLowerCase());
  const lang = langCode(typeof t.originalLanguage === 'string' ? t.originalLanguage : (t.originalLanguage as { name?: string } | null | undefined)?.name);
  const anime = t.seriesType === 'anime' || genres.includes('anime');
  return lang ? lang === 'ja' && (anime || genres.includes('animation')) : anime;
}

const JA_EN = /(?<![a-z0-9])(?:(?:ja|jpn?)[ ._]?[+&][ ._]?(?:en|eng)|(?:en|eng)[ ._]?[+&][ ._]?(?:ja|jpn?))(?![a-z0-9])/i;

/**
 * Does this anime release say it has Japanese AND English audio? "Dual" with another language named (DUAL PT-BR) or a bare MULTi (often
 * French + Japanese) is no. Only the name counts: the arr's parser also lists subtitle languages ("Eng-Ch-Jap.subtitles") (pure).
 */
export function hasBothAudio(title: string | null | undefined): boolean {
  const a = audioLanguages(title);
  if (JA_EN.test(title ?? '') || (a.named.has('ja') && a.named.has('en'))) return true;
  if (!a.dual || releaseVariants(title).size) return false;
  return [...a.named].every((c) => c === 'ja' || c === 'en');
}

/** a dub without the Japanese track: "DUBBED", "English Dub", "-GRP.DUB", or only other languages named (pure) */
export function dubOnly(title: string | null | undefined): boolean {
  const a = audioLanguages(title);
  if (hasBothAudio(title) || a.dual || a.multi || a.named.has('ja')) return false;
  const t = title ?? '';
  const m = MARKER.exec(t);
  const tail = m ? t.slice(m.index + m[0].length) : t;
  return a.named.size > 0 || /(?<![a-z0-9])dub(?:bed)?(?![a-z0-9])/i.test(tail);
}

/** picture source, best first: disc remux, disc encode, untouched web, re-encoded web, the rest (pure) */
function sourceRank(name: string): number {
  if (/remux/i.test(name)) return 4;
  if (/blu-?ray|\bbd(?:rip)?\b/i.test(name)) return 3;
  if (/web-?rip/i.test(name)) return 1;
  return /web/i.test(name) ? 2 : 0;
}

interface Judged { res: number; source: number; q: number; score: number; size?: number; known: boolean }
function judge(r: RankRow<{ title?: string | null }>, p: RankProfile): Judged {
  const f = rowFacts(r, p, { skipItemDependent: true });
  const name = r.qualityName ?? '';
  return {
    res: releaseRes({ title: r.item.title, quality: { quality: { name } } }),
    source: sourceRank(name || (r.item.title ?? '')),
    q: f.q,
    score: f.score,
    size: r.size,
    known: f.q > -2,
  };
}

/** a second audio track only adds to a file, so a copy with both that is clearly smaller has a more compressed picture */
const MIN_SIZE_SHARE = 0.9;

/**
 * Score gaps below the profile's smallest real step (250: one sound format to the next; HDR is 500) are labels, not quality: the streaming
 * service (75), a repack (5-7), one release-group tier to the next (50-100). Live lists of 22 Dec 2026: Jujutsu Kaisen's DSNP copy leads an
 * equal CR one by 150 for its service alone.
 */
const SAME_SCORE = 249;

/**
 * Is `a` as good as `b`: the same resolution (a "2160p" anime episode is mostly an upscale of the 1080p one; a real 4K copy leads by its own
 * score), source, the profile's position and score, and not a smaller file (pure).
 */
export function asGoodAs(a: Judged, b: Judged): boolean {
  return a.known && b.known && a.res === b.res && a.source >= b.source && a.q >= b.q && a.score >= b.score - SAME_SCORE && !(a.size && b.size && a.size < b.size * MIN_SIZE_SHARE);
}

/**
 * Walks the list from the best copy down: whenever a later copy with both languages is as good as the one whose turn it is, it goes first.
 * Copies with only a dub go last (English alone is never "the best Japanese copy"). `group` keeps moves inside a group (the picked language). The rest keeps its order, so a taken-down copy is followed by the next best (pure).
 */
export function preferBothAudio<T extends { title?: string | null }>(rows: RankRow<T>[], p: RankProfile, group: (r: RankRow<T>) => number = () => 0, keepDub: (r: RankRow<T>) => boolean = () => false): { rows: RankRow<T>[]; promoted?: RankRow<T> } {
  const both = new Set(rows.filter((r) => hasBothAudio(r.item.title)));
  const dub = new Set(rows.filter((r) => dubOnly(r.item.title) && !keepDub(r)));
  if (!both.size && !dub.size) return { rows };
  const j = new Map(rows.map((r) => [r, judge(r, p)]));
  const left = [...rows.filter((r) => !dub.has(r)), ...rows.filter((r) => dub.has(r))];
  const out: RankRow<T>[] = [];
  while (left.length) {
    const head = left[0]!;
    const at = both.has(head) ? 0 : left.findIndex((r) => both.has(r) && group(r) === group(head) && asGoodAs(j.get(r)!, j.get(head)!));
    out.push(...left.splice(Math.max(0, at), 1));
  }
  return { rows: out, ...(out[0] !== rows[0] ? { promoted: out[0] } : {}) };
}

/** a named version of a film other than the theatrical one (shared/cuts.ts) */
const otherCut = (title: string | null | undefined): boolean => { const c = cutOfRelease(title); return !!c && c !== THEATRICAL; };

/**
 * Edison, 26 Dec 2026: Play starts the theatrical version unless another one is clearly the better copy. Walks the list like preferBothAudio: a copy named
 * as another version gives its turn to the first theatrical (or unnamed) copy that is as good (pure).
 */
export function preferTheatrical<T extends { title?: string | null }>(rows: RankRow<T>[], p: RankProfile): RankRow<T>[] {
  const other = new Set(rows.filter((r) => otherCut(r.item.title)));
  if (!other.size || other.size === rows.length) return rows;
  const j = new Map(rows.map((r) => [r, judge(r, p)]));
  const left = [...rows];
  const out: RankRow<T>[] = [];
  while (left.length) {
    const head = left[0]!;
    const at = other.has(head) ? left.findIndex((r) => !other.has(r) && asGoodAs(j.get(r)!, j.get(head)!)) : 0;
    out.push(...left.splice(Math.max(0, at), 1));
  }
  return out;
}

// ---------------------------------------------------------------- the ranker

type Kind = 'radarr' | 'sonarr';
interface Parsed { qualityId?: number; qualityName?: string; formatIds: number[]; langs: string[]; formatNames?: string[] }

/** the fields of an arr release resource this reads (GET /api/v3/release) */
export interface ArrRankable {
  title?: string | null;
  size?: number;
  quality?: { quality?: { id?: number; name?: string } };
  customFormats?: { id: number; name?: string }[] | null;
  languages?: { id?: number; name?: string }[] | null;
}

export class ReleaseRanker {
  private profiles = new Map<string, { at: number; p: Promise<RankProfile | undefined> }>();
  private parsed = new Map<string, Parsed | null>();
  readonly counters = { ranked: 0, reordered: 0, parsed: 0, parseErrors: 0, promoted: 0, bothFirst: 0, failOpen: 0 };
  private now: () => number;

  constructor(readonly cfg: RankConfig, private d: { fetchImpl?: typeof fetch; arrs: () => { radarr?: ArrEndpoint; sonarr?: ArrEndpoint }; now?: () => number; log?: (msg: string, detail?: Record<string, unknown>) => void }) {
    this.now = d.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.cfg.mode === 'on';
  }

  private get f(): typeof fetch {
    return this.d.fetchImpl ?? fetch;
  }

  /** the profile new requests get (Seerr's default, the same one episodeget picks): "Best available (4K first)", anime: "(anime)" */
  profile(kind: Kind, anime = false): Promise<RankProfile | undefined> {
    const key = `${kind}:${anime ? 'anime' : 'std'}`;
    const have = this.profiles.get(key);
    if (have && this.now() - have.at < this.cfg.profileTtlMs) return have.p;
    const e = this.d.arrs()[kind];
    if (!e) return Promise.resolve(undefined);
    const p = (async () => {
      const [profiles, formats] = await Promise.all([arrCall<ArrProfile[]>(this.f, e, 'GET', '/api/v3/qualityprofile', {}, undefined, 8_000), arrCall<ArrFormat[]>(this.f, e, 'GET', '/api/v3/customformat', {}, undefined, 8_000)]);
      const chosen = pickQualityProfile(Array.isArray(profiles) ? profiles : [], anime);
      return chosen ? toRankProfile(chosen, Array.isArray(formats) ? formats : []) : undefined;
    })().catch((err) => {
      this.d.log?.('release-rank: profile unavailable', { kind, err: String(err).slice(0, 120) });
      this.profiles.delete(key);
      return undefined;
    });
    this.profiles.set(key, { at: this.now(), p });
    return p;
  }

  private async parse(e: ArrEndpoint, kind: Kind, title: string): Promise<Parsed | null> {
    const key = `${kind}|${title}`;
    if (this.parsed.has(key)) return this.parsed.get(key)!;
    let out: Parsed | null = null;
    try {
      const r = await arrCall<{ parsedMovieInfo?: { quality?: { quality?: { id?: number; name?: string } }; languages?: { name?: string }[] }; parsedEpisodeInfo?: { quality?: { quality?: { id?: number; name?: string } }; languages?: { name?: string }[] }; customFormats?: { id: number; name?: string }[]; languages?: { name?: string }[] }>(this.f, e, 'GET', '/api/v3/parse', { title }, undefined, 5_000);
      const info = r?.parsedMovieInfo ?? r?.parsedEpisodeInfo;
      const q = info?.quality?.quality;
      out = { qualityId: q?.id, qualityName: q?.name, formatIds: (r?.customFormats ?? []).map((c) => c.id), formatNames: (r?.customFormats ?? []).map((c) => c.name ?? '').filter(Boolean), langs: (r?.languages ?? info?.languages ?? []).map((l) => l.name ?? '').filter((n) => n && !/^(?:unknown|original|any)$/i.test(n)) };
      this.counters.parsed++;
    } catch {
      this.counters.parseErrors++;
      return null; // not cached: the arr may be back next time
    }
    this.parsed.set(key, out);
    if (this.parsed.size > 4000) this.parsed.delete(this.parsed.keys().next().value as string);
    return out;
  }

  /**
   * Is this release from a group on the arr's low-quality list (TRaSH "LQ" custom formats)? Those are never fetched (Edison, 12 Dec 2026).
   * undefined when the arr can't be asked (unknown, not "good").
   */
  async lowQuality(kind: Kind, title: string): Promise<boolean | undefined> {
    const e = this.d.arrs()[kind];
    if (!e || !title.trim()) return undefined;
    const p = await this.parse(e, kind, title.trim());
    return p ? (p.formatNames ?? []).some((n) => /^\s*LQ\b/i.test(n)) : undefined;
  }

  /**
   * Prowlarr hits in the arr's order (quality, score), then the viewer's language first when it is not the original. Fails open: no arr,
   * no profile, a slow parse = the old order for whatever was not parsed in time.
   */
  async rank<T extends { title?: string | null; size?: number }>(kind: Kind, items: T[], o: { anime?: boolean; lang?: LangWish } = {}): Promise<{ list: T[]; reordered: boolean; promoted?: string }> {
    if (!this.enabled || items.length < 2) return { list: items, reordered: false };
    const read = await this.parseRows(kind, items, o.anime);
    if (!read) { this.counters.failOpen++; return { list: items, reordered: false }; }
    this.counters.ranked++;
    let sorted = arrOrder(read.rows, read.p);
    const pref = preferLanguage(sorted, o.lang);
    sorted = pref.rows;
    if (pref.promoted) this.counters.promoted++;
    const reordered = sorted.some((r, i) => r.idx !== i);
    if (reordered) this.counters.reordered++;
    return { list: sorted.map((r) => r.item), reordered, ...(pref.promoted ? { promoted: String(pref.promoted.item.title ?? '').slice(0, 140) } : {}) };
  }

  /** the profile + what the arr's parser says of each title, within deadlineMs; undefined without an arr or a profile */
  private async parseRows<T extends { title?: string | null; size?: number }>(kind: Kind, items: T[], anime?: boolean): Promise<{ rows: RankRow<T>[]; p: RankProfile } | undefined> {
    const e = this.d.arrs()[kind];
    const t0 = this.now();
    const p = e ? await Promise.race([this.profile(kind, anime), new Promise<undefined>((r) => { const t = setTimeout(() => r(undefined), this.cfg.deadlineMs); t.unref?.(); })]) : undefined;
    if (!e || !p) return undefined;
    const rows: RankRow<T>[] = items.map((item, idx) => ({ item, idx, formatIds: [], size: item.size }));
    const todo = rows.slice(0, this.cfg.maxParse);
    let next = 0;
    const deadline = t0 + this.cfg.deadlineMs;
    const worker = async () => {
      while (next < todo.length && this.now() < deadline) {
        const r = todo[next++]!;
        const title = (r.item.title ?? '').trim();
        if (!title) continue;
        const left = deadline - this.now();
        const got = await Promise.race([this.parse(e, kind, title), new Promise<null>((res) => { const t = setTimeout(() => res(null), Math.max(1, left)); t.unref?.(); })]);
        if (!got) continue;
        r.qualityId = got.qualityId;
        r.qualityName = got.qualityName;
        r.formatIds = got.formatIds;
        r.langNames = got.langs;
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.cfg.concurrency, todo.length) }, worker));
    return { rows, p };
  }

  /**
   * Anime (header, 3): an already ordered list with the Japanese + English copies moved ahead of the copies they equal. The order given
   * stands for everything else. Only the titles are read (parses are cached from rank()); no arr, no profile or no such copy = no change.
   */
  async preferBoth<T extends { title?: string | null; size?: number }>(kind: Kind, items: T[], o: { lang?: LangWish } = {}): Promise<{ list: T[]; promoted?: string }> {
    if (!this.enabled || !this.cfg.bothAudio || items.length < 2 || !items.some((x) => hasBothAudio(x.title) || dubOnly(x.title))) return { list: items };
    const read = await this.parseRows(kind, items, true);
    if (!read) return { list: items };
    const want = langCode(o.lang?.want);
    const original = langCode(o.lang?.original) ?? 'ja';
    // a picked language keeps its lead; a pack never overtakes single episodes
    const picked = (r: RankRow<T>): boolean => !!want && want !== original && carriesLanguage(r.item.title, r.langNames ?? [], want, original) === true;
    const group = (r: RankRow<T>): number => (picked(r) ? 2 : 0) + (kind === 'sonarr' && looksLikePack(r.item.title ?? '') ? 1 : 0);
    const out = preferBothAudio(read.rows, read.p, group, picked);
    const list = out.rows.map((r) => r.item);
    if (out.promoted) this.counters.bothFirst++;
    return { list, ...(out.promoted ? { promoted: String(out.promoted.item.title ?? '').slice(0, 140) } : {}) };
  }

  /** a film's ordered list with the theatrical copies ahead of the other versions they equal */
  async theatricalFirst<T extends { title?: string | null; size?: number }>(items: T[]): Promise<T[]> {
    if (!this.enabled || items.length < 2 || !items.some((x) => otherCut(x.title))) return items;
    const read = await this.parseRows('radarr', items, false);
    return read ? preferTheatrical(read.rows, read.p).map((r) => r.item) : items;
  }

  /**
   * The arr's own ranked list (interactive search): its order stands, except that releases in the viewer's language go first when that is not
   * the original. No parse needed: the arr's answer carries its languages.
   */
  async preferLanguages<T extends ArrRankable>(_kind: Kind, items: T[], o: { anime?: boolean; lang?: LangWish } = {}): Promise<{ list: T[]; promoted?: string }> {
    if (!this.enabled || items.length < 2) return { list: items };
    const rows: RankRow<T>[] = items.map((item, idx) => ({
      item,
      idx,
      formatIds: [],
      size: item.size,
      langNames: (item.languages ?? []).map((l) => l.name ?? '').filter((n) => n && !/^(?:unknown|original|any)$/i.test(n)),
    }));
    const pref = preferLanguage(rows, o.lang);
    if (!pref.promoted) return { list: items };
    this.counters.promoted++;
    return { list: pref.rows.map((r) => r.item), promoted: String(pref.promoted.item.title ?? '').slice(0, 140) };
  }

}

/** anime candidates with the Japanese + English copies ahead of those they equal, ranks renumbered to the new order (a deep scan picks by rank) */
export async function bothAudioFirst(ranker: Partial<Pick<ReleaseRanker, 'preferBoth'>> | undefined, kind: 'sonarr' | 'radarr', cands: TriageCandidate[], lang?: { want?: string; original?: string }): Promise<TriageCandidate[]> {
  const r = await ranker?.preferBoth?.(kind, cands, { lang }).catch(() => undefined);
  if (!r) return cands;
  const moved = r.list.some((c, i) => c !== cands[i]);
  return r.list.map((c, i) => ({ ...c, ...(moved ? { rank: i } : {}), ...(hasBothAudio(c.title) ? { bothAudio: true } : {}) }));
}

/** a film's candidates, theatrical first at equal quality, ranks renumbered to the new order */
export async function theatricalFirst(ranker: Partial<Pick<ReleaseRanker, 'theatricalFirst'>> | undefined, cands: TriageCandidate[]): Promise<TriageCandidate[]> {
  const list = await ranker?.theatricalFirst?.(cands).catch(() => undefined);
  if (!list || list.every((c, i) => c === cands[i])) return cands;
  return list.map((c, i) => ({ ...c, rank: i, ...(otherCut(c.title) ? {} : { theatrical: true }) }));
}

// ---------------------------------------------------------------- takedown fallback: Dolby Vision without HDR fallback

/** the TRaSH format "DV (w/o HDR fallback)" and look-alikes: Dolby Vision profile 5 style copies with no HDR10 base layer */
const DV_NO_FALLBACK = /\bDV\b.*(w\/o|without|no)\s*HDR|\bDoVi\b.*only/i;
/** formats that are a real quality problem: a release carrying one is never rescued */
const BAD_FORMAT = /\bLQ\b|BR-?DISK|\b3D\b|upscal|hardcoded|\bbad\b|retag|obfuscat|extras|sing-?along|language|x265 \(HD\)|no-?rlsgroup/i;
const X265_HD = /x265 \(HD\)/i;
const CF_REJECT = /custom format.*(score|below)|score.*below.*minimum/i;
/** a picture blown up by software: its "2160p" is not one (pure) */
export const isUpscale = (title: string | null | undefined): boolean => /upscal|\bAI[ .-]?enhanced/i.test(title ?? '');
/** a release's vertical resolution (2160, 1080 …) from the arr's parse, else its title; 0 when unknown */
export const releaseRes = (r: Pick<ArrRelease, 'quality' | 'title'>): number => {
  const m = /(\d{3,4})p/i.exec(r.quality?.quality?.name ?? '') ?? /\b(2160|1080|720|576|480)p\b/i.exec(r.title ?? '');
  return m ? Number(m[1]) : 0;
};

/**
 * May this rejected release be grabbed as the takedown fallback? Only when the arr turned it down for its custom-format score alone, the one
 * thing pulling it down is the "DV without HDR fallback" format, and its resolution is at least the best one any copy in the list has.
 */
/**
 * A copy the profile refuses because its release group is on the LQ (known low-quality groups) list. Such copies are never fetched
 * (Edison, 12 Dec 2026: "if it's a known bad release group we shouldn't trust it"); the not-found answer only says they were skipped.
 */
/** filmed in a cinema, or a leaked pre-release screener: Radarr's own source names, and the tags such copies carry */
const THEATRE_QUALITY = /^(CAM|TELESYNC|TELECINE|WORKPRINT|DVDSCR|REGIONAL)$/i;
const THEATRE_TAG = /\b(HD|HQ)?CAM(RIP)?\b|\b(HD)?TS(RIP)?\b|TELESYNC|\b(HD)?TC\b|TELECINE|\b(DVD|BD|WEB)?SCR(EENER)?\b|\bPDVD\b|\bPREDVD(RIP)?\b|\bWORKPRINT\b/i;
/** tags no film is called, so they count anywhere in a name */
const THEATRE_SURE = /\b(HD|HQ)CAM(RIP)?\b|\bCAMRIP\b|\bHDTS\b|TELESYNC|TELECINE|\bDVDSCR\b/i;

/**
 * A copy of a film recorded in a cinema (or a screener): never fetched, not even as the last resort. The short tags (CAM, TS, TC, SCR) only
 * count after the year, because films are called that too ("Cam", 2018).
 */
export function theatreCopy(r: Pick<ArrRelease, 'title' | 'quality'>): boolean {
  if (THEATRE_QUALITY.test(r.quality?.quality?.name ?? '')) return true;
  const t = (r.title ?? '').replace(/[._()[\]-]/g, ' ');
  if (THEATRE_SURE.test(t)) return true;
  const year = [...t.matchAll(/\b(?:19|20)\d\d\b/g)].pop();
  return !!year && THEATRE_TAG.test(t.slice(year.index + 4));
}

/**
 * Best available (12 Dec 2026, Edison: "what if a really old movie only has bad quality available?"): the profile allows 1080p / 2160p only,
 * so a film or show that exists only as DVD / 720p / an un-allowed 1080p source had every copy refused and the person was told "not found"
 * (or "taken down" once the few allowed copies were gone). A copy refused for its quality alone may be taken, but only as the ladder's last
 * rung (nothing allowed is alive) and never a disc image, an upscale or a known low-quality group. Highest resolution first.
 * `x265`: a 1080p x265 copy counts too (readableX265 below).
 */
export function bestAvailable(r: ArrRelease, x265 = false): boolean {
  if (r.rejected !== true || r.downloadAllowed === false) return false;
  if (String(r.protocol ?? 'usenet').toLowerCase() !== 'usenet') return false;
  const rej = r.rejections ?? [];
  if (!rej.length || !rej.some((x) => /not wanted in profile/i.test(x))) return false;
  if (!rej.every((x) => /not wanted in profile/i.test(x) || CF_REJECT.test(x))) return false;
  if ((r.customFormats ?? []).some((f) => BAD_FORMAT.test(f.name ?? '') && !(x265 && X265_HD.test(f.name ?? '')))) return false;
  const q = r.quality?.quality?.name ?? '';
  const t = r.title ?? '';
  if (/BR-?DISK|DVD-?R\b|Raw-HD|Unknown/i.test(q) || /\b(DVD[59]|ISO|VIDEO_TS|BDMV|COMPLETE[ .]BLU-?RAY|DVDR)\b/i.test(t)) return false;
  if (theatreCopy(r)) return false;
  if (isUpscale(t) || /\b(HC|HARDSUB)\b/i.test(t)) return false;
  return true;
}

/**
 * The 1080p x265 copies worth taking instead of one made for another country's viewers (Naruto Shippuden S01E01, 26 Dec 2026: every x264
 * copy at 1080p was French). Largest first; one less than half the size of the largest is a tiny re-encode and stays out.
 */
export function readableX265(list: ArrRelease[]): ArrRelease[] {
  const x = list.filter((r) => bestAvailable(r, true) && !bestAvailable(r)).sort((a, b) => releaseRes(b) - releaseRes(a) || (b.size ?? 0) - (a.size ?? 0));
  const top = (r: ArrRelease): number => Math.max(...x.filter((o) => releaseRes(o) === releaseRes(r)).map((o) => o.size ?? 0));
  return x.filter((r) => (r.size ?? 0) * 2 >= top(r));
}

export function lqSkipped(r: ArrRelease): boolean {
  return r.rejected === true && (r.customFormats ?? []).some((f) => /^\s*LQ\b/i.test(f.name ?? ''));
}

export function dvOnlyRescue(r: ArrRelease, list: ArrRelease[]): boolean {
  if (r.rejected !== true || r.downloadAllowed === false) return false;
  if (String(r.protocol ?? 'usenet').toLowerCase() !== 'usenet' || r.fullSeason) return false;
  const rej = r.rejections ?? [];
  if (!rej.length || !rej.every((x) => CF_REJECT.test(x))) return false;
  const names = (r.customFormats ?? []).map((f) => f.name ?? '');
  if (!names.some((n) => DV_NO_FALLBACK.test(n))) return false;
  if (names.some((n) => !DV_NO_FALLBACK.test(n) && BAD_FORMAT.test(n))) return false;
  const best = Math.max(0, ...list.map(releaseRes));
  return releaseRes(r) > 0 && releaseRes(r) >= best;
}

/** a wish / original as a variant code when it names one ('cn' is TMDB's Cantonese) */
function langVariantCode(x: string | null | undefined): string | undefined {
  const w = (x ?? '').trim().toLowerCase();
  return VARIANTS[w] ? w : w === 'cn' || w === 'yue' ? 'zh-yue' : w === 'cmn' ? 'zh-cmn' : undefined;
}
