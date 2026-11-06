// Person pages (round zk): what a credit IS (actor, voice, extra, guest star, director, composer ...), what a person is
// (primary roles, "Actor-director"), and the pure filter / sort / group steps the page runs on a filmography.
// No DOM, no network: the BFF, the mock source and the page all use the same functions, and tests/unit/people-roles.test.ts pins them.
import type { TitleSummary } from './types';

/** the filter chips on a person page ("All" is added by the page) */
export type RoleChip = 'acting' | 'voice' | 'cameo' | 'guest' | 'directing' | 'writing' | 'producing' | 'music' | 'crew' | 'self';

/** the label a single credit carries ("Actor", "Composer" ...) */
export type RoleLabel =
  | 'Actor' | 'Voice actor' | 'Extra / cameo' | 'Guest star' | 'Self' | 'Archive footage'
  | 'Director' | 'Writer' | 'Creator' | 'Producer' | 'Composer'
  | 'Cinematographer' | 'Editor' | 'Production design' | 'Costume' | 'Makeup & hair' | 'Visual effects' | 'Sound' | 'Stunts' | 'Thanks' | 'Crew';

export interface CreditClass {
  label: RoleLabel;
  chip: RoleChip;
  /** TV cast only: a series regular (several episodes), as opposed to a guest appearance */
  regular?: boolean;
}

export interface RawCredit {
  mediaType: 'movie' | 'tv';
  /** which TMDB list it came from */
  side: 'cast' | 'crew';
  character?: string;
  job?: string;
  /** TMDB department of a crew credit: Directing, Writing, Production, Sound, Camera, Editing, Art, Costume & Make-Up, Visual Effects, Crew */
  department?: string;
  episodeCount?: number;
  genres?: string[];
}

/** a show with at least this many episodes for the person is a regular / recurring role; fewer is a guest spot */
export const REGULAR_MIN_EPISODES = 4;

export const CHIP_NAME: Record<RoleChip, string> = {
  acting: 'Acting', voice: 'Voice', cameo: 'Cameo & extra', guest: 'Guest roles', directing: 'Directing', writing: 'Writing',
  producing: 'Producing', music: 'Music', crew: 'Crew', self: 'Self & archive',
};

const CHIP_OF: Record<RoleLabel, RoleChip> = {
  'Actor': 'acting', 'Voice actor': 'voice', 'Extra / cameo': 'cameo', 'Guest star': 'guest', 'Self': 'self', 'Archive footage': 'self',
  'Director': 'directing', 'Writer': 'writing', 'Creator': 'writing', 'Producer': 'producing', 'Composer': 'music',
  'Cinematographer': 'crew', 'Editor': 'crew', 'Production design': 'crew', 'Costume': 'crew', 'Makeup & hair': 'crew', 'Visual effects': 'crew', 'Sound': 'crew', 'Stunts': 'crew', 'Thanks': 'crew', 'Crew': 'crew',
};

const mk = (label: RoleLabel, extra: Partial<CreditClass> = {}): CreditClass => ({ label, chip: CHIP_OF[label], ...extra });

/** a crew job -> the role it means. Order matters (the first matching rule wins). */
export function classifyJob(jobIn: string | undefined, departmentIn?: string): CreditClass {
  const job = (jobIn ?? '').trim().toLowerCase();
  const dept = (departmentIn ?? '').trim().toLowerCase();
  if (/^(co-?)?director$|^series director$|^directing$/.test(job)) return mk('Director');
  if (/thanks/.test(job)) return mk('Thanks');
  if (/script supervisor|continuity/.test(job)) return mk('Crew');
  if (/director of photography|cinematograph|^dop$|camera operator|^photography$/.test(job)) return mk('Cinematographer');
  if (/stunt/.test(job)) return mk('Stunts');
  if (/sound|foley|re-recording|dialogue editor|adr /.test(job)) return mk('Sound');
  if (/music editor|music supervisor|composer|original music|^music$|^songs?$|songwriter|^score|orchestrat|conductor|theme music|lyrics|^music /.test(job)) return mk('Composer');
  if (/^creator$|created by|developed by|^developer$/.test(job)) return mk('Creator');
  if (/producer|showrunner|executive in charge/.test(job)) return mk('Producer');
  if (/writer|screenplay|screenstory|story|teleplay|novel|author|script|^characters$|^book$|^adaptation$|^dialogue$|^creative consultant$/.test(job)) return mk('Writer');
  if (/production design/.test(job)) return mk('Production design');
  if (/costume/.test(job)) return mk('Costume');
  if (/make-?up|hair/.test(job)) return mk('Makeup & hair');
  if (/visual effects|vfx|special effects|animat|cgi|compositor/.test(job)) return mk('Visual effects');
  if (/(^|\s)editor$|^editing$|^film editor$|colou?rist/.test(job)) return mk('Editor');
  if (/art direct|set decor|set design|art department/.test(job)) return mk('Production design');
  // assistants, units, casting and managers are crew even inside the Directing / Production departments
  if (/assistant|second unit|first unit|casting|coordinator|manager|supervis|\bunit\b|trainee|intern/.test(job)) return mk('Crew');
  // an unknown job: the department says the most it can (but a named, unrecognised job in Directing / Production is not "the Director" or "a Producer")
  if (job && (dept === 'directing' || dept === 'production')) return mk('Crew');
  switch (dept) {
    case 'directing': return mk('Director');
    case 'writing': return mk('Writer');
    case 'production': return mk('Producer');
    case 'camera': return mk('Cinematographer');
    case 'editing': return mk('Editor');
    case 'sound': return mk('Composer');
    case 'visual effects': return mk('Visual effects');
    case 'costume & make-up': return mk('Makeup & hair');
    case 'art': return mk('Production design');
    default: return mk('Crew');
  }
}

/** what one filmography entry is */
export function classifyCredit(c: RawCredit): CreditClass {
  if (c.side === 'crew') return classifyJob(c.job, c.department);
  const ch = (c.character ?? '').trim().toLowerCase();
  if (/archive|archival|stock footage|file footage/.test(ch)) return mk('Archive footage');
  // voice: said so, a narrator, or an animated film / series (their cast is voices)
  if (/\bvoice\b|narrat|\(vo\)|voice-?over/.test(ch)) return mk('Voice actor');
  if (/uncredited|\bcameo\b|\bextras?\b|\bbackground\b|bystander|passer-?by|crowd|audience member|unnamed|unbilled/.test(ch)) return mk('Extra / cameo');
  if (/^(self|himself|herself|themselves?|themself)\b|\bself\b|\bhost\b|presenter|interviewee|contestant|panelist|\bhimself\b|\bherself\b/.test(ch)) return mk('Self');
  if ((c.genres ?? []).some((g) => g.toLowerCase() === 'animation') && !/guest/.test(ch)) return mk('Voice actor');
  if (c.mediaType === 'tv') {
    const eps = c.episodeCount;
    if (/guest/.test(ch) || (eps !== undefined && eps < REGULAR_MIN_EPISODES)) return mk('Guest star', { regular: false });
    return mk('Actor', { regular: true });
  }
  return mk('Actor');
}

/** a TMDB known_for_department -> the label a person with no credits loaded yet (a search hit) is shown with */
export function labelOfDepartment(dept: string | undefined): RoleLabel {
  switch ((dept ?? '').toLowerCase()) {
    case 'directing': return 'Director';
    case 'writing': return 'Writer';
    case 'production': return 'Producer';
    case 'sound': return 'Composer';
    case 'camera': return 'Cinematographer';
    case 'editing': return 'Editor';
    case 'visual effects': return 'Visual effects';
    case 'costume & make-up': return 'Makeup & hair';
    case 'art': return 'Production design';
    case 'crew': return 'Crew';
    default: return 'Actor';
  }
}

/** the people-search role filter */
export type SearchRole = 'actor' | 'director' | 'writer' | 'composer';
export const SEARCH_ROLES: { key: SearchRole; name: string; labels: RoleLabel[] }[] = [
  { key: 'actor', name: 'Actors', labels: ['Actor', 'Voice actor', 'Guest star', 'Extra / cameo'] },
  { key: 'director', name: 'Directors', labels: ['Director'] },
  { key: 'writer', name: 'Writers', labels: ['Writer', 'Creator'] },
  { key: 'composer', name: 'Composers', labels: ['Composer'] },
];

// ---------------------------------------------------------------- a person
export interface PersonCreditLike {
  title: TitleSummary;
  cls: CreditClass;
  episodeCount?: number;
}

export interface RoleCount {
  label: RoleLabel;
  chip: RoleChip;
  /** distinct titles */
  count: number;
}

/** how much a label says about what the person IS (a cameo or a "Thanks" line says little) */
const WEIGHT: Record<RoleLabel, number> = {
  'Actor': 1, 'Voice actor': 1, 'Director': 1, 'Writer': 1, 'Creator': 1, 'Composer': 1, 'Cinematographer': 1, 'Editor': 1,
  'Producer': 0.6, 'Production design': 0.8, 'Costume': 0.8, 'Makeup & hair': 0.8, 'Visual effects': 0.6, 'Sound': 0.6, 'Stunts': 0.8,
  'Guest star': 0.3, 'Self': 0.25, 'Archive footage': 0.1, 'Extra / cameo': 0.1, 'Thanks': 0.05, 'Crew': 0.4,
};

export function roleCounts(credits: PersonCreditLike[]): RoleCount[] {
  const per = new Map<RoleLabel, Set<string>>();
  const chip = new Map<RoleLabel, RoleChip>();
  for (const c of credits) {
    const s = per.get(c.cls.label) ?? new Set<string>();
    s.add(c.title.id);
    per.set(c.cls.label, s);
    chip.set(c.cls.label, c.cls.chip);
  }
  return [...per.entries()].map(([label, s]) => ({ label, chip: chip.get(label)!, count: s.size }));
}

export interface PersonProfile {
  /** header roles, most important first: ['Actor', 'Director'] */
  primary: RoleLabel[];
  /** "Actor-director", set when two or three core roles are both substantial */
  mixed?: string;
  /** every role the person has, by title count (the "Roles" chip row) */
  roles: RoleCount[];
  /** the filter chips the person has, primary role first, with distinct-title counts */
  chips: { key: RoleChip; count: number }[];
  /** first and last year of work */
  years?: [number, number];
}

const CORE: RoleLabel[] = ['Actor', 'Voice actor', 'Director', 'Writer', 'Creator', 'Producer', 'Composer', 'Cinematographer', 'Editor'];

/** "Actor, Director": the roles that carry the career. `hint` is TMDB's known_for_department (breaks ties, covers an empty filmography) */
export function summarizePerson(credits: PersonCreditLike[], hint?: string): PersonProfile {
  const roles = roleCounts(credits);
  const w = (r: RoleCount) => r.count * WEIGHT[r.label];
  const hintLabel = hint ? labelOfDepartment(hint) : undefined;
  const ranked = [...roles].sort((a, b) => w(b) - w(a) || (b.label === hintLabel ? 1 : 0) - (a.label === hintLabel ? 1 : 0) || b.count - a.count);
  const top = ranked[0];
  const primary: RoleLabel[] = [];
  if (top) {
    primary.push(top.label);
    for (const r of ranked.slice(1)) {
      if (primary.length >= 3) break;
      if (!CORE.includes(r.label)) continue;
      // a second hat counts when it is a real part of the career: 3+ titles and either 5+ or 20% of the first
      if (r.count >= 3 && (r.count >= 5 || r.count >= 0.2 * top.count) && w(r) >= 0.2 * w(top)) primary.push(r.label);
    }
  } else if (hintLabel) primary.push(hintLabel);
  // Actor and Voice actor together read as "Actor" with a "Voice" chip; keep both only if the voice work is a real share
  const mixed = primary.length > 1 ? mixedName(primary) : undefined;
  const chipCount = new Map<RoleChip, Set<string>>();
  for (const c of credits) {
    const s = chipCount.get(c.cls.chip) ?? new Set<string>();
    s.add(c.title.id);
    chipCount.set(c.cls.chip, s);
  }
  const primaryChip = primary[0] ? CHIP_OF[primary[0]] : undefined;
  const chips = [...chipCount.entries()]
    .map(([key, s]) => ({ key, count: s.size }))
    .sort((a, b) => (a.key === primaryChip ? -1 : 0) - (b.key === primaryChip ? -1 : 0) || b.count - a.count);
  const ys = credits.map((c) => c.title.year).filter((y) => y > 1850);
  return { primary, mixed, roles: ranked, chips, years: ys.length ? [Math.min(...ys), Math.max(...ys)] : undefined };
}

function mixedName(p: RoleLabel[]): string | undefined {
  const core = p.filter((x) => x !== 'Voice actor');
  if (core.length < 2) return undefined;
  const lower = core.map((x) => x.toLowerCase());
  return [core[0]!, ...lower.slice(1)].join('-');
}

/** "Actor, Director" for a header kicker */
export function primaryLine(p: PersonProfile): string {
  return p.primary.join(', ');
}

// ---------------------------------------------------------------- filter, sort, group
export type CreditSort = 'newest' | 'oldest' | 'popular' | 'rating' | 'library';

export interface CreditFilter {
  chip?: RoleChip | 'all';
  /** 'movie' | 'show' | undefined (both) */
  kind?: 'movie' | 'show';
  yearFrom?: number;
  yearTo?: number;
  genre?: string;
  text?: string;
  /** keep only what is on the NAS */
  library?: boolean;
  isLibrary: (t: TitleSummary) => boolean;
}

export function filterCredits<T extends PersonCreditLike & { role?: string }>(credits: T[], f: CreditFilter): T[] {
  const q = (f.text ?? '').trim().toLowerCase();
  return credits.filter((c) => {
    if (f.chip && f.chip !== 'all' && c.cls.chip !== f.chip) return false;
    if (f.kind && c.title.kind !== f.kind) return false;
    if (f.yearFrom && c.title.year < f.yearFrom) return false;
    if (f.yearTo && c.title.year > f.yearTo) return false;
    if (f.genre && !c.title.genres.includes(f.genre)) return false;
    if (f.library && !f.isLibrary(c.title)) return false;
    if (q && !`${c.title.title} ${c.role ?? ''} ${c.cls.label}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

/** one entry per title (the "All" view): a title where the person is credited twice (Writer + Producer) shows once, under the role that says most */
export function oneRowPerTitle<T extends PersonCreditLike>(credits: T[]): T[] {
  const best = new Map<string, T>();
  for (const c of credits) {
    const cur = best.get(c.title.id);
    if (!cur || WEIGHT[c.cls.label] > WEIGHT[cur.cls.label]) best.set(c.title.id, c);
  }
  const seen = new Set<string>();
  const out: T[] = [];
  for (const c of credits) {
    const b = best.get(c.title.id)!;
    if (seen.has(c.title.id)) continue;
    seen.add(c.title.id);
    out.push(b);
  }
  return out;
}

export function sortCredits<T extends PersonCreditLike>(credits: T[], sort: CreditSort, isLibrary: (t: TitleSummary) => boolean): T[] {
  const by = (fn: (a: T, b: T) => number) => [...credits].sort(fn);
  const pop = (t: TitleSummary) => t.popularity ?? (t.score ?? 0) * 10;
  switch (sort) {
    case 'oldest': return by((a, b) => a.title.year - b.title.year || pop(b.title) - pop(a.title));
    case 'popular': return by((a, b) => pop(b.title) - pop(a.title) || b.title.year - a.title.year);
    case 'rating': return by((a, b) => (b.title.score ?? 0) - (a.title.score ?? 0) || b.title.year - a.title.year);
    case 'library': return by((a, b) => Number(isLibrary(b.title)) - Number(isLibrary(a.title)) || b.title.year - a.title.year);
    default: return by((a, b) => b.title.year - a.title.year || pop(b.title) - pop(a.title));
  }
}

export function decadeOf(year: number): string {
  return year > 0 ? `${Math.floor(year / 10) * 10}s` : 'Unknown';
}

/** consecutive runs of the same decade (only meaningful for a year-ordered list) */
export function groupByDecade<T extends PersonCreditLike>(credits: T[]): { decade: string; items: T[] }[] {
  const out: { decade: string; items: T[] }[] = [];
  for (const c of credits) {
    const d = decadeOf(c.title.year);
    const last = out[out.length - 1];
    if (last && last.decade === d) last.items.push(c);
    else out.push({ decade: d, items: [c] });
  }
  return out;
}

/** the top `n` distinct titles by popularity ("Known for") */
export function knownFor<T extends PersonCreditLike>(credits: T[], n = 8): T[] {
  const pop = (t: TitleSummary) => t.popularity ?? (t.score ?? 0) * 10;
  // a lead part counts for more than a guest spot or a thank-you
  const weight = (c: T) => WEIGHT[c.cls.label];
  const best = new Map<string, T>();
  for (const c of credits) {
    const cur = best.get(c.title.id);
    if (!cur || weight(c) > weight(cur)) best.set(c.title.id, c);
  }
  return [...best.values()].sort((a, b) => pop(b.title) * weight(b) - pop(a.title) * weight(a)).slice(0, n);
}

/** series label for a TV credit: "42 eps · 2011" (regulars) or "Guest · 1 ep · 2015" */
export function tvLine(c: { cls: CreditClass; episodeCount?: number; title: TitleSummary }): string | undefined {
  if (c.title.kind !== 'show') return undefined;
  const eps = c.episodeCount;
  const n = eps ? `${eps} ep${eps === 1 ? '' : 's'}` : undefined;
  return [c.cls.label === 'Guest star' ? 'Guest' : undefined, n, c.title.year || undefined].filter(Boolean).join(' · ') || undefined;
}

/** search: the role label of a person for the result card and the People filter */
export function matchesSearchRole(labels: RoleLabel[], role: SearchRole): boolean {
  const def = SEARCH_ROLES.find((r) => r.key === role);
  return !!def && labels.some((l) => def.labels.includes(l));
}

export function chipOfLabel(l: RoleLabel): RoleChip {
  return CHIP_OF[l];
}

/** a role chip from a ?role= param ('directing', 'director', 'Directed by' ...) */
export function parseRoleParam(v: string | null | undefined): RoleChip | undefined {
  const s = (v ?? '').toLowerCase();
  if (!s) return undefined;
  if (s in CHIP_NAME) return s as RoleChip;
  const alias: Record<string, RoleChip> = { actor: 'acting', actress: 'acting', director: 'directing', writer: 'writing', creator: 'writing', producer: 'producing', composer: 'music', musician: 'music' };
  return alias[s];
}

// ---------------------------------------------------------------- title pages
/** how many of each crew role a title page lists (Directed by, Written by, Produced by, Music by ...) */
const CREW_CAP: Partial<Record<RoleLabel, number>> = { 'Director': 4, 'Writer': 4, 'Creator': 4, 'Producer': 4, 'Composer': 2, 'Cinematographer': 2, 'Editor': 2, 'Production design': 1, 'Costume': 1 };

/** the crew a title page shows, in page order, capped per role; the same person may appear under two roles (Writer + Producer) */
export function pickTitleCrew<T extends { job?: string; department?: string }>(crew: T[]): T[] {
  const order: RoleLabel[] = ['Director', 'Creator', 'Writer', 'Producer', 'Composer', 'Cinematographer', 'Editor', 'Production design', 'Costume'];
  const left = { ...CREW_CAP };
  const out: { c: T; i: number }[] = [];
  for (const c of crew) {
    const l = classifyJob(c.job, c.department).label;
    const n = left[l];
    if (!n) continue;
    left[l] = n - 1;
    out.push({ c, i: order.indexOf(l) });
  }
  return out.sort((a, b) => a.i - b.i).map((x) => x.c);
}

/** title-page cast/crew groups: [heading, credits] in page order */
export function groupTitleCredits<T extends { role: string; department: string }>(cast: T[], crew: T[], kind: 'movie' | 'show'): { key: string; heading: string; chip: RoleChip; items: T[] }[] {
  const g = new Map<string, { key: string; heading: string; chip: RoleChip; items: T[] }>();
  const add = (key: string, heading: string, chip: RoleChip, c: T) => {
    const e = g.get(key) ?? { key, heading, chip, items: [] };
    e.items.push(c);
    g.set(key, e);
  };
  for (const c of cast) {
    const cl = classifyCredit({ mediaType: kind === 'show' ? 'tv' : 'movie', side: 'cast', character: c.role });
    if (cl.label === 'Voice actor') add('voice', 'Voice cast', 'voice', c);
    else if (cl.label === 'Guest star') add('guest', 'Guest stars', 'guest', c);
    else if (cl.label === 'Self' || cl.label === 'Archive footage') add('self', 'Appearing as themselves', 'self', c);
    else if (cl.label === 'Extra / cameo') add('cameo', 'Cameos', 'cameo', c);
    else add('cast', 'Cast', 'acting', c);
  }
  for (const c of crew) {
    const l = classifyJob(c.role, c.department).label;
    const m: Partial<Record<RoleLabel, [string, string, RoleChip]>> = {
      'Director': ['directed', 'Directed by', 'directing'], 'Creator': ['created', 'Created by', 'writing'], 'Writer': ['written', 'Written by', 'writing'],
      'Producer': ['produced', 'Produced by', 'producing'], 'Composer': ['music', 'Music by', 'music'], 'Cinematographer': ['camera', 'Cinematography', 'crew'],
      'Editor': ['edit', 'Edited by', 'crew'], 'Production design': ['design', 'Design', 'crew'], 'Costume': ['design', 'Design', 'crew'],
    };
    const e = m[l];
    add(e ? e[0] : 'crew', e ? e[1] : 'Crew', e ? e[2] : 'crew', c);
  }
  const order = ['directed', 'created', 'written', 'cast', 'voice', 'guest', 'self', 'cameo', 'produced', 'music', 'camera', 'edit', 'design', 'crew'];
  return [...g.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

/** "Actor, Director" (or "Composer") for a person card; `roles` when the server computed them, else TMDB's department */
export function personKicker(p: { roles?: string[]; knownFor?: string }): string {
  if (p.roles?.length) return p.roles.slice(0, 2).join(', ');
  return labelOfDepartment(p.knownFor);
}
