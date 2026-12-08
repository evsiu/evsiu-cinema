// Venue coordinates for the weather lookup (server/src/sports/data/venues.json). A venue is matched by ESPN id, then by name, then by league + city when
// that city has exactly one venue in the league. Only open-air venues get weather: domes and retractable roofs never do (the roof state is not known).
// Entries marked needsReview were entered by hand and are approximate; they are still used (a few hundred metres do not change a forecast).
import data from './data/venues.json';

export interface VenueRec { league: string; espnId?: string; mlbId?: number; name: string; city?: string; state?: string; lat: number; lon: number; roof: 'open' | 'retractable' | 'dome'; needsReview: boolean; note?: string }
const ALL = (data as { venues: VenueRec[] }).venues;

const norm = (s: string | undefined): string => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const byName = new Map<string, VenueRec[]>();
for (const v of ALL) { const k = norm(v.name); (byName.get(k) ?? byName.set(k, []).get(k)!).push(v); }

export const venueCount = (): number => ALL.length;
export const venuesNeedingReview = (): VenueRec[] => ALL.filter((v) => v.needsReview);

export function resolveVenue(league: string, v: { name?: string; city?: string; espnId?: string }): VenueRec | undefined {
  if (v.espnId) { const hit = ALL.find((x) => x.league === league && x.espnId === String(v.espnId)); if (hit) return hit; }
  const named = byName.get(norm(v.name));
  if (named) return named.find((x) => x.league === league) ?? (league === 'mlb' || league === 'nfl' ? undefined : named[0]);
  if (v.city) {
    const inCity = ALL.filter((x) => x.league === league && norm(x.city) === norm(v.city));
    if (inCity.length === 1) return inCity[0];
  }
  return undefined;
}

/** weather is looked up only for an open-air venue that ESPN does not mark indoor */
export function wantsWeather(rec: VenueRec | undefined, espnIndoor: boolean | undefined): rec is VenueRec {
  return !!rec && rec.roof === 'open' && espnIndoor !== true;
}
