// Box-score stats the way the official sites print them. Pure.
/** OPS as MLB prints it: the sum of the ROUNDED (3 dp) OBP and SLG, not round(OBP+SLG). Verified against statsapi.mlb.com: 396 of 400 hitters (2025, statsapi) match this way vs 293 of 400 with the unrounded sum. */
export const opsOfficial = (o: number, s: number) => Math.round(o * 1000) / 1000 + Math.round(s * 1000) / 1000;
