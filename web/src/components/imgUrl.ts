/** a picture URL worth an <img>: undefined for a missing, empty or whitespace-only value, so the caller draws its fallback (crest, initials, nothing) instead of an <img src=""> */
export const imgUrl = (u?: string | null): string | undefined => (typeof u === 'string' && u.trim() ? u.trim() : undefined);
