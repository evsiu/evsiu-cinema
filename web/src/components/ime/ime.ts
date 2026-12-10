// Input methods for the TV search keyboard (the 6 x 6 grid). Phones and desktops use their own system keyboards.
//   en   letters and digits as typed
//   zh   pinyin typed on the same letters, Chinese characters / words picked from a candidate row (Simplified or Traditional);
//        the dictionary (pinyin-dict.json, built by scripts/build-pinyin-dict.mjs) loads only when Chinese is first chosen
//   ja   romaji typed on the same letters, shown as kana; pick hiragana or katakana
//   ko   Hangul jamo keys; syllables build as you type (ㅎ ㅏ ㄴ → 한)

export type ImeMode = 'en' | 'zhs' | 'zht' | 'ja' | 'ko';
export const IME_ORDER: ImeMode[] = ['en', 'zhs', 'zht', 'ja', 'ko'];
/** what the language key shows for each mode */
export const IME_LABEL: Record<ImeMode, string> = { en: 'EN', zhs: '简', zht: '繁', ja: 'あ', ko: '한' };
export const IME_NAME: Record<ImeMode, string> = { en: 'English', zhs: 'Chinese, Simplified (pinyin)', zht: 'Chinese, Traditional (pinyin)', ja: 'Japanese (kana)', ko: 'Korean' };

export const ABC_ROWS = ['abcdef', 'ghijkl', 'mnopqr', 'stuvwx', 'yz1234', '567890'];
// 19 consonants then 21 vowels, the order a Korean keyboard teaches them
export const KO_ROWS = ['ㄱㄴㄷㄹㅁㅂ', 'ㅅㅇㅈㅊㅋㅌ', 'ㅍㅎㄲㄸㅃㅆ', 'ㅉㅏㅑㅓㅕㅗ', 'ㅛㅜㅠㅡㅣㅐ', 'ㅒㅔㅖㅘㅙㅚ', 'ㅝㅞㅟㅢ'];

export interface Candidate {
  text: string;
  /** how many characters of the composition it uses up */
  used: number;
}

// ---------------------------------------------------------------- Chinese (pinyin)
interface PinyinDict { c: Record<string, string>; w: Record<string, string[]>; t: string }
let dict: PinyinDict | null = null;
let tradMap: Map<string, string> | null = null;
let loading: Promise<PinyinDict> | null = null;
export const loadPinyin = (): Promise<PinyinDict> =>
  (loading ??= import('./pinyin-dict.json').then((m) => {
    dict = (m as unknown as { default: PinyinDict }).default ?? (m as unknown as PinyinDict);
    tradMap = new Map();
    const t = [...dict.t];
    for (let i = 0; i + 1 < t.length; i += 2) tradMap.set(t[i]!, t[i + 1]!);
    return dict;
  }));
export const pinyinReady = (): boolean => !!dict;

const toTrad = (s: string): string => [...s].map((ch) => tradMap?.get(ch) ?? ch).join('');

/** candidates for a pinyin composition: whole words first (exact, then longer words it starts), then characters of its first syllable */
export function pinyinCandidates(comp: string, trad: boolean, max = 60): Candidate[] {
  if (!dict || !comp) return [];
  const out: Candidate[] = [];
  const seen = new Set<string>();
  const add = (text: string, used: number) => {
    if (!seen.has(text) && out.length < max) (seen.add(text), out.push({ text, used }));
  };
  const word = (v: string) => (trad ? v.split('|')[1] ?? toTrad(v) : v.split('|')[0]!);
  for (const v of dict.w[comp] ?? []) add(word(v), comp.length);
  // the longest syllable at the front ("hongloumeng" -> "hong"); a partial one ("zh") offers every syllable it starts
  let syl = '';
  for (let n = Math.min(6, comp.length); n > 0; n--) if (dict.c[comp.slice(0, n)]) { syl = comp.slice(0, n); break; }
  if (comp.length >= 3 && out.length < 6) {
    let k = 0;
    for (const key in dict.w) {
      if (key.length > comp.length && key.startsWith(comp)) for (const v of dict.w[key]!) add(word(v), comp.length);
      if (++k > 20000 || out.length >= 6) break;
    }
  }
  if (syl) for (const ch of dict.c[syl]!) add(trad ? toTrad(ch) : ch, syl.length);
  else {
    const syls = Object.keys(dict.c).filter((s) => s.startsWith(comp));
    for (let i = 0; i < 12; i++) for (const s of syls) { const ch = dict.c[s]![i]; if (ch) add(trad ? toTrad(ch) : ch, comp.length); }
  }
  return out;
}

// ---------------------------------------------------------------- Japanese (romaji -> kana)
const KANA: Record<string, string> = {};
(() => {
  const base: [string, string][] = [];
  const rows: [string, string][] = [
    ['', 'あいうえお'], ['k', 'かきくけこ'], ['s', 'さしすせそ'], ['t', 'たちつてと'], ['n', 'なにぬねの'], ['h', 'はひふへほ'], ['m', 'まみむめも'],
    ['r', 'らりるれろ'], ['g', 'がぎぐげご'], ['z', 'ざじずぜぞ'], ['d', 'だぢづでど'], ['b', 'ばびぶべぼ'], ['p', 'ぱぴぷぺぽ'],
  ];
  for (const [c, ks] of rows) 'aiueo'.split('').forEach((v, i) => base.push([c + v, ks[i]!]));
  base.push(['ya', 'や'], ['yu', 'ゆ'], ['yo', 'よ'], ['wa', 'わ'], ['wo', 'を'], ['nn', 'ん'], ["n'", 'ん'], ['shi', 'し'], ['chi', 'ち'], ['tsu', 'つ'], ['fu', 'ふ'], ['ji', 'じ'],
    ['xa', 'ぁ'], ['xi', 'ぃ'], ['xu', 'ぅ'], ['xe', 'ぇ'], ['xo', 'ぉ'], ['xtsu', 'っ'], ['xya', 'ゃ'], ['xyu', 'ゅ'], ['xyo', 'ょ'], ['-', 'ー'], ['ye', 'いぇ'], ['wi', 'うぃ'], ['we', 'うぇ'],
    ['fa', 'ふぁ'], ['fi', 'ふぃ'], ['fe', 'ふぇ'], ['fo', 'ふぉ'], ['ti', 'てぃ'], ['di', 'でぃ'], ['va', 'ゔぁ'], ['vi', 'ゔぃ'], ['vu', 'ゔ'], ['ve', 'ゔぇ'], ['vo', 'ゔぉ'], ['she', 'しぇ'], ['che', 'ちぇ'], ['je', 'じぇ']);
  for (const [r, k] of base) KANA[r] = k;
  // yoon: kya, sha, cha, ja, nya ...
  const y: [string, string][] = [['ky', 'き'], ['gy', 'ぎ'], ['sh', 'し'], ['sy', 'し'], ['j', 'じ'], ['jy', 'じ'], ['zy', 'じ'], ['ch', 'ち'], ['ty', 'ち'], ['cy', 'ち'], ['dy', 'ぢ'], ['ny', 'に'], ['hy', 'ひ'], ['by', 'び'], ['py', 'ぴ'], ['my', 'み'], ['ry', 'り']];
  for (const [c, k] of y) { KANA[c + 'a'] = k + 'ゃ'; KANA[c + 'u'] = k + 'ゅ'; KANA[c + 'o'] = k + 'ょ'; }
})();

/** romaji to hiragana; a trailing part that is not a syllable yet stays as letters */
export function romajiToKana(s: string): string {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    const nx = s[i + 1];
    // doubled consonant: small tsu (kk, tt, ss ...)
    if (nx === c && /[bcdfghjkmpqrstvwxyz]/.test(c)) { out += 'っ'; i++; continue; }
    // n before a consonant (not y): ん
    if (c === 'n' && nx && !/[aiueoy']/.test(nx) && nx !== 'n') { out += 'ん'; i++; continue; }
    let hit = '';
    for (let n = 4; n > 0; n--) if (KANA[s.slice(i, i + n)]) { hit = s.slice(i, i + n); break; }
    if (hit) { out += KANA[hit]; i += hit.length; continue; }
    if (/[aiueo]/.test(c) || !/[a-z]/.test(c)) { out += c; i++; continue; }
    // the start of a syllable still being typed
    out += s.slice(i);
    break;
  }
  return out;
}
export const toKatakana = (s: string): string => s.replace(/[ぁ-ゖ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
export const kanaDone = (s: string): boolean => !/[a-z]/.test(romajiToKana(s));

export function kanaCandidates(comp: string): Candidate[] {
  if (!comp) return [];
  // a final lone "n" is ん once the word is picked
  const k = romajiToKana(comp.endsWith('n') && !comp.endsWith('nn') ? comp + "'" : comp);
  if (/[a-z]/.test(k)) return [];
  return [{ text: k, used: comp.length }, { text: toKatakana(k), used: comp.length }];
}

// ---------------------------------------------------------------- Korean (Hangul jamo -> syllables)
const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const JONG = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
const V2: Record<string, string> = { 'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ' };
const F2: Record<string, string> = { 'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ', 'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ' };
const isV = (j: string) => JUNG.includes(j);
const syl = (c: string, v: string, f = '') => String.fromCharCode(0xac00 + (CHO.indexOf(c) * 21 + JUNG.indexOf(v)) * 28 + Math.max(0, JONG.indexOf(f || ' ')));

/** a run of jamo as written Hangul: ㅎㅏㄴㄱㅜㄱ -> 한국 */
export function composeHangul(jamo: string): string {
  const js = [...jamo];
  let out = '';
  let c = '', v = '', f = '';
  const flush = () => {
    if (c && v) out += syl(c, v, f);
    else out += c + v + f;
    c = v = f = '';
  };
  for (let i = 0; i < js.length; i++) {
    const j = js[i]!;
    if (isV(j)) {
      if (c && v && !f && V2[v + j]) { v = V2[v + j]!; continue; }
      if (f) {
        // the final moves to the next syllable: 한 + ㅏ -> 하나; a double final splits (닭 + ㅏ -> 달가)
        const pair = Object.entries(F2).find(([, x]) => x === f)?.[0];
        const moved = pair ? pair[1]! : f;
        f = pair ? pair[0]! : '';
        flush();
        c = moved;
        v = j;
        continue;
      }
      if (c && !v) { v = j; continue; }
      flush();
      v = j; // a vowel on its own
      continue;
    }
    // a consonant
    if (c && v && !f && JONG.includes(j) && j !== ' ') { f = j; continue; }
    if (c && v && f && F2[f + j]) { f = F2[f + j]!; continue; }
    flush();
    c = j;
  }
  flush();
  return out;
}
