// Spoken-title understanding for voice control (Alexa skill, Fire TV / Android TV search intents, the /voice route).
// Pure functions, no I/O: parseSpoken() turns "watch the movie Dune from 2021" / "severance season 2 episode 3" /
// "resume" / "next episode of Andor" into a structured request; rankTitles() orders search candidates
// (exact > subtitle-less exact > prefix > all-words > fuzzy; kind and year are tie-breakers and filters) and decides
// whether the best one is safe to play or the speaker should be asked.

export type SpokenMode = 'play' | 'resume' | 'next';
export type SpokenKind = 'movie' | 'show';

export interface SpokenRequest {
  /** the title words left after the verb, kind, year and season/episode phrases are taken out ('' for a bare "resume") */
  title: string;
  mode: SpokenMode;
  kind?: SpokenKind;
  year?: number;
  season?: number;
  episode?: number;
}

const WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
};
const NUM = '(\\d{1,3}|' + Object.keys(WORDS).join('|') + ')';
const num = (s: string): number => (/^\d+$/.test(s) ? Number(s) : WORDS[s] ?? NaN);

/** lower-case, no accents, no punctuation, "&" = "and" */
export function normalizeTitle(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

const stripArticle = (n: string) => n.replace(/^(the|a|an) /, '');

export function parseSpoken(utterance: string): SpokenRequest {
  let t = ` ${utterance.normalize('NFKC').toLowerCase().replace(/[“”"]/g, '').replace(/[.,!?;]+/g, ' ')} `.replace(/\s+/g, ' ');
  const out: SpokenRequest = { title: '', mode: 'play' };

  // where it plays / politeness: "... on the tv", "on my fire tv", "on evsiu media", "please"
  t = t.replace(/ (on|in|using|with|from) (the |my |our )?(fire ?tv( stick| cube)?|tv|television|living room tv|evsiu( media| cinema)?)(?= |$)/g, ' ').replace(/ (please|for me|now|right now|can you|could you|would you) /g, ' ');

  // season / episode phrases (the title keeps everything else)
  const se = t.match(/ s(\d{1,2}) ?e(\d{1,3}) /) ?? t.match(/ (\d{1,2})x(\d{1,3}) /);
  if (se) {
    out.season = Number(se[1]);
    out.episode = Number(se[2]);
    t = t.replace(se[0], ' ');
  }
  const sea = t.match(new RegExp(` (?:the )?(?:season ${NUM}|${NUM} season)(?: of)? `));
  if (sea) {
    out.season = num(sea[1] ?? sea[2] ?? '');
    t = t.replace(sea[0], ' ');
  }
  const ep = t.match(new RegExp(` (?:episode ${NUM}|${NUM} episode|ep ${NUM}) `));
  if (ep) {
    out.episode = num(ep[1] ?? ep[2] ?? ep[3] ?? '');
    t = t.replace(ep[0], ' ');
  }
  if (!Number.isFinite(out.season ?? 0)) delete out.season;
  if (!Number.isFinite(out.episode ?? 0)) delete out.episode;
  if (out.season !== undefined && out.season < 0) delete out.season;

  // mode
  if (/ (the )?next episode( of| from)? /.test(t) || / play next /.test(t)) {
    out.mode = 'next';
    t = t.replace(/ (play |watch )?(the )?next episode( of| from)? /, ' ');
  }
  const lead = t.match(/^ (resume|continue|carry on|keep watching|pick up|go back to)( watching| playing)?( where i left off( on)?)? /);
  if (lead) {
    out.mode = 'resume';
    t = ' ' + t.slice(lead[0].length);
  }
  if (/ where (i|we) left off /.test(t)) {
    out.mode = 'resume';
    t = t.replace(/ where (i|we) left off( on| with)? /, ' ');
  }

  // verbs in front: "play", "watch", "put on", "show me", "find", "search for", "open", "stream", "start", "i want to watch"
  t = t.replace(/^ (?:(?:i want to|i wanna|i d like to|let s|lets|can you|could you|please)\s+)*(?:play|watch|put on|show me|show|find|search for|search|look up|look for|open|stream|start|launch|turn on|put)\s+/, ' ');
  t = t.replace(/^ (?:me |us )?/, ' ');

  // kind: "the movie X", "X the movie", "the tv show X", "the series X"
  const kindRe = / (?:the |a )?(movie|film|tv show|tv series|show|series|miniseries|mini series|documentary)(?= |$)/;
  const km = t.match(kindRe);
  if (km) {
    // only a hint when it is a qualifier, not part of the title ("The Show", "Movie 43"): it must lead or trail the phrase
    const lead2 = t.trimStart().startsWith(km[0].trimStart());
    const trail = t.trimEnd().endsWith(km[1] ?? '');
    if ((lead2 || trail) && t.trim().split(' ').length > (km[0].trim().split(' ').length)) {
      out.kind = /movie|film/.test(km[1] ?? '') ? 'movie' : 'show';
      t = t.replace(km[0], ' ');
    }
  }

  // year: only when said as a year ("from 1999", "(1999)", "released in 2021", "1999 version"), never a bare number (1917, 2012, Blade Runner 2049)
  const ym = t.match(/ (?:from|in|of|released in|made in|the) (19\d\d|20\d\d)(?: version| remake| original| film| movie)? /) ?? t.match(/ \(?(19\d\d|20\d\d)\)? (?:version|remake|original) /);
  if (ym && t.trim().split(' ').length > 2) {
    out.year = Number(ym[1]);
    t = t.replace(ym[0], ' ');
  }

  out.title = t.replace(/\s+/g, ' ').replace(/ (of|from|on|in|the)$/, '').trim();
  // "season 2" with no title and no show name means "of whatever I was watching"
  if (!out.title && out.mode === 'play' && (out.season !== undefined || out.episode !== undefined)) out.mode = 'resume';
  return out;
}

// ---------------------------------------------------------------- ranking

/** what to look for (a SpokenRequest has all of it) */
export interface MatchRequest {
  title: string;
  kind?: SpokenKind;
  year?: number;
  season?: number;
  episode?: number;
}

export interface Candidate {
  id: string;
  kind: SpokenKind;
  title: string;
  year?: number;
  popularity?: number;
  /** playable right now (on the NAS); a not-yet-downloaded title can still be asked for */
  ready?: boolean;
}

export interface Ranked<T extends Candidate = Candidate> {
  item: T;
  /** 0..~130 */
  score: number;
  why: 'exact' | 'exact-base' | 'prefix' | 'words' | 'fuzzy';
}

export interface Pick<T extends Candidate = Candidate> {
  decision: 'play' | 'ambiguous' | 'none';
  best?: Ranked<T>;
  /** the other plausible matches, best first (for "did you mean …") */
  alternatives: Ranked<T>[];
}

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  const x = ` ${s} `;
  for (let i = 0; i < x.length - 1; i++) m.set(x.slice(i, i + 2), (m.get(x.slice(i, i + 2)) ?? 0) + 1);
  return m;
}
/** Sørensen–Dice on character bigrams, 0..1 */
export function dice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  let hit = 0, na = 0, nb = 0;
  for (const [k, v] of A) {
    na += v;
    hit += Math.min(v, B.get(k) ?? 0);
  }
  for (const v of B.values()) nb += v;
  return (2 * hit) / (na + nb);
}

function baseScore(q: string, title: string): { score: number; why: Ranked['why'] } | null {
  const nt = normalizeTitle(title);
  if (!q || !nt) return null;
  const qa = stripArticle(q), ta = stripArticle(nt);
  if (q === nt || qa === ta) return { score: 100, why: 'exact' };
  // "Dune: Part Two" for "dune part two" is exact above; "Star Wars: A New Hope" for "star wars" is a prefix; "Severance" for "severance tv series"
  const base = normalizeTitle(title.split(/\s*[:–—]\s*|\s+-\s+/)[0] ?? title);
  if (base && (stripArticle(base) === qa) && base !== nt) return { score: 88, why: 'exact-base' };
  if (ta.startsWith(qa + ' ')) return { score: 72, why: 'prefix' };
  const qw = qa.split(' ');
  const tw = new Set(ta.split(' '));
  if (qw.length > 1 && qw.every((w) => tw.has(w))) return { score: 58, why: 'words' };
  const d = dice(qa, ta);
  // a long title heard in part ("planet earth blue") also counts as a prefix of a word-by-word match
  if (qw.length > 1 && ta.startsWith(qa)) return { score: 62, why: 'prefix' };
  if (d >= 0.72) return { score: Math.round(25 + d * 30), why: 'fuzzy' };
  return null;
}

export function rankTitles<T extends Candidate>(req: MatchRequest, candidates: T[]): Ranked<T>[] {
  const q = normalizeTitle(req.title);
  const out: Ranked<T>[] = [];
  for (const c of candidates) {
    const b = baseScore(q, c.title);
    if (!b) continue;
    let score = b.score;
    if (req.kind) score += c.kind === req.kind ? 15 : -30;
    if (req.year) score += c.year === req.year ? 20 : c.year && Math.abs(c.year - req.year) <= 1 ? 4 : -25;
    // a season / episode phrase only makes sense for a show
    if ((req.season !== undefined || req.episode !== undefined) && !req.kind) score += c.kind === 'show' ? 12 : -25;
    if (c.ready) score += 5;
    // popularity only breaks ties (0..4)
    score += Math.min(4, Math.log10(1 + Math.max(0, c.popularity ?? 0)));
    out.push({ item: c, score: Math.round(score * 100) / 100, why: b.why });
  }
  return out.sort((a, b) => b.score - a.score || (b.item.popularity ?? 0) - (a.item.popularity ?? 0) || a.item.id.localeCompare(b.item.id));
}


/**
 * Decide. Plays at once only when the best match is a real title match (not just fuzzy) and clearly ahead of the next
 * one; two different titles that are both exact (Dune 1984 / 2021, a movie and a show with the same name) are ambiguous
 * unless the speaker said the kind or the year, or one is much more popular.
 */
export function pickTitle<T extends Candidate>(req: MatchRequest, candidates: T[]): Pick<T> {
  const ranked = rankTitles(req, candidates);
  const best = ranked[0];
  if (!best || best.score < 40) return { decision: 'none', alternatives: [] };
  const rest = ranked.slice(1).filter((r) => r.score >= 40);
  const second = rest[0];
  const alternatives = rest.slice(0, 3);
  if (best.why === 'fuzzy') return { decision: second && best.score - second.score < 10 ? 'ambiguous' : best.score >= 52 ? 'play' : 'ambiguous', best, alternatives };
  if (!second) return { decision: 'play', best, alternatives };
  const gap = best.score - second.score;
  if (gap >= 12) return { decision: 'play', best, alternatives };
  // close call: the more popular one wins only when it is clearly the famous one
  const pb = best.item.popularity ?? 0, ps = second.item.popularity ?? 0;
  if (best.item.kind === second.item.kind && pb > 0 && pb >= ps * 2.5) return { decision: 'play', best, alternatives };
  return { decision: 'ambiguous', best, alternatives };
}

/** "Dune, the 2021 movie" — how a title is read back to the speaker */
export function spokenName(c: Candidate): string {
  return `${c.title}${c.year ? `, the ${c.year} ${c.kind === 'show' ? 'series' : 'movie'}` : c.kind === 'show' ? ', the series' : ''}`;
}

/**
 * The answer to "Which one? 1, Dune 1984. 2, Dune 2021" — "the first one", "two", "the movie", "2021", "part two".
 * Returns the index into `options`, or -1 when it names none of them (or more than one).
 */
export function chooseFrom(options: { kind: SpokenKind; title: string; year?: number }[], said: string): number {
  const n = normalizeTitle(said);
  const ord: [RegExp, number][] = [[/\b(first|1st|1|one)\b/, 0], [/\b(second|2nd|2|two)\b/, 1], [/\b(third|3rd|3|three)\b/, 2]];
  const ordinals = ord.filter(([re]) => re.test(n)).map(([, i]) => i).filter((i) => i < options.length);
  const year = n.match(/\b(19\d\d|20\d\d)\b/);
  if (year) {
    const hit = options.map((o, i) => (o.year === Number(year[1]) ? i : -1)).filter((i) => i >= 0);
    return hit.length === 1 ? hit[0]! : -1;
  }
  if (/\b(movie|film)\b/.test(n)) {
    const hit = options.map((o, i) => (o.kind === 'movie' ? i : -1)).filter((i) => i >= 0);
    return hit.length === 1 ? hit[0]! : -1;
  }
  if (/\b(series|show|tv)\b/.test(n)) {
    const hit = options.map((o, i) => (o.kind === 'show' ? i : -1)).filter((i) => i >= 0);
    return hit.length === 1 ? hit[0]! : -1;
  }
  if (ordinals.length === 1) return ordinals[0]!;
  const words = n.split(' ').filter(Boolean);
  const hit = options.map((o, i) => (words.length && words.every((w) => normalizeTitle(o.title).split(' ').includes(w)) ? i : -1)).filter((i) => i >= 0);
  return hit.length === 1 ? hit[0]! : -1;
}
