// Batch 9: what the connection says about itself (Network Information API: Chromium / Android WebView; absent on Safari / Firefox, where
// nothing is assumed). Used to keep bulky optional traffic (autoplay trailers) off a metered or slow link; art and data are never held back.
type Conn = { saveData?: boolean; type?: string; effectiveType?: string };

/** pure: does this connection description call for no autoplay previews (Save-Data on, cellular, or a 2G / 3G class link)? */
export function isConstrained(c: Conn | undefined): boolean {
  if (!c) return false;
  if (c.saveData) return true;
  if (c.type === 'cellular') return true;
  return c.effectiveType === 'slow-2g' || c.effectiveType === '2g' || c.effectiveType === '3g';
}

export function constrainedNetwork(): boolean {
  try {
    const n = (typeof navigator !== 'undefined' ? navigator : {}) as { connection?: Conn };
    return isConstrained(n.connection);
  } catch {
    return false;
  }
}

/** the person asked the browser to use less data */
export const savingData = (): boolean => typeof navigator !== 'undefined' && !!(navigator as { connection?: Conn }).connection?.saveData;
