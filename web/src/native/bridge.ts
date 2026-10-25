// Bridge to a native shell around the web app — today the Android TV / Google TV / Fire TV / Shield app in
// clients/android-tv, which injects `window.evsiuNative`. Everywhere else (browsers, PWA, Tizen, webOS) `native()`
// is null and every export here is a no-op, so the hook-ups are inert.
//
// What the shell adds:
//   capabilities()  the device's real decode / HDR / HDMI-passthrough abilities (MediaCodecList, Display HDR types,
//                   Media3 AudioCapabilities) in the MediaCaps shape (shared/quality/caps.ts, cls "generic"), so the
//                   BFF builds the Jellyfin DeviceProfile for what the box + TV + soundbar really do;
//   play(spec)      native Media3 playback of a session the BFF already started (Atmos/TrueHD/DTS passthrough,
//                   HDR10/HDR10+/DV, frame-rate matching), with progress coming back as events that are reported
//                   to the BFF here, exactly like the web player's own reports (start, every 10 s, pause, stop).
import { effectivePrefs } from '../../../shared/title-prefs';
import type { NavigateFunction } from 'react-router-dom';
import type { MediaCaps } from '../../../shared/quality/caps';
import type { CinemaSource, PlaybackSession, Track } from '../../../shared/types';

interface EvsiuNative {
  capabilities(): string;
  play(specJson: string): boolean;
  version(): string;
  changeServer?(): void;
  exitApp?(): void;
}

interface NativeEvent {
  type: 'start' | 'progress' | 'pause' | 'stop' | 'ended' | 'error' | 'closed';
  playSessionId: string;
  positionSec: number;
  next?: { titleId: string; episodeId: string };
  message?: string;
  code?: string;
}

const w = window as unknown as { evsiuNative?: EvsiuNative; __evsiuNativeEvent?: (json: string) => void; __evsiuNativeLast?: NativeEvent };

export function native(): EvsiuNative | null {
  try {
    const n = w.evsiuNative;
    return n && typeof n.play === 'function' && typeof n.capabilities === 'function' ? n : null;
  } catch {
    return null;
  }
}

/** true inside the Android TV shell: Play goes to the native player */
export function hasNativePlayer(): boolean {
  return native() !== null;
}

/** The shell's measured capabilities, or null (then detect.ts probes the browser engine as usual). */
export function nativeCaps(): MediaCaps | null {
  const n = native();
  if (!n) return null;
  try {
    const c = JSON.parse(n.capabilities()) as MediaCaps;
    if (!c || typeof c.cls !== 'string' || !c.video || !c.audio || !c.hdr || !Array.isArray(c.containers)) return null;
    (window as unknown as { __evsiuCaps: MediaCaps }).__evsiuCaps = c;
    return c;
  } catch {
    return null;
  }
}

const abs = (u: string): string => new URL(u, location.href).href;
const absTrack = (t: Track): Track => (t.url ? { ...t, url: abs(t.url) } : t);

/**
 * Hand a started session to the native player. Returns false (the web player plays it) when there is no shell, for
 * trailers/extras and live channels (the web player's channel bar and zapping stay in the page), or when the shell
 * refuses the spec. When the native player closes: the next episode's play route (Next Episode / credits) or back.
 */
export function handOffToNative(s: PlaybackSession, source: CinemaSource, nav: NavigateFunction): boolean {
  const n = native();
  if (!n || s.ephemeral || s.live) return false;
  const lang = effectivePrefs(source.getSettings(), s.titleId).subtitleLang;
  const spec = {
    v: 1,
    url: abs(s.url),
    protocol: s.protocol,
    itemId: s.itemId,
    titleId: s.titleId,
    playSessionId: s.playSessionId,
    mediaSourceId: s.mediaSourceId,
    startSec: s.startSec,
    durationSec: s.durationSec,
    title: s.title,
    subtitle: s.subtitle,
    quality: s.quality,
    qualityPath: s.qualityPath,
    audioTracks: s.audioTracks,
    subtitleTracks: s.subtitleTracks.map(absTrack),
    audioIndex: s.audioChoice?.index,
    // the web player's default: the first track in the profile's subtitle language, else off
    subtitleIndex: s.subtitleTracks.find((t) => t.language === lang)?.index ?? -1,
    segments: s.segments,
    next: s.next ? { titleId: s.next.titleId, episodeId: s.next.episodeId, label: s.next.label } : undefined,
    resumePrompt: s.startSec > 5,
    audioOut: s.audioOut,
  };
  let accepted = false;
  try {
    accepted = n.play(JSON.stringify(spec));
  } catch {
    accepted = false;
  }
  if (!accepted) return false;

  let next: NativeEvent['next'];
  const report = (pos: number, ev: 'start' | 'progress' | 'pause' | 'stop') => void source.reportPlayback(s, pos, ev).catch(() => {});
  w.__evsiuNativeEvent = (json: string) => {
    let e: NativeEvent;
    try {
      e = JSON.parse(json) as NativeEvent;
    } catch {
      return;
    }
    if (e.playSessionId !== s.playSessionId) return;
    w.__evsiuNativeLast = e;
    switch (e.type) {
      case 'start':
      case 'progress':
      case 'pause':
      case 'stop':
        report(e.positionSec, e.type);
        break;
      case 'ended':
      case 'error':
        if (e.next) next = e.next;
        break;
      case 'closed':
        if (e.next) next = e.next;
        delete w.__evsiuNativeEvent;
        if (next) nav(`/play/${encodeURIComponent(next.titleId)}?episode=${encodeURIComponent(next.episodeId)}`, { replace: true });
        else nav(-1);
        break;
    }
  };
  return true;
}
