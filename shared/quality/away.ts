// The away-from-home bitrate limit (DEFAULT_REMOTE_MBPS, 8 by default) protects the home upload. A TV on another network of the
// same house (a second router, a 100.x range the installer takes for Tailscale) counts as away too, and then every film was
// converted down to 8 Mbps over a line that carries hundreds. So the device measures the line to the server before its first play,
// and a line no home upload of the usual size could give lifts the default. A limit set on the profile itself is never lifted.

/** a measured line below this says nothing about being at home */
const FAST_MBPS = 40;
/** from here on the line carries any file as it is */
const ANY_FILE_MBPS = 100;

/** the limit for this play: the default, a share of the measured line, or none (undefined) */
export function awayLimit(defaultMbps: number, lineMbps: unknown): number | undefined {
  if (!defaultMbps) return undefined;
  const line = typeof lineMbps === 'number' && Number.isFinite(lineMbps) ? lineMbps : 0;
  if (line < Math.max(FAST_MBPS, defaultMbps * 3)) return defaultMbps;
  return line >= ANY_FILE_MBPS ? undefined : Math.max(defaultMbps, Math.round(line * 0.7));
}
