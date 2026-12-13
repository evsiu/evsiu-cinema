// Dates and times formatted through one remembered Intl.DateTimeFormat per set of options (13 Dec 2026, subtab speed pass).
// Date.prototype.toLocaleTimeString(locale, options) builds a new formatter on every call: ~0.1 ms each on a PC and several
// times that on a Fire TV, and a Sports or Live view formats hundreds of times as it draws (the Watch view's time rail spent
// ~50 ms of a switch at Fire TV speed in it). Same text as toLocale*String with the same locale and options.

const cache = new Map<string, Intl.DateTimeFormat>();

/** the remembered formatter for these options (locale en-US unless given) */
export function dateFormat(opts: Intl.DateTimeFormatOptions, locale = 'en-US'): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, opts);
    cache.set(key, f);
  }
  return f;
}

/** like new Date(t).toLocaleString('en-US', opts) (also for toLocaleTimeString / toLocaleDateString when opts name the parts),
 *  with a remembered formatter; an unreadable date reads "Invalid Date" as before (format() would throw) */
export function fmtDate(t: string | number | Date, opts: Intl.DateTimeFormatOptions, locale = 'en-US'): string {
  const d = t instanceof Date ? t : new Date(t);
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  return dateFormat(opts, locale).format(d);
}

/** "7:30 PM" */
export const clockTime = (t: string | number | Date): string => fmtDate(t, { hour: 'numeric', minute: '2-digit' });
