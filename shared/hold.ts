// Hold-Select speed (how long OK is held on a tile before its options open). Shared so the server validates what the client offers.
export const HOLD_SPEEDS = [350, 450, 600] as const;
export const HOLD_DEFAULT_MS = 450;

/** a stored / received value as a valid speed: anything else (missing, old, tampered) is the default */
export function normalizeHoldMs(v: unknown): number {
  return typeof v === 'number' && (HOLD_SPEEDS as readonly number[]).includes(v) ? v : HOLD_DEFAULT_MS;
}

/** the error for a settings object that carries a bad hold speed (null: fine, or not sent: the default applies) */
export function holdMsError(settings: Record<string, unknown>): string | null {
  if (settings.holdMs === undefined) return null;
  return typeof settings.holdMs === 'number' && (HOLD_SPEEDS as readonly number[]).includes(settings.holdMs) ? null : `holdMs must be one of ${HOLD_SPEEDS.join(', ')}`;
}
