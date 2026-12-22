// What each TV app (Android TV / Fire TV / Zidoo shell) measured about its device, logged ONCE per distinct report so a new box can
// be read from the server log after a single play ("[device-caps]"), without a debugging connection to the box (the Zidoo Z9X 8K's
// network debugging is broken in its firmware, 19 Dec 2026). Only app clients (caps with a `native` block); browsers are not logged.
import { createHash } from 'node:crypto';

const seen = new Set<string>();
const MAX_SEEN = 500;

/** logs `caps` once per distinct content; returns true when it was logged */
export function logDeviceCaps(caps: unknown, log: (line: string) => void = (l) => console.warn(l)): boolean {
  if (!caps || typeof caps !== 'object' || !('native' in caps) || !(caps as { native?: unknown }).native) return false;
  let json: string;
  try {
    json = JSON.stringify(caps);
  } catch {
    return false;
  }
  if (json.length > 64 * 1024) json = json.slice(0, 64 * 1024);
  const key = createHash('sha1').update(json).digest('hex');
  if (seen.has(key)) return false;
  if (seen.size >= MAX_SEEN) seen.delete(seen.values().next().value as string);
  seen.add(key);
  log(`[device-caps] ${json}`);
  return true;
}
