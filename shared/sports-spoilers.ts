// Hidden scores: what must not reach the page while a profile hides scores (Settings → Sports). Pure helpers, shared by every sports page.
import type { FieldEntry, SportNewsItem } from './sports';

/** a score ("112-104", "2–0", "3 to 1"), not a season ("2026-27") */
const SCORE = /(?:^|[^\d-])\d{1,3}\s?(?:[-–]|\bto\b)\s?\d{1,3}(?![\d-])/i;
/** the words a result is told with ("beat", "win streak", "clinch"), as whole words */
const RESULT = new RegExp(
  `\\b(?:${[
    'beat(?:s|en|ing)?', 'def(?:eat|eats|eated)', 'win(?:s|ning|ner|ners|less)?', 'won', 'los(?:e|es|ing|s|ses)', 'lost', 'victor(?:y|ies|ious)', 'triumphs?', 'rout(?:s|ed)?', 'edge[sd]?', 'topple[sd]?', 'tops?', 'topped', 'down(?:s|ed)', 'upset(?:s|ting)?',
    'streaks?', 'skid', 'clinch(?:es|ed)?', 'eliminate[sd]?', 'advance[sd]?', 'sweeps?', 'swept', 'comebacks?', 'rall(?:y|ies|ied)', 'blowouts?', 'blow out', 'crush(?:es|ed)?', 'thrash(?:es|ed)?', 'stun(?:s|ned)?', 'hold(?:s)? off', 'held off', 'pull(?:s|ed)? away',
    'draws?', 'drew', 'tie[sd]?', 'overtime', 'shutouts?', 'final score', 'podium', 'pole', 'champions?', 'title', 'knock(?:s|ed)? (?:out|off)', 'KO|TKO', 'submission', 'walk-?off', 'game-winn(?:er|ing)', 'snap(?:s|ped)?', 'dominat(?:e|es|ed|ing)', 'dealt',
  ].join('|')})\\b`,
  'i',
);

/** does this line give away how a game went? Errs on the side of hiding: a missed headline costs less than a spoiled game. */
export const tellsResult = (text: string | undefined): boolean => !!text && (SCORE.test(text) || RESULT.test(text));

/** the headlines that can be shown: all of them, or only those that tell no result while scores are hidden */
export function safeNews<T extends Pick<SportNewsItem, 'headline' | 'summary'>>(items: T[], hide: boolean): T[] {
  return hide ? items.filter((n) => !tellsResult(n.headline) && !tellsResult(n.summary)) : items;
}

const surname = (name: string) => name.trim().split(/\s+/).slice(-1)[0] ?? name;
/** a race or golf field without its order: by surname, because the feed's order is the result */
export function fieldOrder(field: FieldEntry[], hide: boolean): FieldEntry[] {
  return hide ? [...field].sort((a, b) => surname(a.name).localeCompare(surname(b.name)) || a.name.localeCompare(b.name)) : field;
}
