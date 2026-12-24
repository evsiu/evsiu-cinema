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
import type { NavigateFunction } from 'react-router-dom';
import type { NativeParty, NativePartyEvent } from '../party/native';
import type { MediaCaps } from '../../../shared/quality/caps';
import type { AdInfo, CinemaSource, LiveChannel, PlaybackSession, Settings, Track } from '../../../shared/types';
import { liveAdsActive, liveNativeBlock } from './liveGate';
import { favoriteToggle, guideSnapshot, logoUrl, nativeProgram, recordToggle } from './liveCtl';
import { forgetLineup } from '../player/lineup';
import { inYourOrder } from '../../../shared/track-order';
import { isSportsLive } from '../../../shared/sports-ads';
import { crumb, sendClientLog } from '../app/crumbs';
import { nativeNextAhead } from './nextAhead';

interface EvsiuNative {
  capabilities(): string;
  play(specJson: string): boolean;
  version(): string;
  /** comma-separated feature flags the installed app advertises ("live:1,touch:1"); absent in older apps */
  features?(): string;
  /** answer to the app's live requests (guide refresh, record result): JSON; only in apps that advertise "livectl:1" */
  liveUpdate?(json: string): void;
  /** close the native player without events (the web app decided to play the session itself after a zap) */
  closePlayer?(): void;
  changeServer?(): void;
  exitApp?(): void;
  /** Soundbar audio ("sound:1"): JSON {"choice":"auto"|"best"|"dd"|"pcm","fallback":boolean} */
  soundOutput?(): string;
  setSoundOutput?(choice: string): void;
  /** the Zidoo's debugging check on/off (clients/android-tv core/AdbProbe.kt) */
  setDebugProbe?(on: boolean): void;
  /** the signed-in session for the box's own home screen (its Continue watching); "" after sign-out */
  setSession?(id: string): void;
  /** open the app's update check ("update:1") */
  checkForUpdates?(): void;
  /** watch party ("party:1"): a command for the open native player (party/native.ts) */
  party?(json: string): void;
  /** offline downloads into the app's own storage ("dl:1"; clients/android-tv OfflineDownloads.kt) */
  dlStart?(json: string): string;
  dlState?(id: string): string;
  dlPause?(id: string): void;
  dlRemove?(id: string): void;
  dlUpdate?(json: string): void;
  dlStorage?(): string;
  dlPlay?(json: string): boolean;
  /** test mode ("shell:1"): a command run on the box as the app, output reported to the server; a remote key inside the app */
  shell?(id: string, cmd: string): void;
  key?(name: string): void;
  /** the gecko build (GeckoView, clients/android-tv bridge.js): false until the app has pushed its answers; absent in the web view */
  ready?(): boolean;
}

interface NativeEvent {
  type: 'start' | 'progress' | 'pause' | 'stop' | 'ended' | 'error' | 'closed' | 'zap' | 'startover' | 'record' | 'guide' | 'favorite' | 'party' | 'audio';
  /** on `party` ("party:1"): what the viewer did or how playback goes (party/native.ts) */
  act?: NativePartyEvent['act'];
  playing?: boolean;
  emoji?: string;
  playSessionId: string;
  positionSec: number;
  next?: { titleId: string; episodeId: string };
  /** the previous episode (Previous in the first seconds of an episode) */
  prev?: { titleId: string; episodeId: string };
  /** `next` came from the up-next countdown / the end of the file (counts toward "Still watching?"), not from a press */
  auto?: boolean;
  /** "Still watching?" answered Yes: the autoplay streak starts again */
  reset?: boolean;
  /** on `closed`: this play summed up by the TV app (core/PlayReport.kt): decoders, formats, passthrough, stalls, mode switches */
  report?: Record<string, unknown>;
  message?: string;
  code?: string;
  /** on `zap` (live): the channel the viewer tuned with the native channel keys */
  channelId?: string;
  /** on `startover` (live): the recording of the programme on air; play it from the beginning */
  startOverId?: string;
  /** on `record` (live): the airing, whether to start (`on`) or stop recording, and the timer when known; on `favorite`: star (`on`) or unstar `channelId` */
  programId?: string;
  title?: string;
  on?: boolean;
  timerId?: string | null;
  /** on `error`: what the native player wants next. 'resession' = start a new session and hand it back; 'web' = play it in the web player */
  /** remux: a damaged spot in a direct-played file; a new session without direct play goes back to the native player */
  recover?: 'resession' | 'remux' | 'web';
  /** on `error` with recover 'resession': not a fault but an audio-language pick on a single-audio stream (a transcode carries one
   *  track): the new session carries this track, at this position */
  audioIndex?: number;
}

/** What the web app tells the native player about this play (every field is optional on the native side: older apps ignore them). */
export interface NativeHandoffOpts {
  /** the web player would ask "Resume or start over?" for this play */
  askResume: boolean;
  /** arrived by Next episode / autoplay */
  flow: boolean;
  settings: Pick<Settings, 'autoplayNext' | 'stillWatchingAfter' | 'subtitleSize' | 'subtitleStyle' | 'prepareNext'>;
  /** the audio language to start on (shared/title-prefs effectivePrefs) */
  audioLang?: string;
  /** the subtitle track to start with (the web player's own rule, shared/title-prefs startSubtitleTrack); -1 = off. The player passes it,
   *  so the subtitle rules stay off the first-load path */
  subtitleIndex?: (s: PlaybackSession) => number;
  /** your language (shared/title-prefs yourLanguage): the one translated subtitle track the native player is given besides the start
   *  track (Media3 loads every side-loaded track up front, and each translated one is a whole translation) */
  yourLang?: string;
  /** live: the zapping lineup in guide order (channel up / down in the native player); absent = no channel keys natively */
  lineup?: LiveChannel[];
  /** your ads folder (`source.getAds()`): live, the native player plays them over the channel's own breaks when the app advertises `ads:1` and Settings turn ads on; films and episodes, before the picture and at planned seams when it advertises `adsvod:1` */
  ads?: AdInfo[];
  /** native playback failed past its own retries: carry on at `pos` with a fresh session (handed back to the native player) or in the web player */
  onFault?: (f: { pos: number; reason: string; recover: 'resession' | 'remux' | 'web'; audioIndex?: number }) => void;
  /** live: the native bar changed something the pages show (a favourite): they must not keep the cached state */
  onLiveChange?: () => void;
  /** Back out of the native player: the player page's own way back (it knows when there is no page of this app behind it) */
  onExit?: () => void;
  /** an audio track picked in the native player while it played the file itself (nothing restarts): remembered for this title */
  onAudio?: (index: number) => void;
}

/** Back out of a player with no page of this app behind it (opened by a link or the box's home screen): never a raw history step,
 *  which reloaded an old document or did nothing and left the loading screen up (The Odyssey on the Zidoo, 21 Dec 2026) */
export function leavePlay(nav: NavigateFunction): void {
  if (pagesBehind()) nav(-1);
  else if (!leaveLinkedVisit()) nav('/', { replace: true });
}

/** is there a page of this app behind the one on screen? (history.length counts the pages before the app too) */
function pagesBehind(): boolean {
  const idx = (window.history?.state as { idx?: number } | null | undefined)?.idx;
  return typeof idx === 'number' && idx > 0;
}

/**
 * This visit was opened by another app (evsiu Home's Play button, a voice request): the TV app marks such an address with link=1
 * (core/VoiceLink.kt `linked`). Read once at start: every link loads a new document, and the mark must outlive the first page.
 */
const LINKED = typeof location !== 'undefined' && new URLSearchParams(location.search ?? '').get('link') === '1';

/** the TV app can be closed from the page (Android TV, Fire TV, Google TV, Zidoo) */
export const canExitNative = (): boolean => typeof native()?.exitApp === 'function';

/** close the TV app; false where there is none */
export function exitNative(): boolean {
  const n = native();
  if (typeof n?.exitApp !== 'function') return false;
  try {
    n.exitApp();
    return true;
  } catch {
    return false;
  }
}

/** Back with nothing behind the page in a visit another app opened: back to that app, not to a Home the person never came from */
export function leaveLinkedVisit(linked = LINKED): boolean {
  return linked && !pagesBehind() && exitNative();
}

/** the player page is gone (Back while the film was still opening): the native player must not come up over the page that is there now */
let dropPending: (() => void) | null = null;
export function dropNativePlay(): void {
  dropPending?.();
}
/** the app asks "is the player gone?" 1.5 s after it came back on screen. A play handed over since then has simply not opened yet: its
 *  player's own return to the app always comes later than this */
const GONE_MIN_MS = 1_400;

/** consecutive autoplayed episodes, for "Still watching?" (the web player keeps its own count for its own plays) */
let nativeStreak = 0;
/** new-session requests from the native player since it last played well; past MAX_NATIVE_FAULTS the web player takes over */
let nativeFaults = 0;
const MAX_NATIVE_FAULTS = 2;

/** a native zap / Start over asked the web app for another session: if that session is not handed back, the native player (waiting) is closed */
let zapPending = false;

const w = window as unknown as { evsiuNative?: EvsiuNative; __evsiuNativeEvent?: (json: string) => void; __evsiuNativeLast?: NativeEvent; __evsiuNativeGone?: (why?: string) => boolean };

/** a watch party is on in this tab (party/session.ts sets the global; it isn't loaded at all without a party) */
function partyOn(): boolean {
  const hub = (window as unknown as { __evsiuParty?: { current: { status: string } } }).__evsiuParty;
  return !!hub && hub.current.status !== 'off';
}

export function native(): EvsiuNative | null {
  try {
    const n = w.evsiuNative;
    return n && typeof n.play === 'function' && typeof n.capabilities === 'function' ? n : null;
  } catch {
    return null;
  }
}

/** the feature flags the installed app advertises; empty for older apps (and outside the shell) */
export function nativeFeatures(): ReadonlySet<string> {
  const n = native();
  try {
    return new Set(((n && typeof n.features === 'function' ? n.features() : '') || '').split(',').map((x) => x.trim()).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** the installed app plays live channels itself ("live:1"); older apps keep them in the web player */
export function hasNativeLive(): boolean {
  return nativeFeatures().has('live:1');
}

/** the installed app asks for guide refreshes, Record and the recording Start over ("livectl:1") */
export function hasNativeLiveCtl(): boolean {
  return nativeFeatures().has('livectl:1');
}

/** the installed app plays your own ads on a live channel itself ("ads:1"); older apps keep ad channels in the web player */
export function hasNativeAds(): boolean {
  return nativeFeatures().has('ads:1');
}

/** the installed app plays the ad before a film or episode and its mid-roll breaks itself ("adsvod:1"); older apps play such a title without those ads */
export function hasNativeVodAds(): boolean {
  return nativeFeatures().has('adsvod:1');
}

export type SoundChoice = 'auto' | 'best' | 'dd' | 'pcm';
export const SOUND_CHOICES: readonly SoundChoice[] = ['auto', 'best', 'dd', 'pcm'];

/** the TV app's Soundbar audio choice (Settings > This TV); null outside the shell or in apps without "sound:1" */
export function nativeSound(): { choice: SoundChoice; fallback: boolean } | null {
  const n = native();
  if (!n?.soundOutput || !nativeFeatures().has('sound:1')) return null;
  try {
    const j = JSON.parse(n.soundOutput()) as { choice?: string; fallback?: boolean };
    const choice = (SOUND_CHOICES as readonly string[]).includes(j.choice ?? '') ? (j.choice as SoundChoice) : 'auto';
    return { choice, fallback: !!j.fallback };
  } catch {
    return null;
  }
}

/** pick the Soundbar audio output; applies from the next play (clears the automatic step-down) */
export function setNativeSound(choice: SoundChoice): void {
  try {
    native()?.setSoundOutput?.(choice);
  } catch {
    /* an older app: nothing to do */
  }
}

/** the TV app can check for a newer version of itself ("update:1") */
export function hasNativeUpdates(): boolean {
  return !!native()?.checkForUpdates && nativeFeatures().has('update:1');
}

export function nativeCheckUpdates(): void {
  try {
    native()?.checkForUpdates?.();
  } catch {
    /* an older app */
  }
}

/** inside the Android TV / Fire TV app (any version, also builds from before the feature flags) */
export function inNativeShell(): boolean {
  return !!native();
}

export interface AppUpdateStatus {
  /** the installed app's version as people see it ("0.18.8"), or null when the app does not say */
  installed: string | null;
  /** the server has a newer build */
  ready: boolean;
  /** its version, or null when the number people see stays the same (a build between two releases) */
  available: string | null;
}

/**
 * What people see of an app's version name: the release number, the same on every device ("0.18.8"). Builds between releases add
 * a build number ("0.18.8-381 (381)"), which only logs show. Names from before 24 Dec 2026 ("0.1.0-main.374") say nothing: null.
 */
export function shownVersion(name: string | null | undefined): string | null {
  const v = /^(\d+\.\d+\.\d+)(?![\d.])/.exec(name ?? '')?.[1];
  return v && v !== '0.1.0' ? v : null;
}

/**
 * Is there a newer app build on the server? Asks the same endpoint the app's own updater asks (GET /api/app/android/latest,
 * home network only: through the tunnel it answers 403 and this reports nothing new) and compares version codes.
 * Null outside the TV app.
 */
export async function fetchAppUpdate(signal?: AbortSignal): Promise<AppUpdateStatus | null> {
  const v = nativeVersion();
  if (!inNativeShell()) return null;
  const installed = shownVersion(v);
  const code = Number(/\((\d+)\)\s*$/.exec(v ?? '')?.[1] ?? NaN);
  try {
    // the gecko build (the only one with ready()) has its own line of builds: the standard one's number says nothing about it
    const r = await fetch(`/api/app/android/latest${native()?.ready ? '?engine=gecko' : ''}`, { signal, cache: 'no-store' });
    if (!r.ok) return { installed, ready: false, available: null };
    const j = (await r.json()) as { versionCode?: number; versionName?: string; package?: string };
    const newer = Number.isFinite(code) && typeof j.versionCode === 'number' && j.versionCode > code && (!j.package || j.package === 'com.evsiu.cinema.tv');
    const offered = shownVersion(j.versionName);
    return { installed, ready: newer, available: newer && offered !== installed ? offered : null };
  } catch {
    return { installed, ready: false, available: null };
  }
}

/** the TV app's own version ("0.1.0-main.56 (56)"), or null outside the shell */
export function nativeVersion(): string | null {
  try {
    return native()?.version() ?? null;
  } catch {
    return null;
  }
}

/** true inside the Android TV shell: Play goes to the native player */
export function hasNativePlayer(): boolean {
  return native() !== null;
}

/**
 * Resolves once the shell can answer: at once in the web view (its interface answers synchronously); in the gecko build when the
 * app has pushed its answers to the page (a few ms after the page starts), at most [maxMs] later.
 */
export function nativeReady(maxMs = 3000): Promise<void> {
  const n = native();
  if (!n || typeof n.ready !== 'function') return Promise.resolve();
  try {
    if (n.ready()) return Promise.resolve();
  } catch {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener('evsiu-native-ready', done);
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(done, maxMs);
    window.addEventListener('evsiu-native-ready', done);
  });
}

/** The shell's measured capabilities, or null (then detect.ts probes the browser engine as usual). */
/** the Zidoo's debugging check: null = not this box (or an older app); else its last answer ("off", "pending", "silent", "AUTH"...) */
export function nativeDebugProbe(): string | null {
  const n = native();
  if (!n?.setDebugProbe) return null;
  try {
    const c = JSON.parse(n.capabilities()) as { native?: { deviceClass?: string; detail?: { adbLocal?: unknown } } };
    if (c.native?.deviceClass !== 'zidoo') return null;
    return typeof c.native.detail?.adbLocal === 'string' ? c.native.detail.adbLocal : null;
  } catch {
    return null;
  }
}

export function setNativeDebugProbe(on: boolean): void {
  try {
    native()?.setDebugProbe?.(on);
  } catch {
    /* an older app */
  }
}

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
const withAdsParam = (u: string): string => `${u}${u.includes('?') ? '&' : '?'}ads=1`;

/**
 * What the native player needs to run your ads on a live channel (Player.tsx does the same in the page): the ad list, and `overLive`
 * (always true here: the only ads on a live channel are the covers of the channel's own breaks, played back to back until the break
 * ends). Only for an app that advertises `ads:1`, only while Settings turn ads on and the folder has ads.
 * No `pre` / `everyMin`: there is no ad on tune-in and none by the clock. An installed app from before that change reads a spec without
 * them as pre = 0, everyMin = 0, so it behaves the same (it only needs `overLive`), which is why no new feature flag was needed.
 */
export function nativeAds(st: Partial<Settings>, list: AdInfo[] | undefined): { list: AdInfo[]; overLive: true } | undefined {
  if (!hasNativeAds() || !liveAdsActive(st) || !list?.length) return undefined;
  // (durSec: the native player picks ads that fit the time left in a break with a known length; an older app ignores it)
  return { list: list.map(absAd), overLive: true };
}
/**
 * Would the web player run ads before or inside this film or episode? Mirrors Player.tsx: `adsOn = settings.ads`, then one ad before it
 * (`adsPre` on) and one at planned seams (`adsEvery` not Never). The native player does the same itself when the app advertises `adsvod:1`.
 */
export function vodAdsActive(st: Partial<Settings>): boolean {
  return !!st.ads && ((st.adsPre ?? 0) >= 1 || (st.adsEvery ?? 0) !== 0);
}

/**
 * What the native player needs to run your ads in a film or episode: the ad list, `pre` (1 = one ad before the picture) and `everyMin`
 * (0 never, -1 automatic by running time, else minutes between mid-roll ads; the app plans the seams with the same rules as
 * shared/ad-breaks.ts from the chapters and segments it already gets). Only for an app that advertises `adsvod:1`.
 */
export function nativeVodAds(st: Partial<Settings>, list: AdInfo[] | undefined): { list: AdInfo[]; overLive: false; pre: 0 | 1; everyMin: number; perBreak?: number } | undefined {
  if (!hasNativeVodAds() || !vodAdsActive(st) || !list?.length) return undefined;
  // perBreak: Settings > Ads per break, as stored (unset is left out of the JSON; the app reads that as 1 and clamps the rest to 1-3)
  return { list: list.map(absAd), overLive: false, pre: (st.adsPre ?? 0) >= 1 ? 1 : 0, everyMin: st.adsEvery ?? 0, perBreak: st.adsPerBreak };
}
/** same language, ignoring the variant ('pt-br' ~ 'pt') */
const sameBase = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && a.toLowerCase().split('-')[0] === b.toLowerCase().split('-')[0];
/** an ad for the app: its URL made absolute; the rest as the server sent it (durSec for the fit rule; the app ignores what it does not read) */
const absAd = (a: AdInfo): AdInfo => ({ ...a, url: abs(a.url) });
const absTrack = (t: Track): Track => (t.url ? { ...t, url: abs(t.url) } : t);
/** URL() percent-encodes the braces of a `{index}` template: keep the placeholder literal */
const programme = nativeProgram;
const absTemplate = (u: string): string => abs(u.replace('{index}', '__IDX__')).replace('__IDX__', '{index}');

/**
 * Hand a started session to the native player. Returns false (the web player plays it) when there is no shell, for
 * trailers/extras, for live channels unless the app advertises `live:1` and the channel needs neither your ads nor the venue
 * overlay (liveGate.ts: those are DOM overlays that stay in the web player), or when the shell refuses the spec. When the native player closes: the next episode's play route (Next Episode / credits) or back.
 */
export function handOffToNative(s: PlaybackSession, source: CinemaSource, nav: NavigateFunction, opts?: NativeHandoffOpts): boolean {
  const n = native();
  if (!n) return false;
  // a native zap is waiting for this answer: if the web player takes the channel, the waiting native player is closed
  const zapping = zapPending;
  zapPending = false;
  const decline = (): false => {
    if (zapping) {
      try {
        n.closePlayer?.();
      } catch {
        /* the player closes itself after its own timeout */
      }
    }
    return false;
  };
  if (s.live) {
    if (liveNativeBlock(s, source.getSettings(), hasNativeLive(), Date.now(), hasNativeAds())) return decline();
  } else if (s.ephemeral) return decline();
  const subIdx = opts?.subtitleIndex?.(s) ?? -1;
  const withParty = !s.live && partyOn();
  if (withParty && !(nativeFeatures().has('party:1') && n.party)) return decline();
  const ads = s.live ? nativeAds(source.getSettings(), opts?.ads) : nativeVodAds(source.getSettings(), opts?.ads);
  const spec = {
    v: 1,
    // a channel whose own breaks are covered is requested with `ads=1`, so the relay tags them (`#EXT-X-EVSIU-AD`); the native player reads the tags
    url: abs(ads?.overLive ? withAdsParam(s.url) : s.url),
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
    // (in the order the TV app lists them)
    audioTracks: inYourOrder(s.audioTracks, opts?.yourLang),
    subtitleTracks: inYourOrder(s.subtitleTracks.filter((t) => !t.translated || t.index === subIdx || sameBase(t.language, opts?.yourLang)), opts?.yourLang, true).map(absTrack),
    audioIndex: s.audioIndex ?? s.audioChoice?.index,
    // the web player's default: a full track in the subtitle language (the original-language rule: only when the audio isn't in your language), else off
    subtitleIndex: subIdx,
    segments: s.segments,
    next: s.next ? { titleId: s.next.titleId, episodeId: s.next.episodeId, label: s.next.label } : undefined,
    // the web player asks only when Settings say so and not when arriving by Next / autoplay / Start over
    // (a live channel has no resume point)
    resumePrompt: !s.live && s.startSec > 5 && (opts ? opts.askResume : true),
    audioOut: s.audioOut,
    prev: s.prev ? { titleId: s.prev.titleId, episodeId: s.prev.episodeId, label: s.prev.label } : undefined,
    chapters: s.chapters,
    frameRate: s.frameRate,
    trickplay: s.trickplay ? { ...s.trickplay, urlTemplate: absTemplate(s.trickplay.urlTemplate) } : undefined,
    live: s.live
      ? {
          channelId: s.live.channelId,
          number: s.live.number,
          name: s.live.name,
          now: programme(s.live.now),
          next: programme(s.live.next),
          channels: (opts?.lineup ?? []).map((c) => ({ id: c.id, number: c.number, name: c.name })),
          safeStart: !!s.liveSafeStart,
          // a game is linked or the programme is sports: the app draws the broadcast-style ad parts (icon, lower-third, banner) over the ads
          sports: isSportsLive(s.live),
          // only for apps that answer them (livectl:1): an older app ignores unknown fields anyway, but then it has nothing to ask with
          ...(hasNativeLiveCtl() ? { ctl: true, logoUrl: logoUrl(s.live.logo, abs), startOverId: s.live.startOverId, favorite: !!s.live.favorite } : {}),
        }
      : undefined,
    ads,
    // a party plays films and episodes natively only on apps that carry it through (party:1); others keep the web player
    ...(withParty ? { party: true } : {}),
    // the app keeps its own copy of the place (SpotKeeper.kt), but not of a play nobody is watching
    ...(s.untracked ? { untracked: true } : {}),
    prefs: opts
      ? {
          flow: opts.flow,
          autoplayNext: opts.settings.autoplayNext,
          // the streak counts this advance too (Player.tsx playNext)
          stillWatching: nativeStreak + 1 >= opts.settings.stillWatchingAfter,
          subtitleSize: opts.settings.subtitleSize,
          subtitleStyle: opts.settings.subtitleStyle,
          audioLang: opts.audioLang,
        }
      : undefined,
  };
  let accepted = false;
  try {
    accepted = n.play(JSON.stringify(spec));
  } catch {
    accepted = false;
  }
  if (!accepted) return decline();

  let party: NativeParty | null = null;
  if (withParty) {
    const episodeId = new URLSearchParams(location.search).get('episode');
    void import('../party/native').then((m) => {
      if (w.__evsiuNativeEvent !== onEvent) return; // the player closed before the module arrived
      party = m.attachNative({ session: s, source, episodeId, send: (j) => n.party?.(j), closePlayer: () => n.closePlayer?.(), nav });
      // the player may have started (or paused) while the party module was still loading: hand that over now
      if (early) party.progress(early.pos, early.playing);
      early = null;
    });
  }
  let early: { pos: number; playing: boolean } | null = null;

  let next: NativeEvent['next'];
  let prev: NativeEvent['prev'];
  let auto = false;
  let reset = false;
  let fault: { pos: number; reason: string; recover: 'resession' | 'remux' | 'web'; audioIndex?: number } | null = null;
  // "Prepare the next episode" (default On): the native player's clock drives it, as the web player's does in Player.tsx
  const ahead = s.live ? null : nativeNextAhead(source, s, opts?.settings.prepareNext !== false);
  const report = (pos: number, ev: 'start' | 'progress' | 'pause' | 'stop') => void source.reportPlayback(s, pos, ev).catch(() => {});
  const answer = (o: object) => {
    try {
      n.liveUpdate?.(JSON.stringify(o));
    } catch {
      /* the player closed meanwhile */
    }
  };
  const onEvent = (json: string) => {
    let e: NativeEvent;
    try {
      e = JSON.parse(json) as NativeEvent;
    } catch {
      return;
    }
    if (e.playSessionId !== s.playSessionId) return;
    // the player opened after its page was left (an app that could not call it back in time): close it
    if (dropped) {
      if (e.type === 'closed') delete w.__evsiuNativeEvent;
      else if (e.type === 'start' || e.type === 'progress') n.closePlayer?.();
      return;
    }
    w.__evsiuNativeLast = e;
    if (e.type !== 'progress') crumb(`n:${e.type}`, e.type === 'error' ? `${e.code ?? ''} ${e.recover ?? ''}` : Math.round(e.positionSec));
    // the native player's faults reach the BFF log (the Fire TV has no devtools): what failed, where, live or not, and what happens next
    if (e.type === 'error' && e.audioIndex === undefined) sendClientLog('native-error', { code: e.code, message: (e.message ?? '').slice(0, 200), pos: Math.round(e.positionSec), live: !!s.live, recover: e.recover ?? null, protocol: s.protocol, quality: s.quality });
    if (withParty && (e.type === 'start' || e.type === 'progress' || e.type === 'pause' || (e.type === 'party' && e.act === 'pos' && e.playing !== undefined))) {
      const playing = e.type === 'party' ? !!e.playing : e.type !== 'pause';
      if (party) {
        if (e.type !== 'party') party.progress(e.positionSec, playing);
      } else early = { pos: e.positionSec, playing };
    }
    switch (e.type) {
      case 'audio':
        if (typeof e.audioIndex === 'number') opts?.onAudio?.(e.audioIndex);
        break;
      case 'party':
        if (e.act) party?.event({ act: e.act, positionSec: e.positionSec, playing: e.playing, emoji: e.emoji });
        break;
      case 'start':
      case 'pause':
      case 'stop':
        report(e.positionSec, e.type);
        break;
      case 'progress':
        nativeFaults = 0; // it played well for a while
        report(e.positionSec, e.type);
        ahead?.progress(e.positionSec);
        break;
      case 'ended':
        if (e.next) {
          next = e.next;
          auto = e.auto ?? true;
        }
        break;
      case 'error':
        if (e.next) next = e.next;
        if (e.recover === 'resession' && typeof e.audioIndex === 'number' && opts?.onFault) {
          // an audio-language pick, not a failure: no fault count, no fallback to the web player
          fault = { pos: e.positionSec, reason: 'audio switch', recover: 'resession', audioIndex: e.audioIndex };
        } else if (e.recover && opts?.onFault) {
          nativeFaults++;
          // the native player keeps failing: the web player (H.264-only when it was a decode fault) takes it from here
          fault = { pos: e.positionSec, reason: e.message ?? e.code ?? 'native playback error', recover: e.recover === 'web' || nativeFaults > MAX_NATIVE_FAULTS ? 'web' : e.recover === 'remux' ? 'remux' : 'resession' };
        }
        break;
      case 'zap':
        // live: the viewer tuned another channel with the native keys. This session is over (the native player sent its stop first);
        // the channel route starts the new session here and hands it back to the waiting native player
        if (e.channelId) {
          delete w.__evsiuNativeEvent;
          zapPending = true;
          nativeStreak = 0;
          nav(`/play/${encodeURIComponent(e.channelId)}?channel=1`, { replace: true });
        }
        break;
      case 'startover':
        // live: Start over from the programme's recording (LiveBar's button): same hand-over as a zap
        if (e.startOverId) {
          delete w.__evsiuNativeEvent;
          zapPending = true;
          nativeStreak = 0;
          nav(`/play/${encodeURIComponent(e.startOverId)}?restart=1`, { replace: true });
        }
        break;
      case 'guide':
        if (s.live) {
          const channelId = s.live.channelId;
          void source
            .getLiveGuide({ hours: 3 })
            .then((channels) => {
              const snap = guideSnapshot(channels, channelId, Date.now());
              if (snap) answer({ type: 'guide', channelId, ...snap });
            })
            .catch(() => {});
        }
        break;
      case 'record':
        if (e.programId) {
          const programId = e.programId;
          void recordToggle(source, { programId, title: e.title ?? 'this programme', on: !!e.on, timerId: e.timerId }).then((r) => answer({ type: 'record', programId, ...r }));
        }
        break;
      case 'favorite':
        // live (ctl): the native bar's round star; the answer flips it there and shows the message
        if (e.channelId) {
          const channelId = e.channelId;
          const name = s.live?.channelId === channelId ? s.live.name : (e.title ?? 'This channel');
          void favoriteToggle(source, { channelId, name, on: !!e.on }).then((r) => {
            if (r.ok) {
              forgetLineup();
              opts?.onLiveChange?.();
            }
            answer({ type: 'favorite', channelId, ...r });
          });
        }
        break;
      case 'closed':
        // one line per play in the server log ("play-report"): what really decoded and reached the TV and soundbar
        if (e.report) sendClientLog('play-report', { ...e.report, live: !!s.live, protocol: s.protocol, quality: s.quality });
        if (e.next) {
          next = e.next;
          auto = e.auto ?? auto;
        }
        if (e.prev) prev = e.prev;
        if (e.reset) reset = true;
        delete w.__evsiuNativeEvent;
        ahead?.stop();
        party?.close();
        if (fault && opts?.onFault) {
          opts.onFault(fault);
        } else if (next) {
          if (reset) nativeStreak = 0;
          else if (auto) nativeStreak++;
          else nativeStreak = 0;
          nav(`/play/${encodeURIComponent(next.titleId)}?episode=${encodeURIComponent(next.episodeId)}&flow=1`, { replace: true });
        } else if (prev) {
          nativeStreak = 0;
          nav(`/play/${encodeURIComponent(prev.titleId)}?episode=${encodeURIComponent(prev.episodeId)}&restart=1`, { replace: true });
        } else {
          nativeStreak = 0;
          if (opts?.onExit) opts.onExit();
          else leavePlay(nav);
        }
        break;
    }
  };
  const handedAt = Date.now();
  let dropped = false;
  dropPending = () => {
    if (dropped || w.__evsiuNativeEvent !== onEvent) return;
    dropped = true;
    crumb('n:dropped');
    ahead?.stop();
    party?.close();
    const at = w.__evsiuNativeLast?.playSessionId === s.playSessionId ? w.__evsiuNativeLast.positionSec : s.startSec;
    report(at, 'stop');
    n.closePlayer?.();
  };
  w.__evsiuNativeEvent = onEvent;
  // the app's safety net: it is back on screen with no player open, yet this page still waits for one (the player died, its last event
  // was lost, or it refused the play). The page then leaves the loading screen as if the player had closed
  w.__evsiuNativeGone = (why) => {
    if (w.__evsiuNativeEvent !== onEvent || dropped) return false;
    if (why === 'resume' && Date.now() - handedAt < GONE_MIN_MS) return false;
    const positionSec = w.__evsiuNativeLast?.playSessionId === s.playSessionId ? w.__evsiuNativeLast.positionSec : s.startSec;
    sendClientLog('native-gone', { why: why ?? '', pos: Math.round(positionSec), live: !!s.live });
    const say = (o: object) => onEvent(JSON.stringify({ playSessionId: s.playSessionId, positionSec, ...o }));
    if (why === 'refused') say({ type: 'error', code: 'REFUSED', message: 'the native player refused the play', recover: 'web' });
    say({ type: 'closed' });
    return true;
  };
  return true;
}

/** hand the signed-in session to the app's own home screen (Zidoo), so it shows this profile's Continue watching; "" = signed out */
export function shareNativeSession(id: string | null): void {
  try {
    native()?.setSession?.(id ?? '');
  } catch {
    /* an older app */
  }
}

/** test mode only (app/testMode.ts): run a command on the box as the TV app; false outside the TV app */
export function nativeShell(id: string, cmd: string): boolean {
  const n = native();
  if (!n || typeof n.shell !== 'function') return false;
  try { n.shell(id, cmd); return true; } catch { return false; }
}

/** test mode only: press one of the remote's keys inside the TV app */
export function nativeKey(name: string): boolean {
  const n = native();
  if (!n || typeof n.key !== 'function') return false;
  try { n.key(name); return true; } catch { return false; }
}
