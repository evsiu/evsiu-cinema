// "Did you mean": spelling correction for search, weighted by how popular the titles carrying each word are.
// Pure and deterministic (the server fills it from TMDB's daily title lists plus every title it sees; the tests fill it by hand).
//
// A word is corrected when it is not a word of any known title ("hary" -> "harry", "fronzen" -> "frozen"), or when it only names
// obscure titles while a word one typo away (or the same letters split in two: "spiderman" -> "spider man") names far more popular
// ones ("interstelar" -> "interstellar": TMDB holds a junk title spelt that way). The caller decides whether the corrected words
// actually find better titles than the typed ones before showing them (search-service.ts), so a correction is a proposal, never a guess.
import { allowedTypos, editDistance, normalize } from './fuzzy';

/** a known word must be this many times less popular than its near twin before the twin is proposed instead */
export const RARE_RATIO = 20;
/** a word carried by titles this popular in total is a real word, never "corrected" (junk uploads sit near 0.5) */
export const REAL_WORD = 3;
/** a real word gives way only to a twin one letter longer or shorter (or two letters swapped) this many times more popular ("avtar", "poter") */
export const KNOWN_RATIO = 50;

/** `a`'s letters appear in `b` in order ("titanc" in "titanic", not in "titans"): a dropped letter is likelier than a wrong one */
const within = (a: string, b: string): boolean => {
  let i = 0;
  for (const c of b) if (c === a[i]) i++;
  return i === a.length;
};
/** one letter added or dropped, or two neighbours swapped: the typos a real word suffers ("poter" for "potter"), never a different word */
const slip = (a: string, b: string): boolean => {
  if (Math.abs(a.length - b.length) === 1) return within(a, b) || within(b, a);
  if (a.length !== b.length) return false;
  const diff = [...a].map((c, i) => (c !== b[i] ? i : -1)).filter((i) => i >= 0);
  return diff.length === 2 && diff[1] === diff[0]! + 1 && a[diff[0]!] === b[diff[1]!] && a[diff[1]!] === b[diff[0]!];
};
/** spellings that sound alike: a word typed by ear ("incepshun" = inception, "fone" = phone) */
const SOUNDS: [string, string][] = [
  ['shun', 'tion'], ['shon', 'tion'], ['tion', 'sion'], ['sion', 'tion'], ['f', 'ph'], ['ph', 'f'], ['k', 'c'], ['c', 'k'], ['k', 'ck'], ['ck', 'k'],
  ['kw', 'qu'], ['ks', 'x'], ['x', 'ks'], ['z', 's'], ['s', 'z'], ['ee', 'ea'], ['ea', 'ee'], ['oo', 'ou'], ['er', 'or'], ['or', 'er'], ['ar', 'er'],
  ['i', 'y'], ['y', 'i'], ['j', 'g'], ['g', 'j'], ['ai', 'ay'], ['ay', 'ai'], ['u', 'oo'], ['nite', 'night'], ['lite', 'light'], ['thru', 'through'],
];
/** words a last word of one or two letters is far more often than the start of a longer one */
const SHORT_WORDS = new Set(['a', 'i', 'of', 'to', 'in', 'on', 'at', 'an', 'me', 'my', 'up', 'it', 'us', 'be', 'do', 'go', 'no', 'so', 'or', 'by', 'we', 'he', 'is', 'as', 'ii', 'iv', 'vs']);
/** the words of a title with a leading article off, joined: the key a whole query is compared to ("the dark night" -> "darknight") */
const phraseKey = (ws: string[]): string => (ws.length > 1 && ['the', 'a', 'an'].includes(ws[0]!) ? ws.slice(1) : ws).join('');

export interface SpellResult {
  /** the corrected query (normalized: lower case, no punctuation) */
  text: string;
  /** every changed word was unknown (no title carries it): safe to search the correction straight away */
  sure: boolean;
}

const words = (s: string): string[] => normalize(s).split(/[\s-]+/).filter(Boolean);
/** a title with its spaces and punctuation gone: "WALL·E", "Wall-E" and "walle" are one key, so are "La La Land" and "lalaland" */
export const squash = (s: string): string => normalize(s).replace(/[\s'-]+/g, '');

export class SpellDict {
  private w = new Map<string, number>();
  private byLen: Map<string, string[]> | null = null;
  private sorted: string[] | null = null;
  private memo = new Map<string, SpellResult | null>();
  /** squashed short title -> [the title as written, popularity]: only titles whose words are split by a space or a mark ("x men", "wall e") */
  private ph = new Map<string, [string, number]>();
  /** the same titles keyed without a leading article, by first letter and length (near misses) and sorted (titles being typed) */
  private phBy: Map<string, [string, string, number][]> | null = null;
  private phSorted: [string, string, number][] | null = null;

  get size(): number {
    return this.w.size;
  }

  /** every word of a title, weighted by the title's popularity (a word's weight is the sum over the titles that carry it) */
  add(title: string, popularity = 1): void {
    const p = Math.max(0.01, Number.isFinite(popularity) ? popularity : 1);
    const seen = new Set<string>();
    for (const t of words(title)) {
      if (t.length < 2 || /^\d+$/.test(t) || seen.has(t)) continue;
      seen.add(t);
      const had = this.w.get(t);
      this.w.set(t, (had ?? 0) + p);
      if (had === undefined) this.index(t);
    }
    const n = words(title).join(' ');
    const k = n.replace(/ /g, '');
    if (k.length >= 4 && k !== n && n.split(' ').length <= 4 && !/[^a-z0-9 ]/.test(n)) {
      // kept as written: TMDB finds "WALL·E" by its own spelling, not by "wall e"
      const had = this.ph.get(k);
      if (!had || had[1] < p) {
        this.ph.set(k, [title.trim().slice(0, 80), p]);
        // the built lookups take the title in place (rebuilding the initials from ~100k short titles cost 0.2-0.4 s of a search's own time)
        if (this.ini) this.iniAdd(title.trim().slice(0, 80), p);
        if (this.phBy) this.phIndex([phraseKey(n.split(' ')), title.trim().slice(0, 80), p]);
      }
    }
    // a title spelt with a digit for a letter ("Se7en", "M3GAN"): typed as the word it reads ("seven", "megan")
    const one = words(title);
    if (one.length === 1 && /[a-z]\d[a-z]/.test(one[0]!)) {
      for (const d of leetReadings(one[0]!)) {
        const had = this.ph.get(d);
        if (d !== one[0] && (!had || had[1] < p)) {
          // one word: never initials; the near-miss lookups take it in place
          this.ph.set(d, [title.trim().slice(0, 80), p]);
          if (this.phBy) this.phIndex([phraseKey(words(title)), title.trim().slice(0, 80), p]);
        }
      }
    }
    if (this.memo.size) this.memo.clear();
  }

  private phIndex(e: [string, string, number]): void {
    const b = `${e[0][0]}${e[0].length}`;
    const l = this.phBy!.get(b);
    if (l) l.push(e);
    else this.phBy!.set(b, [e]);
    if (this.phSorted) {
      let lo = 0;
      let hi = this.phSorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.phSorted[mid]![0] < e[0]) lo = mid + 1;
        else hi = mid;
      }
      this.phSorted.splice(lo, 0, e);
    }
  }

  private phBuild(): void {
    if (this.phBy) return;
    this.phBy = new Map();
    for (const [, [t, p]] of this.ph) this.phIndex([phraseKey(words(t)), t, p]);
    this.phSorted = [...this.phBy.values()].flat().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  }

  /**
   * A whole query a letter or two away from a well-known title or name ("breakin bad", "the dark night", "forest gump", "jurassic prk",
   * "margot robie"), or the start of one while the last word is still being typed ("stranger thi", "game of thr"): that title as written.
   * The typed words' own title must be far less known for a near miss to win ("dark night" the obscure film vs The Dark Knight).
   */
  private phraseNear(ws: string[], typing: boolean): string | null {
    if (ws.length < 2 || !this.ph.size) return null;
    this.phBuild();
    const q = phraseKey(ws);
    // four letters after an article are a title too ("the boyz" is a slip of The Boys)
    const article = ws.length > 1 && ['the', 'a', 'an'].includes(ws[0]!);
    if (q.length < (article ? 4 : 5) || !/^[a-z0-9]+$/.test(q)) return null;
    const self = (this.phBy!.get(`${q[0]}${q.length}`) ?? []).filter((e) => e[0] === q).reduce((m, e) => Math.max(m, e[2]), 0);
    const need = Math.max(REAL_WORD, self * RARE_RATIO);
    const k = q.length <= 7 ? 1 : 2;
    // a number typed is a sequel or a year, never a slip: "rocky 4" is not Rocky V, "godfather 2" is not The Godfather
    const digits = q.replace(/\D/g, '');
    let best: [string, string, number] | null = null;
    let bestD = k + 1;
    const firsts = q[1] === q[0] ? [q[0]] : [q[0]!, q[1]!];
    for (let l = q.length - k; l <= q.length + k; l++) for (const f of firsts) {
      for (const e of this.phBy!.get(`${f}${l}`) ?? []) {
        if (e[0] === q || e[2] < need || (digits && e[0].replace(/\D/g, '') !== digits)) continue;
        const d = editDistance(q, e[0], bestD);
        if (d > k) continue;
        if (d < bestD || (d === bestD && e[2] > best![2])) (best = e, bestD = d);
      }
    }
    if (best) return best[1];
    // the last word not finished yet ("thi", "thr"): the best-known title starting with what is typed
    if (!typing || self) return null;
    const a = this.phSorted!;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid]![0] < q) lo = mid + 1;
      else hi = mid;
    }
    let top: [string, string, number] | null = null;
    for (let i = lo; i < a.length && i < lo + 3000 && a[i]![0].startsWith(q); i++) if (a[i]![2] >= need && (!top || a[i]![2] > top[2])) top = a[i]!;
    return top ? top[1] : null;
  }

  /** initials of the well-known three- and four-word titles ("got" Game of Thrones, "twd" The Walking Dead), built from the same titles */
  private ini: Map<string, [string, number]> | null = null;

  /** the best-known title whose words start with these letters, in order ("got" -> Game of Thrones); null below `min` popularity */
  acronym(q: string, min = 20): string | null {
    if (!/^[a-z]{3,5}$/.test(q)) return null;
    if (!this.ini) {
      this.ini = new Map();
      for (const [t, p] of this.ph.values()) this.iniAdd(t, p);
    }
    const e = this.ini!.get(q);
    return e && e[1] >= min ? e[0] : null;
  }

  private iniAdd(t: string, p: number): void {
    const ws = words(t);
    if (ws.length < 3 || ws.length > 4 || ws.some((w) => !/^[a-z]/.test(w))) return;
    const k = ws.map((w) => w[0]).join('');
    const had = this.ini!.get(k);
    if (!had || had[1] < p) this.ini!.set(k, [t, p]);
  }

  /** short titles by squashed key, for saving */
  phrases(): [string, string, number][] {
    return [...this.ph].map(([k, [n, p]]) => [k, n, p]);
  }

  loadPhrases(entries: Iterable<[string, string, number]>): void {
    for (const e of entries) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || typeof e[1] !== 'string' || !Number.isFinite(e[2])) continue;
      const had = this.ph.get(e[0]);
      if (!had || had[1] < e[2]) this.ph.set(e[0], [e[1], e[2]]);
    }
    this.phBy = this.phSorted = null;
    this.ini = null;
    this.memo.clear();
  }

  /** a new word joins the built lookups in place (rebuilding them costs ~100 ms; a title learned mid-search must not) */
  private index(t: string): void {
    if (this.byLen) {
      const b = `${t[0]}${t.length}`;
      const l = this.byLen.get(b);
      if (l) l.push(t);
      else this.byLen.set(b, [t]);
    }
    if (this.sorted) {
      let lo = 0;
      let hi = this.sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.sorted[mid]! < t) lo = mid + 1;
        else hi = mid;
      }
      this.sorted.splice(lo, 0, t);
    }
  }

  /** build the lookups now (after loading a dictionary) rather than on the first search */
  warm(): void {
    this.lens();
    this.sorted ??= [...this.w.keys()].sort();
    this.phBuild();
    this.acronym('aaa');
  }

  /** words and weights, for saving */
  entries(): [string, number][] {
    return [...this.w];
  }

  load(entries: Iterable<[string, number]>): void {
    for (const [k, v] of entries) {
      if (typeof k !== 'string' || !Number.isFinite(v)) continue;
      this.w.set(k, Math.max(this.w.get(k) ?? 0, v));
      // a saved word spelt with a digit ("se7en"): its reading too, so "seven" proposes it before the daily refresh relearns the title
      if (v >= REAL_WORD && /[a-z]\d[a-z]/.test(k)) for (const d of leetReadings(k)) if (d !== k && !this.ph.has(d)) (this.ph.set(d, [k, v]), (this.ini = null));
    }
    this.byLen = this.sorted = null;
    this.memo.clear();
  }

  weight(word: string): number {
    return this.w.get(word) ?? 0;
  }

  /** words by first letter and length: a typo rarely touches the first letter, so a lookup scans a sliver of the dictionary */
  private lens(): Map<string, string[]> {
    if (this.byLen) return this.byLen;
    const m = new Map<string, string[]>();
    for (const k of this.w.keys()) {
      const b = `${k[0]}${k.length}`;
      const l = m.get(b);
      if (l) l.push(k);
      else m.set(b, [k]);
    }
    this.byLen = m;
    return m;
  }

  /** the most popular word that starts with `p` (the word still being typed), looking at a bounded number of them */
  private prefixBest(p: string): [string, number] {
    const a = (this.sorted ??= [...this.w.keys()].sort());
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid]! < p) lo = mid + 1;
      else hi = mid;
    }
    let best: [string, number] = ['', 0];
    for (let i = lo; i < a.length && i < lo + 3000 && a[i]!.startsWith(p); i++) if (a[i] !== p && this.w.get(a[i]!)! > best[1]) best = [a[i]!, this.w.get(a[i]!)!];
    return best;
  }

  /** the best replacement for one word, or null to keep it; `typing`: the last word, maybe not finished ("interst") */
  word(wd: string, typing = false): { to: string; known: boolean } | null {
    // only Latin letters are spelt wrong the way this fixes (a word in another script is matched as typed)
    if (/^\d/.test(wd) || wd.length < 3 || !/^[a-z0-9'-]+$/.test(wd)) return null;
    const have = this.weight(wd);
    if (have >= REAL_WORD) {
      // a real word one slip away from a far better-known one ("avtar", "poter", "scarlet", "wilis"): proposed, never sure
      if (wd.length < 5) return null;
      const r = this.best(wd, have, KNOWN_RATIO);
      return r && !r.to.includes(' ') && slip(wd, r.to) ? r : null;
    }
    const r = this.best(wd, have) ?? this.sounds(wd);
    // a word still being typed ("interste", "oppenh"): the best-known word it begins, when that beats the typo fix (a fix two letters
    // away is a weaker guess than a word that starts with every letter typed: "interste" is "interstellar", not "interest")
    if (typing && wd.length >= 4) {
      const [pw, pn] = this.prefixBest(wd);
      if (pn >= REAL_WORD && (!r || pn >= this.weight(r.to.split(' ')[0]!) || (wd.length >= 6 && editDistance(wd, r.to, 2) >= 2))) return { to: pw, known: true };
    }
    return r;
  }

  /** a word spelt the way it sounds ("incepshun", "fotograf", "kwest"): the real word one sound-alike spelling away */
  private sounds(wd: string): { to: string; known: boolean } | null {
    if (wd.length < 5) return null;
    let best: [string, number] | null = null;
    for (const [a, b] of SOUNDS) {
      for (let i = wd.indexOf(a); i >= 0; i = wd.indexOf(a, i + 1)) {
        const c = wd.slice(0, i) + b + wd.slice(i + a.length);
        const w = this.weight(c);
        if (w >= REAL_WORD && (!best || w > best[1])) best = [c, w];
      }
    }
    return best ? { to: best[0], known: false } : null;
  }

  private best(wd: string, have: number, ratio = RARE_RATIO): { to: string; known: boolean } | null {
    // a three-letter word: only a swapped pair ("teh" -> "the"), and only when the typed one is no word at all or a far rarer one
    // (the daily title list carries a "Teh" or two, weight 0.9 on 13 Dec, and "teh office" then found nothing)
    if (wd.length === 3) {
      const need = have ? have * KNOWN_RATIO : 0;
      let best: string | null = null;
      for (const c of [wd[1] + wd[0] + wd[2], wd[0] + wd[2] + wd[1]]) if (c !== wd && this.weight(c) > need && this.weight(c) > (best ? this.weight(best) : 0)) best = c;
      return best ? { to: best, known: false } : null;
    }
    const k = have ? 1 : allowedTypos(wd.length);
    const need = have ? have * ratio : 0;
    let best: string | null = null;
    let bestD = k + 1;
    let bestW = 0;
    const lens = this.lens();
    // first letter as typed, or the second one (the first two swapped, or a stray first letter)
    const firsts = wd[1] === wd[0] ? [wd[0]] : [wd[0], wd[1]];
    for (let l = wd.length - k; l <= wd.length + k; l++) for (const f of firsts) {
      for (const c of lens.get(`${f}${l}`) ?? []) {
        if (c === wd) continue;
        const cw = this.w.get(c)!;
        if (cw <= need) continue;
        const d = editDistance(wd, c, bestD);
        if (d > k) continue;
        // equally close: the one that keeps every typed letter first ("titanc" is Titanic, not Titans), then the better known
        const kc = within(wd, c) || slip(wd, c);
        const kb = !!best && (within(wd, best) || slip(wd, best));
        // (unless the other is ten times better known: "batmen" is Batman, not the junk "Batmens")
        const better = kc === kb ? cw > bestW : kc ? cw * 10 >= bestW : cw > bestW * 10;
        if (d < bestD || (d === bestD && better)) {
          best = c;
          bestD = d;
          bestW = cw;
        }
      }
    }
    // the same letters as two words ("spiderman", "toystory"): both halves must be words, and together outweigh a typo fix
    let split: string | null = null;
    let splitW = 0;
    for (let i = 2; i <= wd.length - 2; i++) {
      const a = wd.slice(0, i);
      const b = wd.slice(i);
      const sw = Math.min(this.weight(a), this.weight(b));
      if (sw > splitW && sw > need) {
        split = `${a} ${b}`;
        splitW = sw;
      }
    }
    if (split && (!best || bestD > 1 || splitW >= bestW)) return { to: split, known: !!have };
    return best ? { to: best, known: !!have } : null;
  }

  /** the query with each misspelt word replaced, or null when nothing changes */
  correct(q: string): SpellResult | null {
    const key = normalize(q);
    if (this.memo.has(key)) return this.memo.get(key)!;
    let changed = false;
    let sure = true;
    const ws = words(q);
    // the whole query is a known short title typed without its spaces or marks ("walle", "xmen", "lalaland", "toystory"): that title's words
    const ph = this.ph.get(ws.join(''));
    if (ph && words(ph[0]).join(' ') !== ws.join(' ') && ph[1] >= REAL_WORD) {
      const r = { text: ph[0], sure: false };
      this.memo.set(key, r);
      return r;
    }
    // the whole query a letter or two off a well-known title or name, or the start of one
    const last = ws[ws.length - 1] ?? '';
    const unfinished = this.weight(last) < REAL_WORD || (last.length <= 2 && !SHORT_WORDS.has(last));
    const near = this.phraseNear(ws, unfinished);
    if (near && words(near).join(' ') !== ws.join(' ')) {
      const r = { text: near, sure: false };
      this.memo.set(key, r);
      return r;
    }
    const out = ws.map((wd, i) => {
      const r = this.w.size ? this.word(wd, i === ws.length - 1) : null;
      if (!r) return wd;
      changed = true;
      if (r.known) sure = false;
      return r.to;
    });
    // the same letters typed as two words ("casa blanca" -> "casablanca", "bat man" -> "batman"): proposed when the joined word is a real
    // title word at least as common as the rarer half; the caller keeps it only if it finds clearly better titles
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i]!;
      const b = out[i + 1]!;
      if (a !== ws[i] || b !== ws[i + 1] || /\d/.test(a + b) || a.length < 2 || b.length < 2) continue;
      const j = a + b;
      const jw = this.weight(j);
      if (j.length < 5 || jw < REAL_WORD || jw * RARE_RATIO < Math.min(this.weight(a), this.weight(b))) continue;
      out.splice(i, 2, j);
      ws.splice(i, 2, j);
      changed = true;
      sure = false;
    }
    const res = changed ? { text: out.join(' '), sure } : null;
    if (this.memo.size > 2000) this.memo.clear();
    this.memo.set(key, res);
    return res;
  }
}

const LEET: Record<string, string[]> = { '0': ['o'], '1': ['i', 'l'], '3': ['e'], '4': ['a'], '5': ['s'], '7': ['v', 't'], '8': ['b'], '9': ['g'] };
/** the words a digit-for-letter spelling reads as ("se7en": seven, seten), four at most */
export function leetReadings(w: string): string[] {
  let out = [''];
  for (const c of w) {
    const opts = /\d/.test(c) ? LEET[c] ?? [c] : [c];
    out = out.flatMap((o) => opts.map((x) => o + x)).slice(0, 4);
  }
  return out.filter((x) => /^[a-z]+$/.test(x));
}
