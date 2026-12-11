// Soundbar audio for TVs that play in their own web engine (LG webOS, Samsung Tizen): Best / Dolby Digital 5.1 / PCM, kept on this TV.
// The Android TV / Fire TV / Google TV app has its own (native/bridge.ts nativeSound, with the automatic step-down after stutters); a web
// engine can't see audio underruns, so here it is the manual choice only. Applied to every play request (quality/detect.ts).
import { isWebOsUa, withTvSound, type MediaCaps, type TvSoundChoice } from '../../../shared/quality/caps';

const KEY = 'evsiu.tvSound';
export const TV_SOUND_CHOICES: readonly TvSoundChoice[] = ['best', 'dd', 'pcm'];

/** a TV whose own media pipeline sends Dolby to the soundbar (the choice exists only there) */
export function tvWebSoundAvailable(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isWebOsUa(navigator.userAgent) || /Tizen/i.test(navigator.userAgent) || !!(window as unknown as { tizen?: unknown }).tizen;
}

export function tvSound(): TvSoundChoice {
  try {
    const v = localStorage.getItem(KEY);
    return (TV_SOUND_CHOICES as readonly string[]).includes(v ?? '') ? (v as TvSoundChoice) : 'best';
  } catch {
    return 'best';
  }
}

/** applies from the next play */
export function setTvSound(c: TvSoundChoice): void {
  try {
    localStorage.setItem(KEY, c);
  } catch {
    /* private mode: Best */
  }
}

export const applyTvSound = (c: MediaCaps): MediaCaps => (tvWebSoundAvailable() ? withTvSound(c, tvSound()) : c);
