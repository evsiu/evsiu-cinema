// Readers for untyped feed JSON (ESPN and the open sports sources): every access is optional-chained, and anything missing is left out.

export type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** an array of objects, or [] */
export const arr = (x: unknown): J[] => (Array.isArray(x) ? (x as J[]) : []);
/** a non-empty string; numbers and booleans become strings, objects and null are left out */
export const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : x == null || typeof x === 'object' ? undefined : String(x));
/** an https URL on ESPN's image CDN, else undefined */
export const espnCdn = (x: unknown): string | undefined => (typeof x === 'string' && /^https:\/\/[a-z0-9.-]*espncdn\.com\//i.test(x) ? x : undefined);
