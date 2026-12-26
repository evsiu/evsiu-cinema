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
import type { MediaCaps } from '../../../shared/quality/caps';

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
  /** the page shows "Update" in its own top bar, so the app keeps its floating capsule away ("updbar:1") */
  updateInBar?(on: boolean): void;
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

/** is there a page of this app behind the one on screen? (history.length counts the pages before the app too) */
export function pagesBehind(): boolean {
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

const w = window as unknown as { evsiuNative?: EvsiuNative };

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

/**
 * The newer version waiting for this TV app, for the top bar (components/TabBar.tsx). Only in apps that leave the notice to the page
 * ("updbar:1"): an older one floats its own capsule over the bar, and two would be one too many. Asked once an hour at most.
 */
let barUpdate = false;
let barAsked = 0;
export async function updateForBar(): Promise<boolean> {
  await nativeReady();
  if (!nativeFeatures().has('updbar:1')) return false;
  try {
    native()?.updateInBar?.(true);
  } catch {
    return false;
  }
  if (Date.now() - barAsked < 3_600_000) return barUpdate;
  barAsked = Date.now();
  barUpdate = !!(await fetchAppUpdate())?.ready;
  return barUpdate;
}
export const updateForBarNow = () => barUpdate;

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
