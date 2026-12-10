// In-place audio-language switch on a direct-play <video> whose engine exposes the file's own audio tracks (HTMLMediaElement.audioTracks:
// WebKit - Safari on macOS, iPadOS, iOS; Chromium keeps it behind a flag and Firefox has none). Enabling one track and disabling the others
// changes the language with no new stream, no reload and no re-buffer. Pure mapping + a tiny applier, unit-tested in tests/unit/native-audio.test.ts.
import { lang3 } from '../../../shared/quality/audio';

export interface NativeAudioTrack { language?: string; label?: string; enabled: boolean }
export interface SessionAudioTrack { index: number; language?: string }

/**
 * Which entry of the element's audioTracks is the session's track `wantedIndex`, or -1 when it cannot be told safely. The element lists the
 * file's audio tracks in container order, the session lists the same tracks in the same order, so the position maps one to the other - but only
 * when both lists have the same length (an engine that hides tracks it cannot decode would shift the order) and the languages, where both are
 * known, agree. Anything doubtful returns -1 and the caller restarts the stream the old way.
 */
export function nativeAudioOrdinal(native: ArrayLike<Pick<NativeAudioTrack, 'language'>> | undefined | null, tracks: readonly SessionAudioTrack[], wantedIndex: number): number {
  if (!native || native.length < 2 || native.length !== tracks.length) return -1;
  const at = tracks.findIndex((t) => t.index === wantedIndex);
  if (at < 0) return -1;
  const a = lang3(native[at]!.language);
  const b = lang3(tracks[at]!.language);
  if (a && b && a !== 'und' && b !== 'und' && a !== b) return -1;
  return at;
}

/** enable track `ordinal`, disable the rest; true when the list took it */
export function enableNativeAudio(native: ArrayLike<NativeAudioTrack>, ordinal: number): boolean {
  if (ordinal < 0 || ordinal >= native.length) return false;
  for (let i = 0; i < native.length; i++) native[i]!.enabled = i === ordinal;
  for (let i = 0; i < native.length; i++) if (native[i]!.enabled !== (i === ordinal)) return false;
  return true;
}

/**
 * The same for native HLS (Safari / WebKit playing our master playlist itself): the element lists the master's audio renditions, whose
 * NAME is the session track's label (server/src/playback/audiohls.ts). Match by label first (unique per title), then fall back to the
 * position rule above. -1 = cannot tell; the caller restarts the stream.
 */
export function nativeHlsAudioOrdinal(native: ArrayLike<Pick<NativeAudioTrack, 'language' | 'label'>> | undefined | null, tracks: readonly (SessionAudioTrack & { label?: string })[], wantedIndex: number): number {
  if (!native || native.length < 2) return -1;
  const want = tracks.find((t) => t.index === wantedIndex);
  if (!want) return -1;
  if (want.label) {
    let hit = -1;
    for (let i = 0; i < native.length; i++) {
      if ((native[i]!.label ?? '').trim() !== want.label.trim()) continue;
      if (hit >= 0) return -1; // two the same: not safe
      hit = i;
    }
    if (hit >= 0) return hit;
  }
  // no name to go by: the one rendition in the wanted language (two of the same language: not safe)
  const wl = lang3(want.language);
  if (wl && wl !== 'und') {
    let hit = -1;
    for (let i = 0; i < native.length; i++) {
      if (lang3(native[i]!.language) !== wl) continue;
      if (hit >= 0) return nativeAudioOrdinal(native, tracks, wantedIndex);
      hit = i;
    }
    if (hit >= 0) return hit;
  }
  return nativeAudioOrdinal(native, tracks, wantedIndex);
}

/** hls.js lists the master's renditions as {name, lang}: the same matching as native HLS (name = the session track's label) */
export function hlsJsAudioOrdinal(hlsTracks: readonly { name?: string; lang?: string }[], tracks: readonly (SessionAudioTrack & { label?: string })[], wantedIndex: number): number {
  return nativeHlsAudioOrdinal(hlsTracks.map((t) => ({ label: t.name, language: t.lang })), tracks, wantedIndex);
}
