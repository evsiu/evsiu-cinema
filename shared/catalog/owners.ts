// Who owns what: ONE dated ownership catalog that every studio / brand / service tile is worked out from.
//
// The brand registry (brands.ts) says how a tile LOOKS and which rows its page has; this file says what a company IS and who
// owns it on a given day. Everything else is derived, never typed twice:
//  • "Inside Disney+" (a tile's sub-tiles) = the tiles whose nearest home, walking up the owners on that date, is that tile;
//  • a studio's title list = its own TMDB companies + every company it owns on that date (films AND series), one query;
//  • the Home shelf = the major streaming services (brands.ts `major`) that are not inside another tile on that date.
// So a merger, sale, split, rename or closure is ONE dated line here, and every page follows on that day.
//
// Rules (tests/unit/owners.test.ts checks them):
//  • Ownership is dated: `owners: [{ id, from?, to?, share? }]`. On a date, the owner is the entry in force with the biggest
//    share (default 1). A part-owner (share < 0.5 with someone else holding more) never gets the company inside its tile.
//  • A rename keeps ONE entry: the old names / TMDB ids stay in `companies`, so the back catalogue keeps showing.
//  • A closed studio (`closed`) keeps its tile and its titles with whoever owns it now (Blue Sky stays inside Disney+).
//  • A split is two entries that stop sharing an owner on the split date (Starz left Lionsgate on 2025-05-06).
//  • A co-production shows on every studio's page: TMDB lists every production company on a title.
//  • A streaming service is always a tile of its own (it is an app people open), until the service itself merges into
//    another (`mergedInto`, dated): then its tile moves inside the one it joined, and the shelf shows one tile.
//  • An owner group (Disney, Comcast, Skydance) is never a tile; its `flagship` service is where its studios sit.
//
// `companies` use the collections' syntax: "#174" is a TMDB company id; a name ("Lucasfilm Ltd.|Lucasfilm") is resolved by
// exact name through TMDB's company search (ids TMDB renumbers are never trusted blind). TV arms that carry the studio's
// name (Warner Bros. Television, Sony Pictures Television …) are listed with their studio, so its page has its series.
// Facts were checked on 2026-12-12; the sources are in tests/unit/owners.test.ts next to each dated case.
//
// Pure and dependency-free (shared by the BFF, the web app and tests).

export type EntityKind = 'group' | 'studio' | 'label' | 'network' | 'service' | 'franchise';

export interface Ownership {
  /** the owning entity's id */
  id: string;
  /** first day it is in force (ISO yyyy-mm-dd); absent = always */
  from?: string;
  /** first day it is NO LONGER in force; absent = still */
  to?: string;
  /** part ownership (0..1); default 1 */
  share?: number;
}

export interface Entity {
  /** a brand tile's id (brands.ts) when the entity has a tile; otherwise its own id */
  id: string;
  name: string;
  kind: EntityKind;
  /** former and regional names (search, the weekly ownership check) */
  aka?: readonly string[];
  /** TMDB production companies (films and series), in the collections' "#id" / "Name|Alias" syntax */
  companies?: readonly string[];
  owners?: readonly Ownership[];
  /** the tile it is shown inside whatever its owner is (Edison, 21 Dec 2026: all anime sits under Crunchyroll) */
  shownIn?: string;
  /** a group's own service: where its studios sit ("Inside Disney+"); dated, as a group can change flagship */
  flagship?: readonly { id: string; from?: string; to?: string }[];
  /** the studio stopped making titles (its catalogue stays) */
  closed?: string;
  /** a service that became part of another service on this date */
  mergedInto?: { id: string; from: string };
}

// ISO dates of the changes the catalog knows about (each is a test case)
export const DATES = {
  disneyPixar: '2006-05-05',
  disneyMarvel: '2009-12-31',
  disneyLucasfilm: '2012-12-21',
  disneyFox: '2019-03-20',
  blueSkyClosed: '2021-04-10',
  amazonMgm: '2022-03-17',
  comcastDwa: '2016-08-22',
  sonyCrunchyroll: '2021-08-09',
  lionsgateStarz: '2016-12-08',
  starzSplit: '2025-05-06',
  paramountSkydance: '2025-08-07',
  skydanceWbd: '2026-10-06',
  nippontvGhibli: '2023-10-06',
  paramountMiramax: '2020-04-03',
} as const;

export const ENTITIES: readonly Entity[] = [
  // ---------- owner groups (never tiles) ----------
  { id: 'disney-co', name: 'The Walt Disney Company', kind: 'group', flagship: [{ id: 'disney' }] },
  { id: 'comcast', name: 'Comcast', kind: 'group' },
  { id: 'nbcuniversal', name: 'NBCUniversal', kind: 'group', owners: [{ id: 'comcast' }], flagship: [{ id: 'peacock' }] },
  { id: 'skydance', name: 'Skydance Corporation', kind: 'group', aka: ['Paramount Skydance', 'Skydance Media'] },
  { id: 'paramount-co', name: 'Paramount', kind: 'group', aka: ['Paramount Global', 'ViacomCBS'], owners: [{ id: 'skydance', from: DATES.paramountSkydance }], flagship: [{ id: 'paramount' }] },
  { id: 'wbd', name: 'Warner Bros. Discovery', kind: 'group', aka: ['WarnerMedia', 'Time Warner'], owners: [{ id: 'skydance', from: DATES.skydanceWbd }], flagship: [{ id: 'max' }] },
  { id: 'amazon', name: 'Amazon', kind: 'group', flagship: [{ id: 'prime' }] },
  { id: 'apple', name: 'Apple', kind: 'group', flagship: [{ id: 'appletv' }] },
  { id: 'netflix-co', name: 'Netflix, Inc.', kind: 'group', flagship: [{ id: 'netflix' }] },
  { id: 'sony-group', name: 'Sony Group', kind: 'group' },
  { id: '21cf', name: '21st Century Fox', kind: 'group', aka: ['News Corporation'], closed: DATES.disneyFox },
  { id: 'nippon-tv', name: 'Nippon TV', kind: 'group', aka: ['Nippon Television Holdings'] },
  { id: 'amc-networks', name: 'AMC Networks', kind: 'group' },
  { id: 'starz-ent', name: 'Starz Entertainment', kind: 'group' },
  { id: 'bein', name: 'beIN Media Group', kind: 'group' },

  // ---------- streaming services (always tiles) ----------
  { id: 'disney', name: 'Disney+', kind: 'service', owners: [{ id: 'disney-co' }] },
  { id: 'hulu', name: 'Hulu', kind: 'service', owners: [{ id: 'disney-co' }] },
  { id: 'max', name: 'HBO Max', kind: 'service', aka: ['Max', 'HBO Now'], owners: [{ id: 'wbd' }] },
  { id: 'paramount', name: 'Paramount+', kind: 'service', aka: ['CBS All Access'], owners: [{ id: 'paramount-co' }] },
  { id: 'peacock', name: 'Peacock', kind: 'service', owners: [{ id: 'nbcuniversal' }] },
  { id: 'prime', name: 'Prime Video', kind: 'service', owners: [{ id: 'amazon' }] },
  { id: 'appletv', name: 'Apple TV', kind: 'service', aka: ['Apple TV+'], owners: [{ id: 'apple' }] },
  { id: 'netflix', name: 'Netflix', kind: 'service', owners: [{ id: 'netflix-co' }] },
  { id: 'crunchyroll', name: 'Crunchyroll', kind: 'service', owners: [{ id: 'sony', from: DATES.sonyCrunchyroll }] },

  // ---------- Disney ----------
  { id: 'pixar', name: 'Pixar', kind: 'studio', companies: ['#3', 'Pixar|Pixar Animation Studios'], owners: [{ id: 'disney-co', from: DATES.disneyPixar }] },
  { id: 'disneyanim', name: 'Walt Disney Animation Studios', kind: 'studio', aka: ['Walt Disney Feature Animation'], companies: ['#6125', 'Walt Disney Animation Studios', 'Walt Disney Feature Animation'], owners: [{ id: 'disney-co' }] },
  // Marvel Television made the Netflix / ABC / Hulu series (Daredevil, Agents of S.H.I.E.L.D., Runaways): missing from the tile until 15 Dec 2026
  { id: 'marvel', name: 'Marvel Studios', kind: 'franchise', companies: ['#420', 'Marvel Studios', 'Marvel Television', 'Marvel Animation'], owners: [{ id: 'disney-co', from: DATES.disneyMarvel }] },
  { id: 'lucasfilm', name: 'Lucasfilm', kind: 'studio', companies: ['Lucasfilm Ltd.|Lucasfilm'], owners: [{ id: 'disney-co', from: DATES.disneyLucasfilm }] },
  { id: 'starwars', name: 'Star Wars', kind: 'franchise', owners: [{ id: 'lucasfilm' }] },
  { id: 'natgeo', name: 'National Geographic', aka: ['National Geographic Documentary Films', 'National Geographic Studios', 'National Geographic Channel'], kind: 'studio', companies: ['#7521', '#189457'], owners: [{ id: 'disney-co', from: DATES.disneyFox, share: 0.73 }, { id: '21cf', to: DATES.disneyFox, share: 0.73 }] },
  // Company ids are PINNED (#id) for the big studios (19 Dec 2026 live audit): TMDB holds several companies with the same name (an empty
  // "TriStar Pictures" 300397 beside the real 559, a UK "MGM Television" beside the US 2230, the old "20th Television" 21659 beside the current
  // 236166) and a name lookup takes the first one; "Paramount" and "Warner Bros." even matched Paramount+ UK and Warner Bros. India by prefix.
  // Fox: 20th Century Studios, 20th Century Fox, 20th Century Fox Television (The Simpsons, The X-Files), 20th Television (since the ABC
  // Signature merge: Grey's Anatomy), 20th Century Animation. Sony: Columbia, TriStar, Screen Gems, Sony Pictures Television. MGM: MGM,
  // United Artists (Rocky, Bond), MGM Television (Wednesday, Fargo). Lionsgate: Lionsgate, Summit, Lionsgate Television (Mad Men).
  { id: 'fox', name: '20th Century Studios', kind: 'studio', aka: ['20th Century Fox', 'Twentieth Century Fox', '20th Century Studios', 'Twentieth Century Fox Film Corporation', '20th Television', '20th Century Fox Television', '20th Century Animation'], companies: ['#127928', '#25', '#1556', '#236166', '#141821'], owners: [{ id: '21cf', to: DATES.disneyFox }, { id: 'disney-co', from: DATES.disneyFox }] },
  { id: 'searchlight', name: 'Searchlight Pictures', kind: 'studio', aka: ['Fox Searchlight Pictures'], companies: ['#43', 'Searchlight Pictures', 'Fox Searchlight Pictures'], owners: [{ id: '21cf', to: DATES.disneyFox }, { id: 'disney-co', from: DATES.disneyFox }] },
  { id: 'fx', name: 'FX', kind: 'network', aka: ['FX Networks'], owners: [{ id: '21cf', to: DATES.disneyFox }, { id: 'disney-co', from: DATES.disneyFox }] },
  { id: 'bluesky', name: 'Blue Sky Studios', kind: 'studio', companies: ['#9383', 'Blue Sky Studios'], owners: [{ id: 'fox', to: DATES.disneyFox }, { id: 'disney-co', from: DATES.disneyFox }], closed: DATES.blueSkyClosed },

  // ---------- Warner Bros. Discovery (Skydance since 2026-10-06) ----------
  { id: 'warner', name: 'Warner Bros.', kind: 'studio', aka: ['Warner Bros. Pictures', 'Warner Bros. Entertainment', 'Warner Bros.', 'Warner Bros. Animation', 'Warner Bros. Television'], companies: ['#174', '#2785', '#1957'], owners: [{ id: 'wbd' }] },
  // DC's own labels (DC Films, DC Comics, DC Entertainment, DC Studios since 2022): films AND series (Superman 2025, Arrow, Smallville,
  // The Penguin), at the studio floors. Before 15 Dec 2026 the tile read three film labels at 500 votes and series by four keywords only.
  { id: 'dc', name: 'DC Studios', kind: 'franchise', aka: ['DC Films', 'DC Entertainment'], companies: ['#128064', '#429', '#9993', '#184898', 'DC Studios'], owners: [{ id: 'warner' }] },
  { id: 'newline', name: 'New Line Cinema', kind: 'studio', companies: ['#12', 'New Line Cinema'], owners: [{ id: 'warner' }] },
  { id: 'castlerock', name: 'Castle Rock Entertainment', kind: 'studio', companies: ['#97', 'Castle Rock Entertainment'], owners: [{ id: 'warner' }] },
  { id: 'hbo', name: 'HBO', kind: 'network', owners: [{ id: 'wbd' }] },
  { id: 'adultswim', name: 'Adult Swim', kind: 'network', owners: [{ id: 'wbd' }] },
  { id: 'cartoonnetwork', name: 'Cartoon Network', kind: 'network', owners: [{ id: 'wbd' }] },

  // ---------- Paramount (Skydance since 2025-08-07) ----------
  { id: 'paramountpics', name: 'Paramount Pictures', aka: ['Paramount Television Studios', 'Paramount Animation'], kind: 'studio', companies: ['#4', '#228633', '#270146', '#24955'], owners: [{ id: 'paramount-co' }] },
  { id: 'nickelodeon', name: 'Nickelodeon', kind: 'network', owners: [{ id: 'paramount-co' }] },
  { id: 'showtime', name: 'Showtime', kind: 'network', owners: [{ id: 'paramount-co' }] },
  // majority beIN; Paramount's 49% stake never puts it inside Paramount+
  { id: 'miramax', name: 'Miramax', kind: 'studio', aka: ['Miramax Films'], companies: ['#14', 'Miramax', 'Miramax Films'], owners: [{ id: 'bein', share: 0.51 }, { id: 'paramount-co', from: DATES.paramountMiramax, share: 0.49 }] },

  // ---------- NBCUniversal ----------
  { id: 'universal', name: 'Universal Pictures', kind: 'studio', aka: ['Universal'], companies: ['#33', 'Universal Pictures', 'Universal Animation Studios', 'Universal Television'], owners: [{ id: 'nbcuniversal' }] },
  { id: 'focus', name: 'Focus Features', kind: 'studio', companies: ['#10146', 'Focus Features'], owners: [{ id: 'universal' }] },
  { id: 'illumination', name: 'Illumination', kind: 'studio', aka: ['Illumination Entertainment'], companies: ['#6704', 'Illumination', 'Illumination Entertainment'], owners: [{ id: 'universal' }] },
  { id: 'dreamworks', name: 'DreamWorks Animation', kind: 'studio', companies: ['#521', 'DreamWorks Animation'], owners: [{ id: 'universal', from: DATES.comcastDwa }] },

  // ---------- Amazon ----------
  { id: 'mgm', name: 'MGM', kind: 'studio', aka: ['Metro-Goldwyn-Mayer', 'Metro-Goldwyn-Mayer Pictures', 'United Artists', 'MGM Television'], companies: ['#21', '#60', '#2230'], owners: [{ id: 'amazon', from: DATES.amazonMgm }] },

  // ---------- Sony ----------
  { id: 'sony', name: 'Sony Pictures', kind: 'studio', aka: ['Columbia Pictures', 'Sony Pictures Entertainment', 'TriStar Pictures', 'Screen Gems', 'Sony Pictures Television Studios', 'Sony Pictures Television'], companies: ['#5', '#559', '#3287', '#11073'], owners: [{ id: 'sony-group' }] },
  { id: 'sonyanimation', name: 'Sony Pictures Animation', kind: 'studio', companies: ['#2251', 'Sony Pictures Animation'], owners: [{ id: 'sony' }] },

  // ---------- independents ----------
  { id: 'lionsgate', name: 'Lionsgate', kind: 'studio', aka: ['Lions Gate Films', 'Summit Entertainment', 'Lionsgate Television'], companies: ['#1632', '#491', '#28523'] },
  { id: 'starz', name: 'Starz', kind: 'network', owners: [{ id: 'lionsgate', from: DATES.lionsgateStarz, to: DATES.starzSplit }, { id: 'starz-ent', from: DATES.starzSplit }] },
  { id: 'amc', name: 'AMC', kind: 'network', owners: [{ id: 'amc-networks' }] },
  { id: 'bbc', name: 'BBC', kind: 'network' },
  { id: 'a24', name: 'A24', kind: 'studio', companies: ['#41077', 'A24'] },
  { id: 'neon', name: 'NEON', kind: 'studio', companies: ['#90733|NEON|Neon'] },
  { id: 'blumhouse', name: 'Blumhouse', kind: 'studio', companies: ['Blumhouse Productions|Blumhouse'] },
  // Universal holds a minority stake: its own tile, never inside Peacock
  { id: 'amblin', name: 'Amblin Entertainment', kind: 'studio', companies: ['#56', 'Amblin Entertainment', 'Amblin Pictures'] },
  { id: 'legendary', name: 'Legendary', kind: 'studio', aka: ['Legendary Pictures', 'Legendary Entertainment'], companies: ['#923', 'Legendary Pictures', 'Legendary Entertainment'] },
  { id: 'laika', name: 'Laika', kind: 'studio', companies: ['#11537', 'Laika'] },
  { id: 'aardman', name: 'Aardman', kind: 'studio', aka: ['Aardman Animations'], companies: ['#297', 'Aardman Animations', 'Aardman'] },
  { id: 'toho', name: 'Toho', kind: 'studio', aka: ['Toho Co., Ltd.', 'Toho Company'], companies: ['#882', 'Toho', 'Toho Company', 'Toho Co., Ltd.'] },
  { id: 'ghibli', name: 'Studio Ghibli', kind: 'studio', companies: ['#10342', 'Studio Ghibli'], shownIn: 'crunchyroll', owners: [{ id: 'nippon-tv', from: DATES.nippontvGhibli }] },
];

const BY_ID = new Map(ENTITIES.map((e) => [e.id, e]));
export const entityById = (id: string): Entity | undefined => BY_ID.get(id);

/** ISO day of a date (UTC) */
export const isoDay = (at: Date | string): string => (typeof at === 'string' ? at.slice(0, 10) : at.toISOString().slice(0, 10));

const inForce = (x: { from?: string; to?: string }, day: string): boolean => (!x.from || x.from <= day) && (!x.to || day < x.to);

/** the controlling owner on that day: the biggest share in force (a 49% holder with a 51% holder beside it is not the owner); none = independent */
export function ownerAt(id: string, at: Date | string): string | undefined {
  const day = isoDay(at);
  const live = (entityById(id)?.owners ?? []).filter((o) => inForce(o, day));
  if (!live.length) return undefined;
  const best = live.reduce((a, b) => ((b.share ?? 1) > (a.share ?? 1) ? b : a));
  // a minority stake with no one else listed is still not control
  return (best.share ?? 1) >= 0.5 ? best.id : undefined;
}

/** owner chain upwards (nearest first), loop-safe */
export function ownersUp(id: string, at: Date | string): string[] {
  const out: string[] = [];
  let cur = ownerAt(id, at);
  while (cur && !out.includes(cur) && cur !== id) {
    out.push(cur);
    cur = ownerAt(cur, at);
  }
  return out;
}

const flagshipAt = (e: Entity, day: string): string | undefined => e.flagship?.find((f) => inForce(f, day))?.id;

/** the service a service has merged into on that day (followed through several merges) */
export function serviceHome(id: string, at: Date | string): string {
  const day = isoDay(at);
  let cur = id;
  for (let i = 0; i < 8; i++) {
    const m = entityById(cur)?.mergedInto;
    if (!m || m.from > day) break;
    cur = m.id;
  }
  return cur;
}

/**
 * The tile an entity sits inside on that day ("Pixar is inside Disney+"), or undefined when it stands on the shelf by itself.
 * Walk up the owners: the first one that is a tile, or a group with a flagship service, is the home. A service is never inside
 * anything unless it merged into another service. `isTile` says which ids have a tile (brands.ts).
 */
export function homeTile(id: string, at: Date | string, isTile: (id: string) => boolean): string | undefined {
  const e = entityById(id);
  if (!e) return undefined;
  if (e.kind === 'service') {
    const h = serviceHome(id, at);
    return h !== id && isTile(h) ? h : undefined;
  }
  if (e.shownIn && isTile(e.shownIn)) return serviceHome(e.shownIn, at);
  const day = isoDay(at);
  for (const o of ownersUp(id, at)) {
    if (isTile(o)) return serviceHome(o, at);
    const f = flagshipAt(entityById(o)!, day);
    if (f && isTile(f)) return serviceHome(f, at);
  }
  return undefined;
}

/** every entity owned on that day, directly or further down (nearest first), loop-safe */
export function ownedBy(id: string, at: Date | string): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of ENTITIES) if (e.id !== id && !out.includes(e.id) && ownerAt(e.id, at) === cur) {
      out.push(e.id);
      queue.push(e.id);
    }
  }
  return out;
}

/**
 * The TMDB companies whose titles belong on this entity's page on that day: its own and those of everything it owns
 * (Warner Bros. = Warner + New Line + Castle Rock …). A company that is sold takes its back catalogue with it.
 */
export function companiesOf(id: string, at: Date | string): string[] {
  const ids = [id, ...ownedBy(id, at)];
  const out: string[] = [];
  for (const x of ids) for (const c of entityById(x)?.companies ?? []) if (!out.includes(c)) out.push(c);
  return out;
}

/** checks run by tests: known owners, no loops, dates in order, one controlling owner at every change date, flagships are services */
export function validateOwners(): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const days = new Set<string>(['2000-01-01', isoDay(new Date())]);
  for (const e of ENTITIES) {
    if (seen.has(e.id)) errs.push(`duplicate entity ${e.id}`);
    seen.add(e.id);
    for (const o of e.owners ?? []) {
      if (!BY_ID.has(o.id)) errs.push(`${e.id}: unknown owner ${o.id}`);
      if (o.id === e.id) errs.push(`${e.id}: owns itself`);
      for (const d of [o.from, o.to]) if (d !== undefined && !iso.test(d)) errs.push(`${e.id}: bad date ${d}`);
      if (o.from && o.to && o.from >= o.to) errs.push(`${e.id}: ownership by ${o.id} ends before it starts`);
      if (o.share !== undefined && !(o.share > 0 && o.share <= 1)) errs.push(`${e.id}: bad share ${o.share}`);
      if (o.from) days.add(o.from);
      if (o.to) days.add(o.to);
    }
    if (e.shownIn && entityById(e.shownIn)?.kind !== 'service') errs.push(`${e.id}: shown in ${e.shownIn}, not a service`);
    for (const f of e.flagship ?? []) if (entityById(f.id)?.kind !== 'service') errs.push(`${e.id}: flagship ${f.id} is not a service`);
    if (e.flagship && e.kind !== 'group') errs.push(`${e.id}: only a group has a flagship`);
    if (e.kind === 'group' && e.companies?.length) errs.push(`${e.id}: a group lists no companies of its own (its studios do)`);
    if (e.mergedInto && entityById(e.mergedInto.id)?.kind !== 'service') errs.push(`${e.id}: merged into ${e.mergedInto.id}, not a service`);
    if (e.mergedInto && e.kind !== 'service') errs.push(`${e.id}: only a service merges into a service`);
  }
  for (const day of days) for (const e of ENTITIES) {
    // two owners in force with the same biggest share: nobody can say whose tile it sits in
    const live = (e.owners ?? []).filter((o) => inForce(o, day));
    const top = Math.max(0, ...live.map((o) => o.share ?? 1));
    if (live.filter((o) => (o.share ?? 1) === top).length > 1) errs.push(`${e.id}: two controlling owners on ${day}`);
    const chain = ownersUp(e.id, day);
    const last = chain[chain.length - 1];
    if (last && ownerAt(last, day) && chain.includes(ownerAt(last, day)!)) errs.push(`${e.id}: ownership loop on ${day}`);
  }
  return errs;
}
