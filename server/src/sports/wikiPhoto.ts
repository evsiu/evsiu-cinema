// Soccer player photos from Wikimedia Commons (sports audit, Dec 2026). ESPN has no photo for most soccer players (EPL 2 of 12, La Liga 0 of 9
// in the 7 Dec check), so the player page falls back to the photo Wikidata lists for the player, under strict rules so it is never the
// wrong person or a photo we may not use:
// - the name search must give exactly one Wikidata person who is an association football player (P106 = Q937857) with a picture (P18) and
//   a current club (a P54 statement with no end date) whose English label matches the club ESPN lists for the player;
// - the Commons file must carry a free licence (CC BY, CC BY-SA, CC0 or public domain), and the credit (author + licence) is shown with it;
// - anything else (no match, two matches, a former club, another licence, a failed call) means no photo: the page keeps its initials badge.
// Results (found or not) are kept for a week, so a player costs one lookup a week.
import { SwrCache } from '../../../shared/swr';

export interface WikiPhoto { thumb: string; credit: string; license: string; file: string; qid: string }
import type { J } from './json-read';

const UA = 'evsiu-media/1.0 (private home media app; sports player photos)';
const FOOTBALLER = 'Q937857';
/** the Commons image hosts (thumbnails moved from upload. to thumb. in 2026) */
export const WIKI_IMG = /^https:\/\/(upload|thumb)\.wikimedia\.org\//;
const FREE = /^(CC BY(-SA)? \d(\.\d)?|CC0|Public domain|PD)/i;

/** a club or person name reduced for comparison: accents, punctuation and club suffixes ("FC", "CF", "AFC", "SSC" …) dropped */
export const normName = (s: string): string =>
  s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\b(fc|afc|cf|sc|ac|as|ssc|ss|sv|vfl|vfb|tsg|rc|ogc|losc|club|de|futbol|football|calcio|the|1\.)\b/g, ' ').replace(/[^a-z0-9]+/g, '');
/** ESPN's club name vs a Wikidata club label: equal once reduced, or one contains the other when both are long enough to be unambiguous */
export function sameClub(espn: string, label: string): boolean {
  const a = normName(espn), b = normName(label);
  if (!a || !b) return false;
  if (a === b) return true;
  return Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a));
}
const stripHtml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim();

export class WikiPhotos {
  private cache = new SwrCache();
  private queue: Promise<unknown> = Promise.resolve();
  private pausedUntil = 0;
  constructor(private f: typeof fetch, private ttlMs = 7 * 24 * 3600_000, private gapMs = 1500, private now: () => number = Date.now) {}

  /** Wikimedia answers bursts with 429 (seen on 7 Dec: the fourth quick call in a row): one call at a time, `gapMs` apart, and after a 429
   *  no call at all for 10 minutes. A failed lookup is not remembered, so the next page view tries again. */
  private json(url: string): Promise<J> {
    const run = async (): Promise<J> => {
      if (this.now() < this.pausedUntil) throw new Error('wikimedia paused');
      const r = await this.f(url, { signal: AbortSignal.timeout(8000), headers: { 'user-agent': UA, accept: 'application/json' } });
      if (r.status === 429) this.pausedUntil = this.now() + 10 * 60_000;
      if (!r.ok) throw new Error(`wikimedia ${r.status}`);
      return (await r.json()) as J;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined).then(() => (this.gapMs ? new Promise((z) => setTimeout(z, this.gapMs)) : undefined));
    return p;
  }

  /** the photo for a player at a club, or undefined (see the rules at the top) */
  find(name: string, club: string | undefined): Promise<WikiPhoto | undefined> {
    if (!name || !club) return Promise.resolve(undefined);
    // a failed call is not remembered (only a real answer, photo or none, is kept for the week)
    return this.cache.get(`wp:${normName(name)}:${normName(club)}`, this.ttlMs, () => this.lookup(name, club)).catch(() => undefined);
  }

  private async lookup(name: string, club: string): Promise<WikiPhoto | undefined> {
    const s = await this.json(`https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&uselang=en&type=item&limit=7&search=${encodeURIComponent(name)}`);
    const ids = ((s.search ?? []) as J[]).map((x) => String(x.id)).filter((x) => /^Q\d+$/.test(x));
    if (!ids.length) return undefined;
    const e = await this.json(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=claims&ids=${ids.join('|')}`);
    const val = (c: J) => c?.mainsnak?.datavalue?.value;
    const people = ids.map((id) => ({ id, claims: (e.entities?.[id]?.claims ?? {}) as Record<string, J[]> }))
      .filter((p) => (p.claims.P106 ?? []).some((c) => val(c)?.id === FOOTBALLER) && (p.claims.P18 ?? []).length > 0)
      .map((p) => ({ ...p, clubs: (p.claims.P54 ?? []).filter((c) => c.rank !== 'deprecated' && !c.qualifiers?.P582).map((c) => String(val(c)?.id ?? '')).filter((x) => /^Q\d+$/.test(x)) }))
      .filter((p) => p.clubs.length > 0);
    if (!people.length) return undefined;
    const clubIds = [...new Set(people.flatMap((p) => p.clubs))].slice(0, 50);
    const cl = await this.json(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels|aliases&languages=en&ids=${clubIds.join('|')}`);
    const names = (q: string): string[] => { const x = cl.entities?.[q] ?? {}; return [x.labels?.en?.value, ...((x.aliases?.en ?? []) as J[]).map((a) => a.value)].filter((v): v is string => typeof v === 'string'); };
    const hits = people.filter((p) => p.clubs.some((q) => names(q).some((n) => sameClub(club, n))));
    if (hits.length !== 1) return undefined; // none, or two people of that name at that club: no guessing
    const p = hits[0]!;
    const file = String(val(p.claims.P18![0]!) ?? '');
    if (!file) return undefined;
    const c = await this.json(`https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=640&titles=${encodeURIComponent(`File:${file}`)}`);
    const page = Object.values((c.query?.pages ?? {}) as Record<string, J>)[0];
    const ii = page?.imageinfo?.[0];
    const md = ii?.extmetadata ?? {};
    const license = stripHtml(String(md.LicenseShortName?.value ?? ''));
    const artist = stripHtml(String(md.Artist?.value ?? ''));
    const thumb = String(ii?.thumburl ?? '');
    if (!FREE.test(license) || !WIKI_IMG.test(thumb)) return undefined;
    return { thumb, license, file, qid: p.id, credit: `Photo: ${artist ? `${artist.slice(0, 80)}, ` : ''}${license}, Wikimedia Commons` };
  }
}
