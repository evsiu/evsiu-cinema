// Voice on TVs.
//
// - Browsers with the Web Speech API (Chrome on desktop/Android phones, Edge, Safari): the search page's mic key
//   (pages/Search.tsx, `SpeechRecognition`) dictates the query. Android TV / Fire TV WebViews and Tizen/webOS have no
//   SpeechRecognition, so the key is hidden there.
// - Samsung Tizen (2021+ / Tizen 6.0+, e.g. the S95): Bixby/voice remote. Two parts:
//     · dictation: with the TV's own on-screen keyboard (IME) open on the search field, the remote's mic button types
//       what you say — that's the TV's, nothing to do here;
//     · media commands while a video plays — "pause", "play", "skip forward 30 seconds", "go to 1 hour 5 minutes",
//       "next episode", "subtitles on" — through Samsung's VoiceInteraction API (webapis.voiceinteraction, privilege
//       http://developer.samsung.com/privilege/voicecontrol). Wired below; the player registers its controls.
//   Verify on the S95: hold the mic button during playback and say "pause" / "skip forward 30 seconds".
// - LG webOS: the Magic Remote mic does dictation into focused inputs (system). Not wired.

export interface VoicePlayerControls {
  play(): void;
  pause(): void;
  seekBy(sec: number): void;
  seekTo(sec: number): void;
  next?(): void;
  subtitles?(on: boolean): void;
}

interface VoiceInteraction {
  setCallback(cb: Record<string, unknown>): void;
  listen(): void;
}

let player: VoicePlayerControls | null = null;
let started = false;

export function setVoicePlayer(c: VoicePlayerControls | null): void {
  player = c;
}

const vi = (): VoiceInteraction | null => {
  try {
    const v = (window as unknown as { webapis?: { voiceinteraction?: VoiceInteraction } }).webapis?.voiceinteraction;
    return v && typeof v.setCallback === 'function' && typeof v.listen === 'function' ? v : null;
  } catch {
    return null;
  }
};

export const tizenVoiceAvailable = (): boolean => vi() !== null;

const CODES: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 };
/** a synthetic remote key press (spatial navigation reads keyCode, which KeyboardEventInit can't set) */
const key = (k: string) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true });
  Object.defineProperty(e, 'keyCode', { get: () => CODES[k] });
  Object.defineProperty(e, 'which', { get: () => CODES[k] });
  (document.activeElement ?? document.body).dispatchEvent(e);
};

/** register once; returns false when the TV has no VoiceInteraction API (or the privilege is missing) */
export function initTizenVoice(): boolean {
  const v = vi();
  if (!v) return false;
  if (started) return true;
  const run = (f?: () => void) => (player && f ? (f(), true) : false);
  try {
    v.setCallback({
      // asked before every utterance: what the app is showing now
      onupdatestate: () => (player ? 'Player' : location.pathname.includes('search') ? 'Search' : 'List'),
      onplay: () => run(() => player!.play()),
      onpause: () => run(() => player!.pause()),
      onfastforward: () => run(() => player!.seekBy(30)),
      onrewind: () => run(() => player!.seekBy(-10)),
      onskipforward: (s: number) => run(() => player!.seekBy(Number(s) || 10)),
      onskipbackward: (s: number) => run(() => player!.seekBy(-(Number(s) || 10))),
      onsetplayposition: (pos: number) => run(() => player!.seekTo(Number(pos) || 0)),
      onrestart: () => run(() => player!.seekTo(0)),
      onchangenexttrack: () => (player?.next ? (player.next(), true) : false),
      onchangesubtitlemode: (m: string) => (player?.subtitles ? (player.subtitles(m === 'MEDIA_FUNCTION_ON'), true) : false),
      // lists: "left / right / up / down" move the D-pad focus, "select this" presses Enter
      onnavigation: (n: string) => {
        const k = { NAV_LEFT: 'ArrowLeft', NAV_RIGHT: 'ArrowRight', NAV_UP: 'ArrowUp', NAV_DOWN: 'ArrowDown', NAV_NEXT: 'ArrowRight', NAV_PREVIOUS: 'ArrowLeft' }[n];
        if (!k) return false;
        key(k);
        return true;
      },
      onselection: () => (key('Enter'), true),
    });
    v.listen();
    started = true;
    return true;
  } catch {
    return false;
  }
}
