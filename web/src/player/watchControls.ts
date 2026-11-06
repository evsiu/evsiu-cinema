// The Sports Watch stage's player controls: the rules, kept apart from the React bar so they can be unit tested.
// Volume lives where the main player keeps it (localStorage evsiu.cinema.player.volume = {v, muted}, mirrored into the profile settings
// playerVolume / playerMuted), so the stage, the full-screen player and the Settings slider always agree.
import { load, save } from '../data/store';
import { playerGain } from '../components/previewGain';

export type Vol = { v: number; muted: boolean };

export const VOL_KEY = 'player.volume';
/** a level to come back to when a person unmutes a stored 0 (the main player uses the same 50) */
export const UNMUTE_FALLBACK = 50;
/** no decoded audio after this long of playing = report it and offer a retry */
export const SILENT_AFTER_MS = 5_000;

export const clamp = (v: number): number => Math.max(0, Math.min(100, Math.round(Number.isFinite(v) ? v : 0)));

type Profile = { playerVolume?: number; playerMuted?: boolean };

/**
 * This device's last level first, else the profile setting. Never silent unless the person muted: a stored 0 that is not marked
 * muted (a slider dragged to the end and left) reads as the fallback level, not as a stream that "has no sound".
 */
export function readVolume(settings: Profile | undefined, read: () => Vol | null = () => load<Vol | null>(VOL_KEY, null)): Vol {
  const saved = read();
  const raw: Vol = saved && typeof saved.v === 'number' ? { v: clamp(saved.v), muted: !!saved.muted } : { v: clamp(settings?.playerVolume ?? 100), muted: !!settings?.playerMuted };
  return !raw.muted && raw.v === 0 ? { v: UNMUTE_FALLBACK, muted: false } : raw;
}

/** persist: the device value at once, the profile setting through `profile` (the caller debounces it) */
export function writeVolume(next: Vol, profile?: (v: Vol) => void, write: (v: Vol) => void = (v) => save(VOL_KEY, v)): Vol {
  const v: Vol = { v: clamp(next.v), muted: !!next.muted };
  write(v);
  profile?.(v);
  return v;
}

/** the slider moved / the speaker was pressed: moving up from 0 or unmuting a 0 lands on a level you can hear */
export function setLevel(_cur: Vol, v: number): Vol {
  const n = clamp(v);
  return { v: n, muted: n === 0 };
}
export function toggleMute(cur: Vol): Vol {
  return { v: cur.muted && cur.v === 0 ? UNMUTE_FALLBACK : cur.v, muted: !cur.muted };
}

/** what to put on the <video> for a stored volume (the main player's perceptual taper) */
export const elementLevel = (vol: Vol): { muted: boolean; volume: number } => ({ muted: vol.muted, volume: vol.muted ? 0 : playerGain(vol.v) });

export type StartState = {
  /** the stored level says silent */
  userMuted: boolean;
  /** the browser refused an audible play() (autoplay policy) and the picture was started muted instead */
  autoplayBlocked: boolean;
  /** a key / click / tap has happened on the page since the stage mounted */
  gesture: boolean;
};

/**
 * The one rule for "is the stage muted right now, and do we say so":
 *  - the person muted it            -> muted, no prompt (they asked for that)
 *  - the browser blocked sound      -> muted, "Tap to unmute" until a gesture, which unmutes at the saved level
 *  - otherwise                      -> audible
 */
export function soundPlan(s: StartState): { muted: boolean; prompt: boolean } {
  if (s.userMuted) return { muted: true, prompt: false };
  if (s.autoplayBlocked && !s.gesture) return { muted: true, prompt: true };
  return { muted: false, prompt: false };
}

/** whether a gesture should turn the sound on: only when the mute is the browser's doing, never when the person muted */
export const unmuteOnGesture = (s: StartState): boolean => !s.userMuted && s.autoplayBlocked;

export type AudioSample = {
  /** ms of real playback so far (clock moving, not paused) */
  playingMs: number;
  paused: boolean;
  /** Chromium / WebKit: bytes of audio the decoder produced; undefined where the engine has no such counter */
  decodedBytes?: number;
  /** native HLS (Safari): audioTracks.length; undefined when the engine has no list */
  nativeTracks?: number;
};

/** 'silent' only on evidence (a counter at 0, an empty native list); 'unknown' never claims anything. (hls.js rendition lists are NOT
 *  evidence: muxed audio has none, and a master without CODECS names no audio codec.) */
export function audioVerdict(s: AudioSample): 'wait' | 'ok' | 'silent' | 'unknown' {
  if (s.paused || s.playingMs < SILENT_AFTER_MS) return 'wait';
  if (typeof s.decodedBytes === 'number') return s.decodedBytes > 0 ? 'ok' : 'silent';
  if (typeof s.nativeTracks === 'number') return s.nativeTracks > 0 ? 'ok' : 'silent';
  return 'unknown';
}

export type StageAction = 'toggle' | 'mute' | 'volUp' | 'volDown' | 'back10' | 'fwd10' | 'live';

/**
 * Platform media keys the stage answers to while it is on screen. Arrow keys are NOT here (they are the D-pad's focus moves);
 * volume keys that a TV handles itself never reach the page, and where they do (Tizen 447-449) they step the stage's own level.
 */
export function mediaKeyAction(e: { key?: string; keyCode?: number }): StageAction | null {
  switch (e.key) {
    case 'MediaPlayPause': case 'MediaPlay': case 'MediaPause': return 'toggle';
    case 'MediaRewind': case 'MediaTrackPrevious': return 'back10';
    case 'MediaFastForward': case 'MediaTrackNext': return 'fwd10';
    case 'AudioVolumeMute': return 'mute';
    case 'AudioVolumeUp': return 'volUp';
    case 'AudioVolumeDown': return 'volDown';
    case 'm': case 'M': return 'mute';
    default: break;
  }
  switch (e.keyCode) {
    case 179: case 415: case 19: return 'toggle'; // play/pause, play, pause (Android / Tizen)
    case 412: return 'back10';
    case 417: return 'fwd10';
    case 449: return 'mute';
    case 447: return 'volUp';
    case 448: return 'volDown';
    default: return null;
  }
}

/** the window the scrub bar covers, from the element's seekable range */
export function scrubWindow(seekable: { start: number; end: number } | null, t: number): { pos: number; behind: number; span: number; atLive: boolean } {
  if (!seekable || !(seekable.end > seekable.start)) return { pos: 1, behind: 0, span: 0, atLive: true };
  const span = seekable.end - seekable.start;
  const behind = Math.max(0, seekable.end - t);
  return { pos: Math.min(1, Math.max(0, (t - seekable.start) / span)), behind, span, atLive: behind < 4 };
}

export const mmss = (sec: number): string => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
