// The calendar behind the seasonal collections. Fixed holidays are MM-DD windows (collections.ts); this file computes the
// ones that move every year, for ANY year (no table to run out): Easter (Gregorian computus), the weekday-of-month holidays
// (Thanksgiving, Mother's / Father's Day, Memorial / Labor Day, MLK Day, Super Bowl Sunday), the Hebrew calendar (Hanukkah,
// Passover), the tabular Islamic calendar (Ramadan → Eid al-Fitr, Eid al-Adha), and the lunar ones (Lunar New Year, Diwali, Holi) from the mean new
// moon. The lunar / Islamic dates can be a day off the observed ones, so every window carries a margin around the event.
// The quadrennial events (Olympics, World Cup) follow their official host-year schedule.
//
// A day is a number of days since 1970-01-01 (the America/Phoenix calendar day, which is what `localDay` returns).

export type EventId =
  | 'easter' | 'passover' | 'thanksgiving' | 'mothers-day' | 'fathers-day' | 'memorial-day' | 'labor-day' | 'mlk-day' | 'super-bowl'
  | 'lunar-new-year' | 'diwali' | 'hanukkah' | 'ramadan' | 'eid-al-adha' | 'holi' | 'olympics' | 'world-cup' | 'black-friday';

export const EVENT_IDS: readonly EventId[] = [
  'easter', 'passover', 'thanksgiving', 'mothers-day', 'fathers-day', 'memorial-day', 'labor-day', 'mlk-day', 'super-bowl',
  'lunar-new-year', 'diwali', 'hanukkah', 'ramadan', 'eid-al-adha', 'holi', 'olympics', 'world-cup', 'black-friday',
];

/** days since 1970-01-01 of a calendar date */
export const dayNum = (y: number, m: number, d: number): number => Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
export const fromDayNum = (n: number): { y: number; m: number; d: number } => {
  const t = new Date(n * 86_400_000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

/** n-th (1-based) weekday (0 = Sunday) of a month; n = -1 is the last one */
export function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) {
    const first = dayNum(y, m, 1);
    const dow = (new Date(first * 86_400_000).getUTCDay() + 7) % 7;
    return first + ((weekday - dow + 7) % 7) + (n - 1) * 7;
  }
  const last = dayNum(y, m + 1, 1) - 1;
  const dow = new Date(last * 86_400_000).getUTCDay();
  return last - ((dow - weekday + 7) % 7);
}

/** Western Easter Sunday (anonymous Gregorian algorithm) */
export function easter(y: number): number {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dayNum(y, month, day);
}

// ---------- Hebrew calendar (Dershowitz & Reingold) ----------
const hebElapsed = (year: number): number => {
  const months = Math.floor((235 * year - 234) / 19);
  const parts = 12084 + 13753 * months;
  let day = 29 * months + Math.floor(parts / 25920);
  if ((3 * (day + 1)) % 7 < 3) day += 1;
  return day;
};
const hebDelay = (year: number): number => {
  const a = hebElapsed(year - 1);
  const b = hebElapsed(year);
  const c = hebElapsed(year + 1);
  return c - b === 356 ? 2 : b - a === 382 ? 1 : 0;
};
/** 1 Tishri of a Hebrew year, as a day number (RD 1 = 0001-01-01 Gregorian; RD 719163 = 1970-01-01) */
const hebNewYear = (year: number): number => -1_373_427 + hebElapsed(year) + hebDelay(year) - 719_163;
const hebLeap = (year: number): boolean => (7 * year + 1) % 19 < 7;
/** 25 Kislev (first day of Hanukkah) of the Hebrew year that starts in Gregorian year `y` */
export function hanukkah(y: number): number {
  const hy = y + 3761;
  const len = hebNewYear(hy + 1) - hebNewYear(hy);
  const heshvan = len % 10 === 5 ? 30 : 29;
  return hebNewYear(hy) + 30 + heshvan + 24;
}
/** 15 Nisan (first day of Passover) in Gregorian year `y` */
export function passover(y: number): number {
  const hy = y + 3760;
  const len = hebNewYear(hy + 1) - hebNewYear(hy);
  const heshvan = len % 10 === 5 ? 30 : 29;
  const kislev = len % 10 === 3 ? 29 : 30;
  return hebNewYear(hy) + 30 + heshvan + kislev + 29 + 30 + (hebLeap(hy) ? 59 : 29) + 14;
}

// ---------- tabular Islamic calendar ----------
/** day number of 1 Ramadan (month 9) of Hijri year `hy` */
const ramadan1 = (hy: number): number => {
  const jd = 1 + Math.ceil(29.5 * 8) + (hy - 1) * 354 + Math.floor((3 + 11 * hy) / 30) + 1_948_439.5 - 1;
  return Math.floor(jd - 2_440_587.5 + 0.5);
};
/** 1 Shawwal (Eid al-Fitr) of Hijri year `hy` = 1 Ramadan + 29 or 30 days */
const eid1 = (hy: number): number => {
  const jd = 1 + Math.ceil(29.5 * 9) + (hy - 1) * 354 + Math.floor((3 + 11 * hy) / 30) + 1_948_439.5 - 1;
  return Math.floor(jd - 2_440_587.5 + 0.5);
};

/** Eid al-Adha = 10 Dhu al-Hijjah (month 12) of Hijri year `hy` (tabular calendar, so it can be a day off the observed date) */
const eidAdha = (hy: number): number => {
  const jd = 10 + Math.ceil(29.5 * 11) + (hy - 1) * 354 + Math.floor((3 + 11 * hy) / 30) + 1_948_439.5 - 1;
  return Math.floor(jd - 2_440_587.5 + 0.5);
};

// ---------- mean new moons ----------
/** the day (Phoenix, UTC−7) of the k-th mean new moon after 2000-01-06 */
const newMoonDay = (k: number, utcOffsetH = -7): number => {
  const jde = 2_451_550.09766 + 29.530588861 * k;
  return Math.floor(jde - 2_440_587.5 + utcOffsetH / 24);
};
const kNear = (day: number): number => Math.round((day - newMoonDay(0)) / 29.530588861);
/** all mean new moons whose day falls in [a, b] */
function newMoonsBetween(a: number, b: number, utcOffsetH = -7): number[] {
  const out: number[] = [];
  for (let k = kNear(a) - 2; k <= kNear(b) + 2; k++) {
    const d = newMoonDay(k, utcOffsetH);
    if (d >= a && d <= b) out.push(d);
  }
  return out;
}
/** published dates [month, day] (the festival follows the observed moon, so the mean-moon computation below is only the fallback for years not listed) */
const LNY_EXACT: Record<number, [number, number]> = { 2025: [1, 29], 2026: [2, 17], 2027: [2, 6], 2028: [1, 26], 2029: [2, 13], 2030: [2, 3] };
const DIWALI_EXACT: Record<number, [number, number]> = { 2025: [10, 20], 2026: [11, 8], 2027: [10, 29], 2028: [10, 17], 2029: [11, 5], 2030: [10, 26] };
/** Lunar New Year: the second new moon after the winter solstice (~21 Dec) */
export function lunarNewYear(y: number): number {
  if (LNY_EXACT[y]) return dayNum(y, LNY_EXACT[y]![0], LNY_EXACT[y]![1]); // published dates; the mean-moon rule below is a day off in some years (2028)
  // (the date in China, UTC+8, is what the festival follows)
  return newMoonsBetween(dayNum(y - 1, 12, 22), dayNum(y, 3, 1), 8)[1]!;
}
/** Diwali: the new moon of late October / early November (Kartik amavasya) */
export function diwali(y: number): number {
  if (DIWALI_EXACT[y]) return dayNum(y, DIWALI_EXACT[y]![0], DIWALI_EXACT[y]![1]); // published Lakshmi Puja dates; the mean-moon rule below was a day late in 2026 (it said 9 Nov, the day is Sunday 8 Nov)
  return newMoonsBetween(dayNum(y, 10, 17), dayNum(y, 11, 16))[0]!;
}

/** Holi (Rangwali Holi): the day after the Phalguna full moon, i.e. the first full moon on or after 26 Feb. Holika Dahan is the evening before.
 *  Returns the day of the full moon; the festival is [full moon, full moon + 1]. (Mean full moon, so it can be a day off.) */
export function holiFullMoon(y: number): number {
  const full = (k: number, off = -7): number => Math.floor(2_451_550.09766 + 29.530588861 * (k + 0.5) - 2_440_587.5 + off / 24);
  let k = kNear(dayNum(y, 2, 1)) - 2;
  while (full(k) < dayNum(y, 2, 26)) k++;
  return full(k);
}
/** Eid al-Adha in Gregorian year `y` (it moves ~11 days earlier each year, so it can occur twice in a year only in theory) */
export function eidAlAdha(y: number): number[] {
  const hy0 = Math.floor(((y - 622) * 33) / 32);
  const out: number[] = [];
  for (const hy of [hy0 - 1, hy0, hy0 + 1, hy0 + 2]) {
    const n = eidAdha(hy);
    if (fromDayNum(n).y === y) out.push(n);
  }
  return out;
}

// ---------- quadrennial events (host-year schedules) ----------
const OLYMPICS: Record<number, [number, number]> = {
  2026: [dayNum(2026, 2, 6), dayNum(2026, 2, 22)], 2028: [dayNum(2028, 7, 14), dayNum(2028, 7, 30)],
  2030: [dayNum(2030, 2, 1), dayNum(2030, 2, 17)], 2032: [dayNum(2032, 7, 23), dayNum(2032, 8, 8)],
  2034: [dayNum(2034, 2, 10), dayNum(2034, 2, 26)], 2036: [dayNum(2036, 7, 17), dayNum(2036, 8, 2)],
  2038: [dayNum(2038, 2, 5), dayNum(2038, 2, 21)], 2040: [dayNum(2040, 7, 24), dayNum(2040, 8, 9)],
};
const WORLD_CUP: Record<number, [number, number]> = {
  2026: [dayNum(2026, 6, 11), dayNum(2026, 7, 19)], 2030: [dayNum(2030, 6, 8), dayNum(2030, 7, 21)],
  2034: [dayNum(2034, 6, 12), dayNum(2034, 7, 20)], 2038: [dayNum(2038, 6, 11), dayNum(2038, 7, 19)],
};

// past the last published schedule the events still come round (nothing here may go stale): the Summer Games in years divisible by
// 4 (a Friday in late July, 17 days), the Winter Games two years later (a Friday in early February, 17 days), the World Cup in the
// Winter Games' years (a Thursday in mid-June to a Sunday five and a half weeks later). Real dates replace these as they are announced.
const LAST_OLYMPICS = Math.max(...Object.keys(OLYMPICS).map(Number));
const LAST_WORLD_CUP = Math.max(...Object.keys(WORLD_CUP).map(Number));
function olympicsRule(y: number): [number, number][] {
  if (y % 2) return [];
  const open = y % 4 === 0 ? nthWeekday(y, 7, 5, 4) : nthWeekday(y, 2, 5, 1);
  return [[open, open + 16]];
}
function worldCupRule(y: number): [number, number][] {
  if (y % 4 !== 2) return [];
  const open = nthWeekday(y, 6, 4, 2);
  return [[open, open + 38]];
}

/** the spans [first day, last day] an event occupies in Gregorian year `y` (most have one; Ramadan can fall twice in a year) */
export function eventSpans(id: EventId, y: number): [number, number][] {
  const one = (n: number): [number, number][] => [[n, n]];
  switch (id) {
    case 'easter': return one(easter(y));
    case 'passover': { const p = passover(y); return [[p, p + 7]]; }
    case 'thanksgiving': return one(nthWeekday(y, 11, 4, 4));
    // the day after US Thanksgiving (Black Friday) through Cyber Monday: Friday .. Monday, four days
    case 'black-friday': { const t = nthWeekday(y, 11, 4, 4); return [[t + 1, t + 4]]; }
    case 'mothers-day': return one(nthWeekday(y, 5, 0, 2));
    case 'fathers-day': return one(nthWeekday(y, 6, 0, 3));
    case 'memorial-day': return one(nthWeekday(y, 5, 1, -1));
    case 'labor-day': return one(nthWeekday(y, 9, 1, 1));
    case 'mlk-day': return one(nthWeekday(y, 1, 1, 3));
    case 'super-bowl': return one(nthWeekday(y, 2, 0, 2));
    case 'lunar-new-year': { const n = lunarNewYear(y); return [[n, n + 14]]; } // the New Year and the Lantern Festival
    case 'diwali': { const n = diwali(y); return [[n - 2, n + 2]]; } // the five days of the festival
    case 'hanukkah': { const n = hanukkah(y); return [[n, n + 7]]; }
    case 'ramadan': {
      const out: [number, number][] = [];
      const hy0 = Math.floor(((y - 622) * 33) / 32);
      for (const hy of [hy0 - 1, hy0, hy0 + 1, hy0 + 2]) {
        const a = ramadan1(hy);
        const b = eid1(hy) + 2; // through the three days of Eid
        if (fromDayNum(a).y === y || fromDayNum(b).y === y) out.push([a, b]);
      }
      return out;
    }
    case 'eid-al-adha': return eidAlAdha(y).map((n): [number, number] => [n, n + 3]); // the day of sacrifice and the three days after it
    case 'holi': { const n = holiFullMoon(y); return [[n, n + 1]]; } // Holika Dahan (full-moon evening) and Rangwali Holi
    case 'olympics': return OLYMPICS[y] ? [OLYMPICS[y]!] : y > LAST_OLYMPICS ? olympicsRule(y) : [];
    case 'world-cup': return WORLD_CUP[y] ? [WORLD_CUP[y]!] : y > LAST_WORLD_CUP ? worldCupRule(y) : [];
  }
}
