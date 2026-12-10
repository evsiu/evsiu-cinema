// The LG webOS app (clients/webos) is a small launcher: it asks for the home server once, then shows the server's own web app
// in a full-screen frame, so the TV always runs the build the NAS serves (no reinstall for updates). The web app talks back to
// the launcher with two messages: leave the app (Back on the profile picker, or a quick double Back on a top-level page, like
// the Android TV app) and change the server (Settings). In the TV's own browser, or any page that is not framed by the
// launcher, everything here is inert.
import { isWebOsUa } from '../../../shared/quality/caps';

const SHELL_KEY = 'evsiu.webosShell';

function framed(): boolean {
  try {
    return window.parent !== window;
  } catch {
    return true;
  }
}

function detect(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || !isWebOsUa(navigator.userAgent) || !framed()) return false;
  const q = new URLSearchParams(location.search).get('shell') === 'webos';
  try {
    if (q) sessionStorage.setItem(SHELL_KEY, '1');
    return q || sessionStorage.getItem(SHELL_KEY) === '1';
  } catch {
    return q;
  }
}
// read once at start-up, before the router replaces the launcher's ?shell=webos URL (remembered for this tab's later reloads)
const SHELL = detect();

/** this page runs inside the evsiu Media LG app */
export const inWebOsShell = (): boolean => SHELL;

function tell(type: 'exit' | 'change-server'): void {
  // the launcher runs from file:// (an opaque origin): '*' is the only target that reaches it; the message carries nothing private
  window.parent.postMessage({ evsiu: type }, '*');
}

/** close the LG app (the launcher calls window.close(), LG's documented way out) */
export function webOsExit(): boolean {
  if (!inWebOsShell()) return false;
  tell('exit');
  return true;
}

/** back to the launcher's server screen */
export function webOsChangeServer(): void {
  if (inWebOsShell()) tell('change-server');
}

let lastBack = 0;
/** Back on a top-level page in the LG app: a second Back within 350 ms leaves the app (the Android TV app's rule) */
export function webOsDoubleBackExit(now = Date.now()): boolean {
  if (!inWebOsShell()) return false;
  const quick = now - lastBack < 350;
  lastBack = now;
  return quick && webOsExit();
}
