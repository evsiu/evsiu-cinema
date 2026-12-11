// Typo-tolerant string matching. Pure, no deps.

// letters with no accent to strip that people type as plain Latin ("Søren" = "soren", "Straße" = "strasse")
const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const LATIN = 'ø o æ ae œ oe ß ss ł l đ d ð d þ th ı i'.split(' ');
/**
 * Lower case, accents off, punctuation to spaces. Letters of every script stay (기생충, 千と千尋の神隠し, Бригада): a title typed in its own
 * script must match its original title. Composed again after the accents come off, so Hangul and kana keep their usual form.
 */
export function normalize(s: string): string {
  return s
    // a superscript number is the sequel number ("Alien³" is "alien 3")
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => ` ${[...m].map((c) => SUPER.indexOf(c)).join('')}`)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[øæœßłđðþı]/g, (c) => LATIN[LATIN.indexOf(c) + 1])
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}'’\- ]+/gu, ' ')
    .replace(/['’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokens(s: string): string[] {
  return normalize(s).split(/[\s-]+/).filter(Boolean);
}

/** Optimal string alignment (Damerau-Levenshtein with adjacent transpositions). */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > max) return max + 1;
  if (!la) return lb;
  if (!lb) return la;
  let prev2: number[] = new Array(lb + 1).fill(0);
  let prev: number[] = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

/** How many typos we forgive for a token of this length. */
export function allowedTypos(len: number): number {
  if (len <= 3) return 0;
  if (len <= 6) return 1;
  return 2;
}

function tokenMatches(q: string, t: string): number {
  if (q === t) return 1;
  if (t.startsWith(q) && q.length >= 2) return 0.9 - Math.min(0.3, (t.length - q.length) * 0.02);
  const d = editDistance(q, t, Math.max(1, allowedTypos(Math.max(q.length, 1))));
  if (d <= allowedTypos(q.length)) return 0.8 - d * 0.1;
  // short words: forgive a single adjacent swap ("lwo" → "low") but nothing else
  if (q.length === 3 && t.length === 3 && d === 1 && [...q].sort().join('') === [...t].sort().join('')) return 0.66;
  // prefix with typo: "meridain" vs "meridian"
  if (q.length >= 4 && t.length > q.length) {
    const dp = editDistance(q, t.slice(0, q.length), 1);
    if (dp <= 1) return 0.62;
  }
  return 0;
}

/**
 * Score how well `query` matches `target` (0..1). Every query token must match some target token
 * (in any order); exact phrase and prefix matches score highest.
 */
export function fuzzyScore(query: string, target: string): number {
  const nq = normalize(query);
  const nt = normalize(target);
  if (!nq || !nt) return 0;
  if (nq === nt) return 1;
  const ntNoArticle = nt.replace(/^(the|a|an) /, '');
  if (nq === ntNoArticle) return 0.98;
  if (nt.startsWith(nq) || ntNoArticle.startsWith(nq)) return 0.92;
  const qt = tokens(query).filter((t) => !STOP.has(t) || tokens(query).length === 1);
  const tt = tokens(target);
  if (!qt.length) return 0;
  let sum = 0;
  for (const q of qt) {
    let best = 0;
    for (const t of tt) best = Math.max(best, tokenMatches(q, t));
    if (best === 0) return 0;
    sum += best;
  }
  const coverage = Math.min(1, qt.length / tt.length);
  const base = sum / qt.length;
  const contiguous = nt.includes(nq) ? 0.06 : 0;
  return Math.min(0.97, base * (0.9 + 0.1 * coverage) + contiguous);
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on']);

/** Correct each word of `q` to the closest vocabulary word when it isn't already a word. */
export function correctQuery(q: string, vocab: Iterable<string>): { text: string; changed: boolean } {
  const words = new Set<string>();
  for (const v of vocab) for (const t of tokens(v)) words.add(t);
  let changed = false;
  const out = tokens(q).map((w) => {
    if (words.has(w) || w.length <= 3 || /^\d/.test(w)) return w;
    let best = w;
    let bestD = allowedTypos(w.length) + 1;
    for (const cand of words) {
      if (Math.abs(cand.length - w.length) > 2) continue;
      const d = editDistance(w, cand, bestD);
      if (d < bestD) {
        bestD = d;
        best = cand;
      }
    }
    if (best !== w) changed = true;
    return best;
  });
  return { text: out.join(' '), changed };
}
