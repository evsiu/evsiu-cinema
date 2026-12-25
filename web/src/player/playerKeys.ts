// The player's remote-key state machine, pure (no DOM): which key it is, and what the PLAYER does with it before the app-wide D-pad
// engine (nav/spatial.tsx) sees it. Player.tsx owns the one capture-phase keydown listener that calls this; whatever this says to
// `consume` is stopped there (stopImmediatePropagation) so a key is never handled twice (player + global engine, keydown + the
// browser's own click on the focused button). Everything else passes through to the engine, which moves focus by geometry.
//
//   BAR HIDDEN   Down / Up        reveal the bar, park the cursor on the primary control (the scrub bar; Live: the play button)
//                Left / Right     the same + one seek step (VOD)
//                OK               reveal + play / pause (a held OK does nothing more); on a card (Skip Intro, Up Next): presses it
//   BAR SHOWN    Down             next row down (scrub -> controls -> More row); at the bottom edge: nothing (it used to open the
//                                 TOP tab strip: the Fire TV bug)
//                Up               next row up; at the bar's top edge (the scrub bar, or Live's channel row): open the tab strip
//                Left / Right     the focused control's own (seek steps on the scrub bar) or the neighbour; edges stay put
//   ANY          Play/Pause 85 179 10252 'MediaPlayPause' ' '   toggle        Play 126 415 / Pause 127 (19 on Tizen)   play / pause
//                FastForward 90 417 / Rewind 89 412           +/- 30 s (VOD)
//                Menu 82 / ContextMenu 93                     the tab strip (audio, subtitles, info ...) / close it
//                Channel up / down 427 428 PageUp PageDown     zap (Live)
//   BACK         closes menus first (More, panel, strip), then hides a visible bar while playing, then leaves (Player.tsx back handler)

import { WEBOS_KEYS } from '../nav/keys';

export type PKey = 'up' | 'down' | 'left' | 'right' | 'ok' | 'back' | 'playpause' | 'play' | 'pause' | 'ff' | 'rew' | 'menu' | 'chup' | 'chdown' | null;
export type Zone = 'scrub' | 'btns' | 'more' | 'vol' | 'strip' | 'panel' | 'card' | 'live' | 'modal' | 'other' | 'none';
export type Menu = 'none' | 'more' | 'strip' | 'panel';

const NAMED: Record<string, PKey> = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Enter: 'ok', Select: 'ok',
  Escape: 'back', GoBack: 'back', BrowserBack: 'back',
  MediaPlayPause: 'playpause', ' ': 'playpause', Spacebar: 'playpause',
  MediaPlay: 'play', MediaPause: 'pause',
  MediaFastForward: 'ff', MediaRewind: 'rew', MediaTrackNext: 'ff', MediaTrackPrevious: 'rew',
  ContextMenu: 'menu', ChannelUp: 'chup', ChannelDown: 'chdown', PageUp: 'chup', PageDown: 'chdown', '+': 'chup', '-': 'chdown',
};
/** a key event with a name (every browser / WebView that translates the remote): the numbers below only fill in for unnamed ones */
const BY_CODE: Record<number, PKey> = {
  13: 'ok', 27: 'back', 8: 'back', 10009: 'back', 461: 'back', // Enter, Escape, Backspace, Tizen Return, webOS Back
  179: 'playpause', 10252: 'playpause', 415: 'play', 417: 'ff', 412: 'rew', 427: 'chup', 428: 'chdown', 93: 'menu',
};
/** raw Android KeyEvent codes (a shell that forwards them untranslated: no `key`, DPAD 19..23): only trusted when the event has no name */
const ANDROID: Record<number, PKey> = {
  19: 'up', 20: 'down', 21: 'left', 22: 'right', 23: 'ok', 66: 'ok', 4: 'back',
  // KEYCODE_CHANNEL_UP / DOWN are 166 / 167; 272 / 273 are MEDIA_SKIP_FORWARD / BACKWARD (the native player's KeyMap.kt agrees)
  85: 'playpause', 126: 'play', 127: 'pause', 90: 'ff', 89: 'rew', 82: 'menu', 166: 'chup', 167: 'chdown', 272: 'ff', 273: 'rew',
};
/** the arrow keyCodes of every desktop / WebView (the arrows are 37..40 whatever the `key` says) */
const ARROW_CODE: Record<number, PKey> = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' };

/** LG webOS remote (Magic Remote / the basic remote's media keys): Play 415, Pause 19, Stop 413, Rewind 412, Fast-forward 417, Channel 33 / 34, Back 461 */
const WEBOS: Record<number, PKey> = { 19: 'pause', 413: 'pause', 415: 'play', 412: 'rew', 417: 'ff', 33: 'chup', 34: 'chdown', 461: 'back' };

export function classifyKey(e: { key?: string; keyCode?: number }, webos = WEBOS_KEYS): PKey {
  const code = e.keyCode ?? 0;
  const arrow = ARROW_CODE[code];
  if (arrow) return arrow;
  const k = e.key ?? '';
  // webOS first: its Pause key is keyCode 19 (Android's DPAD_UP) and Stop is 413, whatever name the engine gives them
  if (webos && WEBOS[code]) return WEBOS[code];
  if (k && k !== 'Unidentified') {
    // Tizen sends keyCode 19 with key 'MediaPause'; 'Pause' is the same key on a keyboard
    if (k === 'Pause') return 'pause';
    return NAMED[k] ?? (code === 19 ? 'pause' : BY_CODE[code] ?? null);
  }
  return ANDROID[code] ?? BY_CODE[code] ?? null;
}

export interface KeyEnv {
  /** the bar is on screen (.vp.show) as the key arrives */
  shown: boolean;
  live: boolean;
  /** an auto-repeat of a key that is down */
  held: boolean;
  menu: Menu;
  zone: Zone;
  /** nothing above / below the focused control inside the player */
  atTop: boolean;
  atBottom: boolean;
}

export interface Act {
  /** the player owns this key: nothing else (the D-pad engine, the browser's click) may act on it */
  consume: boolean;
  /** put the cursor on the primary control (the scrub bar, live too) */
  focusPrimary?: boolean;
  openStrip?: boolean;
  closeMenus?: boolean;
  toggle?: 'toggle' | 'play' | 'pause';
  /** one seek step on the scrub bar (the same acceleration as holding Left / Right on it) */
  step?: 'left' | 'right';
  /** seconds, VOD */
  skip?: number;
  zap?: -1 | 1;
}

const PASS: Act = { consume: false };

export function decideKey(k: PKey, env: KeyEnv): Act {
  if (!k) return PASS;
  switch (k) {
    case 'back': return PASS; // the back stack (useBackHandler) owns it
    case 'playpause': return { consume: true, toggle: 'toggle' };
    case 'play': return { consume: true, toggle: 'play' };
    case 'pause': return { consume: true, toggle: 'pause' };
    // a live channel rewinds and goes forward like a film, inside what the server keeps (seekTo clamps to the window)
    case 'ff': return { consume: true, skip: 30 };
    case 'rew': return { consume: true, skip: -30 };
    case 'chup': return env.live ? { consume: true, zap: -1 } : PASS;
    case 'chdown': return env.live ? { consume: true, zap: 1 } : PASS;
    case 'menu': return env.menu === 'strip' ? { consume: true, closeMenus: true, focusPrimary: true } : { consume: true, openStrip: true };
    case 'ok':
      // a held OK (Fire TV Select long press) never repeats the action
      if (env.held) return { consume: true };
      if (env.zone === 'modal') return PASS;
      // a card (Skip Intro, Up Next) holding the cursor runs its own button even while the bar is hidden: OK there used to pause
      if (env.zone === 'card') return PASS;
      if (!env.shown) return { consume: true, focusPrimary: true, toggle: 'toggle' };
      if (env.zone === 'none') return { consume: true, focusPrimary: true };
      return PASS;
    default: break;
  }
  // up / down / left / right
  const dir = k;
  if (env.zone === 'modal') return PASS;
  if (!env.shown) {
    // a card (Skip, Up Next, finale) keeps its own arrows; Down from it goes to the bar
    if (env.zone === 'card') return dir === 'down' ? { consume: true, focusPrimary: true } : PASS;
    if (dir === 'left' || dir === 'right') return { consume: true, focusPrimary: true, step: dir };
    return { consume: true, focusPrimary: true };
  }
  // shown
  if (env.zone === 'none') return { consume: true, focusPrimary: true }; // the cursor was lost (the bar hid under it): the first arrow brings it back
  if (env.zone === 'vol' || env.zone === 'strip' || env.zone === 'panel' || env.zone === 'more') return PASS;
  if (dir === 'up' && env.atTop) return env.menu === 'none' ? { consume: true, openStrip: true } : { consume: true };
  if (dir === 'down' && env.atBottom) return { consume: true };
  return PASS;
}
