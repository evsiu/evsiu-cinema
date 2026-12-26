// The versions (cuts) of a film: theatrical, extended, director's ... Read from release names, addressed as "<title id>-<cut>".
// A film has one page; its own id plays the version the library holds (or would fetch), any other version has the longer id.

/** most specific first: "Extended Director's Cut" is the director's cut, "Extended Unrated" the extended one */
const CUTS: { id: string; label: string; rx: string; /** a word uploaders use loosely: believed only when two names say it */ loose?: boolean }[] = [
  { id: 'rogue', label: 'Rogue Cut', rx: 'rogue (?:cut|edition)' },
  { id: 'final', label: 'Final Cut', rx: 'final cut' },
  { id: 'superduper', label: 'Super Duper Cut', rx: 'super duper(?: cut| edition)?' },
  { id: 'assembly', label: 'Assembly Cut', rx: 'assembly cut' },
  { id: 'redux', label: 'Redux', rx: 'redux' },
  { id: 'chrome', label: 'Black and Chrome', rx: 'black (?:and )?chrome(?: edition)?' },
  { id: 'noir', label: 'Noir', rx: 'noir(?: edition| version)?' },
  { id: 'directors', label: 'Director’s Cut', rx: 'directors?(?: definitive)? (?:cut|edition)' },
  { id: 'ultimate', label: 'Ultimate Edition', rx: 'ultimate (?:cut|edition|extended(?: (?:cut|edition))?)' },
  { id: 'extended', label: 'Extended', rx: 'extended(?: (?:cut|edition|version))?(?! (?:scenes?|clips?|trailer|preview|look))' },
  { id: 'unrated', label: 'Unrated', rx: 'unrated(?: (?:cut|edition|version))?', loose: true },
  { id: 'uncut', label: 'Uncut', rx: 'uncut(?: (?:edition|version))?', loose: true },
  { id: 'special', label: 'Special Edition', rx: 'special edition', loose: true },
  { id: 'encore', label: 'Encore', rx: 'encore(?: (?:cut|edition))?', loose: true },
];
export const THEATRICAL = 'theatrical';
const THEATRICAL_RX = 'theatrical(?: (?:cut|edition|version|release))?';
export const CUT_IDS = [THEATRICAL, ...CUTS.map((c) => c.id)];

export const cutLabel = (id: string): string => (id === THEATRICAL ? 'Theatrical' : CUTS.find((c) => c.id === id)?.label ?? id);
export const looseCut = (id: string): boolean => !!CUTS.find((c) => c.id === id)?.loose;
export const cutOrder = (a: string, b: string): number => CUT_IDS.indexOf(a) - CUT_IDS.indexOf(b);

const words = (s: string): string => ` ${s.replace(/['’`]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim()} `;
const YEAR = / (?:19|20)\d\d(?= )/g;
/** edition words right before the year ("Kingdom of Heaven Directors Cut 2005"), with "the" in front of them ("Blade Runner The Final Cut 1982") */
const TAIL = new RegExp(` (?:the )?(?:${[...CUTS.map((c) => c.rx), THEATRICAL_RX].join('|')})$`, 'i');
/** fan edits and re-cuts nobody released */
const FAN = /\bfan ?(?:edit|cut|made)\b|\bdespeciali[sz]ed\b/i;

/** the name without a version at its end ("kingdom of heaven directors cut" gives "kingdom of heaven"); the same string when it has none */
export const withoutCut = (name: string): string => {
  const w = ` ${name.trim()}`;
  const out = w.replace(TAIL, '').trim();
  return out || name;
};

/**
 * The version a release name says it is; undefined = the name says nothing (mostly, not always, the theatrical cut).
 * Only the words after the year and those right before it count: "Uncut Gems 2019" is no uncut version. 'fan' = not a real version.
 */
export function cutOfRelease(name: string | null | undefined): string | undefined {
  const w = words(name ?? '');
  if (FAN.test(w)) return 'fan';
  const last = [...w.matchAll(YEAR)].pop();
  // no year: nothing tells the film's own name from the words after it
  if (!last) return undefined;
  const before = w.slice(0, last.index);
  const tail = TAIL.exec(before);
  const about = ` ${tail ? tail[0] : ''} ${w.slice(last.index + last[0].length)} `.replace(/ +/g, ' ');
  for (const c of CUTS) if (new RegExp(` ${c.rx}(?= )`, 'i').test(about)) return c.id;
  if (new RegExp(` ${THEATRICAL_RX}(?= )`, 'i').test(about)) return THEATRICAL;
  // the scene's short form, in capitals ("Watchmen.2009.DC.1080p"), and never the comics publisher in front of a name
  return / DC /.test(about) ? 'directors' : undefined;
}

export interface CutId { base: string; tmdbId: number; cut: string }
const CUT_ID = /^(tmdb-movie-(\d+))-([a-z]+)$/;
export function parseCutId(id: string): CutId | null {
  const m = CUT_ID.exec(id);
  return m && CUT_IDS.includes(m[3]!) ? { base: m[1]!, tmdbId: Number(m[2]), cut: m[3]! } : null;
}
export { baseTitleId, cutTitleId } from './cut-id';
