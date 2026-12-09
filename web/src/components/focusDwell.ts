/** how long useFocusDwell (Preview.tsx) polls for a focus that landed without a focus event (late page data); after that focusin,
 *  keydown and the pointer events cover it. A title page left open used to run this query twice a second for as long as it was open. */
export const DWELL_POLL_MS = 10_000;
