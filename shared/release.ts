// Is an episode out yet? TMDB / Jellyfin give a calendar date (YYYY-MM-DD, no time); an episode counts as out from the
// start of that day in the viewer's own calendar. No date at all = treated as out (older shows often lack it).

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** the calendar date part of an ISO string ("2026-11-12T00:00:00Z" → "2026-11-12"), or undefined */
export const airDay = (airDate?: string): string | undefined => /^\d{4}-\d{2}-\d{2}/.exec(airDate ?? '')?.[0];

export function isOut(airDate: string | undefined, now: Date = new Date()): boolean {
  const day = airDay(airDate);
  return !day || day <= dayKey(now);
}

/** "today", "tomorrow", "Nov 12" (or "Nov 12, 2027" when it is not this year); '' when it is already out */
export function outLabel(airDate: string | undefined, now: Date = new Date()): string {
  const day = airDay(airDate);
  if (!day || isOut(airDate, now)) return '';
  const [y, m, d] = day.split('-').map(Number);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (day === dayKey(tomorrow)) return 'tomorrow';
  return `${MONTHS[m - 1]} ${d}${y === now.getFullYear() ? '' : `, ${y}`}`;
}
