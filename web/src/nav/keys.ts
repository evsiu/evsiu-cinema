// Remote / keyboard key classification (pure: unit-tested in tests/unit/dpad-keys.test.ts).
// What a Fire TV (Chromium 85 WebView) delivers: the D-pad as ArrowUp/Down/Left/Right (keyCode 38/40/37/39), OK as Enter (13), Back as Escape
// (the Android shell re-sends KEYCODE_BACK as ESCAPE), Menu as ContextMenu (93) / 82, Play/Pause as MediaPlayPause (179). Samsung: Return 10009;
// LG: Back 461. A shell that forwards Android's raw codes (DPAD_UP 19, DOWN 20, LEFT 21, RIGHT 22, CENTER 23, BACK 4) is understood too.
import type { Dir } from './dpad';

const KEY_DIR: Record<number, Dir> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };
const NAME_DIR: Record<string, Dir> = { ArrowLeft: 'left', ArrowUp: 'up', ArrowRight: 'right', ArrowDown: 'down' };
/** Android's own DPAD_UP/DOWN/LEFT/RIGHT codes (19..22). They only count when the event carries no key name of its own: on a desktop keyboard
 * 19 is Pause, 20 CapsLock and 21 / 22 IME keys, all of which have a name. */
const ANDROID_DIR: Record<number, Dir> = { 19: 'up', 20: 'down', 21: 'left', 22: 'right' };

/** an LG webOS TV: its remote's Pause key is keyCode 19 (Android's DPAD_UP), so raw Android codes are never trusted there */
export const WEBOS_KEYS = typeof navigator !== 'undefined' && /\b(Web0S|webOS)\b/i.test(navigator.userAgent);

/** the direction a keydown means, or undefined */
export function dirOfKey(e: { keyCode?: number; key?: string }, webos = WEBOS_KEYS): Dir | undefined {
  const byCode = e.keyCode !== undefined ? KEY_DIR[e.keyCode] : undefined;
  if (byCode) return byCode;
  const byName = e.key ? NAME_DIR[e.key] : undefined;
  if (byName) return byName;
  if (!webos && (!e.key || e.key === 'Unidentified') && e.keyCode !== undefined) return ANDROID_DIR[e.keyCode];
  return undefined;
}

/** Back: Escape / 27, GoBack / BrowserBack, Tizen 10009, webOS 461, Android KEYCODE_BACK (4) arriving raw; Backspace outside a text field */
export function isBackKey(e: { key?: string; keyCode?: number; target?: EventTarget | null }): boolean {
  if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack' || e.keyCode === 27 || e.keyCode === 10009 || e.keyCode === 461) return true;
  if (e.keyCode === 4 && (!e.key || e.key === 'Unidentified')) return true;
  if (e.key === 'Backspace') {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return false;
    return true;
  }
  return false;
}

/** OK / Select: Enter (13), Android DPAD_CENTER (23) when it arrives raw */
export function isSelectKey(e: { key?: string; keyCode?: number }): boolean {
  return e.key === 'Enter' || e.keyCode === 13 || (e.keyCode === 23 && (!e.key || e.key === 'Unidentified'));
}
