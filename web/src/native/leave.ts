// Leaving the TV app with Back, the same on every TV (Android TV, Fire TV, Google TV, Zidoo, LG, Samsung): Back on Home says so first and a second
// Back leaves. It used to be two presses within 350 ms, counted across pages and never mentioned: two quick Backs out of Settings closed
// the app by accident, while one patient Back on Home did nothing at all (Edison, 23 Dec 2026). A browser has no app to leave.
import { canExitNative, exitNative } from './bridge';
import { inWebOsShell, webOsExit } from './webos';

/** Samsung: the app itself, from the TV's own interface (absent in a browser) */
function samsungApp(): { exit(): void } | null {
  try {
    const t = (window as unknown as { tizen?: { application?: { getCurrentApplication(): { exit(): void } } } }).tizen;
    return t?.application?.getCurrentApplication() ?? null;
  } catch {
    return null;
  }
}

export const canLeaveApp = (): boolean => inWebOsShell() || canExitNative() || !!samsungApp();
export function leaveApp(): boolean {
  if (webOsExit() || exitNative()) return true;
  const app = samsungApp();
  app?.exit();
  return !!app;
}

/** how long "Press Back again" counts: as long as its message is up */
export const AGAIN_MS = 3_200;
let asked = -Infinity;

/** any other Back (a panel closed, a page left): the next one on Home asks again */
export function forgetLeave(): void {
  asked = -Infinity;
}

/** Back on Home, with nothing open on it */
export function backOnHome(say: (text: string) => void, now = Date.now()): void {
  if (!canLeaveApp()) return;
  if (now - asked < AGAIN_MS) {
    asked = -Infinity;
    leaveApp();
    return;
  }
  asked = now;
  say('Press Back again to leave');
}
