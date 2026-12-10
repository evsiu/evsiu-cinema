// Text folding for search: case / accent / punctuation insensitive, plural + -ing/-ed stemming, a few synonyms.
// Pure and deterministic: the server index, the demo (MockSource) and the tests all use these same functions.
import { normalize } from './fuzzy';

/** Words that carry no meaning in a title query ("the", "movies" ...): dropped only when something else is left. */
export const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for', 'with', 'at', 'by', 'from', 'movie', 'movies', 'film', 'films', 'show', 'shows', 'tv', 'series', 'good', 'best', 'some', 'my', 'me', 'i', 'want', 'to', 'watch', 'something', 'about', 'new']);

/**
 * Light suffix stemmer (not linguistically complete: the same function is applied to the query and to every indexed word, so
 * "zombies" = "zombie" and "heists" = "heist", "christmases" = "christmas").
 */
export function stem(w: string): string {
  if (w.length <= 3 || /^\d+$/.test(w)) return w;
  let s = w;
  if (s.endsWith('ies') && s.length > 4) s = s.slice(0, -3);
  else if (/(sses|xes|zes|ches|shes)$/.test(s)) s = s.slice(0, -2);
  else if (s.endsWith('ses') && s.length > 5) s = s.slice(0, -2);
  else if (s.endsWith('s') && !/(ss|us|is|as)$/.test(s)) s = s.slice(0, -1);
  if (s.length > 5 && s.endsWith('ing')) {
    s = s.slice(0, -3);
    if (/([^aeiou])\1$/.test(s)) s = s.slice(0, -1);
  } else if (s.length > 4 && s.endsWith('ed') && !s.endsWith('eed')) {
    s = s.slice(0, -2);
    if (/([^aeiou])\1$/.test(s)) s = s.slice(0, -1);
  }
  // final vowels fold together: zombie / zombies, movie / movies, bakery / bakeries, love / loved
  if (s.length > 4 && s.endsWith('ie')) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith('y') && !/[aeiou]y$/.test(s)) s = s.slice(0, -1);
  else if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
  return s;
}

/** single-word synonyms folded to one canonical token (so "xmas" finds "christmas", "sci-fi" finds "science fiction") */
const SYN: Record<string, string> = {
  xmas: 'christmas', noel: 'christmas', scifi: 'sciencefiction', cosy: 'cozy', romcom: 'romcom', cartoon: 'animation', animated: 'animation',
  flick: 'movie', flicks: 'movie', docu: 'documentary', docs: 'documentary', doc: 'documentary', docuseries: 'documentary', comedies: 'comedy', funny: 'comedy',
  spooky: 'halloween', scary: 'horror', creepy: 'horror', hilarious: 'comedy', teen: 'teenager', teens: 'teenager', teenage: 'teenager', kid: 'child', kids: 'child', children: 'child', childrens: 'child',
  // sequel numbers however they are written: "Frozen II" = "frozen 2", "Ocean's Eleven" = "oceans 11", "Rocky IV" = "rocky 4"
  ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9', xi: '11', xii: '12',
  two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12',
  // abbreviations a title is spelt both ways with ("Dr. Strange" / "Doctor Strange", "Mr. Robot" / "Mister Robot")
  dr: 'doctor', mr: 'mister',
  hanukah: 'hanukkah', chanukah: 'hanukkah', hannukah: 'hanukkah', ww2: 'wwii', ww1: 'wwi', valentines: 'valentine', cop: 'police', cops: 'police', copper: 'police', mom: 'mother', mum: 'mother', dad: 'father', thanksgiving: 'thanksgiving',
};
const PHRASE_SYN: [RegExp, string][] = [
  [/\bsci fi\b/g, 'sciencefiction'], [/\bscience fiction\b/g, 'sciencefiction'], [/\brom com\b/g, 'romcom'], [/\bromantic comedy\b/g, 'romcom'], [/\bromantic comedies\b/g, 'romcom'],
  [/\bworld war (ii|2|two)\b/g, 'wwii'], [/\bworld war (i|1|one)\b/g, 'wwi'], [/\bnew years?( eve| day)?\b/g, 'newyear$1'], [/\bchinese new year\b/g, 'lunar new year'],
  [/\bbased on (a )?true (story|events)\b/g, 'truestory'], [/\btrue story\b/g, 'truestory'], [/\bfourth of july\b/g, 'fourthofjuly'], [/\b4th of july\b/g, 'fourthofjuly'], [/\bsuper ?hero(es)?\b/g, 'superhero'],
  [/\bpost apocalyptic\b/g, 'postapocalyptic'], [/\bmind bending\b/g, 'mindbending'], [/\bfeel good\b/g, 'feelgood'], [/\bcoming of age\b/g, 'comingofage'], [/\bst patricks?\b/g, 'stpatrick'],
];

/** fold a string for matching: lower case, no accents, no punctuation, `&` = and, phrase synonyms applied */
export function fold(s: string): string {
  let n = normalize(s.replace(/[-_/]+/g, ' '));
  for (const [re, to] of PHRASE_SYN) n = n.replace(re, to);
  return n.replace(/\s+/g, ' ').trim();
}

const NUMERALS = new Set(['ii', 'iii', 'iv', 'vi', 'vii', 'viii', 'ix', 'xi', 'xii', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']);
const ABBR = new Set(['dr', 'mr']);
const KEY_DROP = new Set(['part', 'chapter', 'vol', 'volume']);
/**
 * A title reduced to what tells it apart, for "is this exactly the title that was typed": no article in front, sequel numbers as digits,
 * "part" / "chapter" dropped, no spaces or marks. "frozen 2" = "Frozen II", "godfather 2" = "The Godfather Part II", "walle" = "WALL·E",
 * "quiet place" = "A Quiet Place", "oceans 11" = "Ocean's Eleven".
 */
export function titleKey(s: string): string {
  const ws = fold(s).split(' ').filter(Boolean).map((w) => (NUMERALS.has(w) || ABBR.has(w) ? SYN[w]! : w));
  if (ws.length > 1 && ['the', 'a', 'an'].includes(ws[0]!)) ws.shift();
  return ws.filter((w, i) => i === 0 || !KEY_DROP.has(w)).join('');
}

/** folded + synonym-mapped + stemmed word list of a string (stop words kept; see `queryTerms` for queries) */
export function words(s: string): string[] {
  return fold(s)
    .split(' ')
    .filter(Boolean)
    .map((w) => stem(SYN[w] ?? w));
}

/** the meaningful words of a query: stop words dropped unless nothing else would be left */
const STOP_STEMMED = new Set([...STOP_WORDS].map((w) => stem(w)));
export function queryTerms(q: string): string[] {
  const all = words(q);
  const kept = all.filter((w) => !STOP_STEMMED.has(w));
  return kept.length ? kept : all;
}


/** "dr strange" -> "doctor strange": the abbreviations a title is also spelt out with (the words as typed otherwise) */
export function expandAbbreviations(q: string): string {
  return q.replace(/\b(dr|mr)\b\.?/gi, (_m, w: string) => (w.toLowerCase() === 'dr' ? 'doctor' : 'mister')).replace(/\s+/g, ' ').trim();
}

// little words that only one language uses at the start of a title: "el padrino", "les intouchables", "der untergang", "il postino"
const LANG_WORDS: [RegExp, string][] = [
  [/^(el|los|las|un|una|del)\b|\b(del|los|las|y)\b/, 'es-MX'],
  [/^(le|les|une|des|du)\b|\b(les|des|du|aux)\b/, 'fr-FR'],
  [/^(der|die|das|ein|eine)\b|\b(und|der|des|dem)\b/, 'de-DE'],
  [/^(il|lo|gli|uno)\b|\b(della|delle|degli)\b/, 'it-IT'],
  [/^(o|os|as|um|uma)\s|\b(dos|das|nao)\b/, 'pt-BR'],
];
/** the language a query is written in, when its little words say so (null: English or unknown) */
export function queryLanguage(q: string): string | null {
  const f = fold(q);
  if (f.split(' ').length < 2) return null;
  for (const [re, lang] of LANG_WORDS) if (re.test(f)) return lang;
  return null;
}
