// Samsung Tizen AVPlay engine (webapis.avplay), behind the same surface the player uses for <video>.
//
// Why: Tizen's <video>/MSE path is fine for SDR/HDR10, but the TV's own player (AVPlay) is the one Samsung documents
// for HDR10+ dynamic metadata, Dolby Atmos (E-AC-3 JOC) to the soundbar and 4K HEVC Main10 at high bitrates. It plays
// the BFF's stream URL itself (direct file or HLS), on the hardware video plane under the page.
//
// Guarded: only when `webapis.avplay` exists (the packaged Tizen app with the AVPlay privilege) AND the profile opted
// in (Player → Stream info → Playback engine). Everything else keeps <video> / hls.js. Mocked in e2e/c8-player.live.spec.ts.
//
// To verify on the S95 (not possible in CI): HDR10+ badge in the TV's info banner on an HDR10+ file; Atmos shown on
// the soundbar for an E-AC-3 JOC track (direct play); seek / pause / resume; the page over the video stays
// transparent (no black frame); Back returns to the title page and the video plane is released (close()).

/** the subset of Samsung's AVPlay API used here (Tizen 4+) */
export interface AVPlayApi {
  open(url: string): void;
  close(): void;
  prepareAsync(ok: () => void, err: (e: unknown) => void): void;
  play(): void;
  pause(): void;
  stop(): void;
  seekTo(ms: number, ok?: () => void, err?: (e: unknown) => void): void;
  getCurrentTime(): number;
  getDuration(): number;
  getState(): string;
  setDisplayRect(x: number, y: number, w: number, h: number): void;
  setDisplayMethod?(mode: string): void;
  setSpeed?(speed: number): void;
  setStreamingProperty?(key: string, value: string): void;
  setListener(l: AVPlayListener): void;
  /** every audio / video / text track of the stream: `extra_info` is a JSON string ({"language":"eng","channels":"6","fourCC":"EAC3",...}) */
  getTotalTrackInfo?(): AVPlayTrackInfo[];
  /** switch the audio (or text) track in place, without re-opening the stream */
  setSelectTrack?(type: 'AUDIO' | 'TEXT', index: number): void;
}

export interface AVPlayTrackInfo { index: number; type: 'VIDEO' | 'AUDIO' | 'TEXT' | string; extra_info?: string }
export interface AvAudioTrack { /** AVPlay's own track index (what setSelectTrack takes) */ index: number; /** ISO 639-2, lower-case, '' when the stream does not say */ lang: string; channels: number; codec: string }
export interface AudioWish { /** wanted language, any of 'en' / 'eng' / 'English-ish' codes lang3() understands */ lang?: string; /** the track's position among the title's audio tracks (tie-break when several share a language) */ ordinal?: number }

const L3: Record<string, string> = { en: 'eng', es: 'spa', fr: 'fre', de: 'ger', it: 'ita', ja: 'jpn', ko: 'kor', zh: 'chi', pt: 'por', fra: 'fre', deu: 'ger', zho: 'chi' };
/** ISO 639-1/-2 (B or T) → the 639-2/B code AVPlay and Jellyfin both use, lower-case; '' for unknown / undetermined */
export function langCode(l?: string): string {
  const x = (l ?? '').trim().toLowerCase().slice(0, 3);
  if (!x || x === 'und' || x === 'unk') return '';
  return L3[x] ?? x;
}

/** AVPlay's track list → its audio tracks (language, channels, codec read from the JSON in `extra_info`) */
export function parseAudioTracks(info: readonly AVPlayTrackInfo[] | undefined): AvAudioTrack[] {
  const out: AvAudioTrack[] = [];
  for (const t of info ?? []) {
    if (t.type !== 'AUDIO') continue;
    let x: { language?: string; channels?: string | number; fourCC?: string; codec?: string } = {};
    try { x = JSON.parse(t.extra_info ?? '{}') as typeof x; } catch { /* not JSON: language unknown */ }
    out.push({ index: t.index, lang: langCode(x.language), channels: Number(x.channels) || 0, codec: String(x.fourCC ?? x.codec ?? '') });
  }
  return out;
}

/**
 * Which of AVPlay's audio tracks to select for a wish: the one at the same position when it speaks the wanted language (several tracks
 * can share one), else the first in that language, else (no language wanted / none matches) nothing: the stream's own default stays.
 */
export function pickAvAudio(tracks: readonly AvAudioTrack[], wish: AudioWish): AvAudioTrack | null {
  if (tracks.length < 1) return null;
  const want = langCode(wish.lang);
  const at = wish.ordinal !== undefined ? tracks[wish.ordinal] : undefined;
  if (!want) return at ?? null; // language unknown for the wanted track: trust the position
  if (at && (at.lang === want || at.lang === '')) return at;
  return tracks.find((t) => t.lang === want) ?? null;
}

export interface AVPlayListener {
  onbufferingstart?(): void;
  onbufferingprogress?(percent: number): void;
  onbufferingcomplete?(): void;
  oncurrentplaytime?(ms: number): void;
  onstreamcompleted?(): void;
  onerror?(type: string): void;
  onevent?(type: string, data: string): void;
}

const PREF = 'evsiu.playerEngine';

function api(): AVPlayApi | null {
  try {
    const a = (window as unknown as { webapis?: { avplay?: AVPlayApi } }).webapis?.avplay;
    return a && typeof a.open === 'function' && typeof a.prepareAsync === 'function' ? a : null;
  } catch {
    return null;
  }
}

export const avplayAvailable = (): boolean => api() !== null;

export function preferAvPlay(): boolean {
  try {
    return localStorage.getItem(PREF) === 'avplay';
  } catch {
    return false;
  }
}

export function setPreferAvPlay(on: boolean): void {
  try {
    if (on) localStorage.setItem(PREF, 'avplay');
    else localStorage.removeItem(PREF);
  } catch {
    /* private mode: stays on <video> */
  }
}

/** AVPlay error strings → MediaError codes (2 network, 3 decode, 4 source) */
function mediaCode(type: string): number {
  if (/CONNECTION|NETWORK|TIMEOUT/i.test(type)) return 2;
  if (/NOT_SUPPORTED|INVALID_URI|NO_SUCH_FILE|UNSUPPORTED/i.test(type)) return 4;
  return 3;
}

/**
 * An HTMLVideoElement look-alike over AVPlay: currentTime / duration / paused / play() / pause() and the media events
 * the player listens to (loadedmetadata, durationchange, timeupdate, play, playing, pause, waiting, ended, error).
 */
export class AvPlayElement extends EventTarget {
  paused = true;
  ended = false;
  error: { code: number; message: string } | null = null;
  readonly textTracks = { length: 0 } as unknown as TextTrackList;
  private av: AVPlayApi;
  private t = 0;
  private dur = NaN;
  private prepared = false;
  private wantPlay = false;
  private rate = 1;
  private url = '';
  private resize = () => this.place();
  private wish: AudioWish | null = null;
  private chosen: number | null = null;

  constructor(private readonly host: HTMLElement) {
    super();
    const a = api();
    if (!a) throw new Error('AVPlay is not available');
    this.av = a;
  }

  private fire(type: string) {
    this.dispatchEvent(new Event(type));
  }

  private place() {
    // AVPlay's display rect is in the app's 1920×1080 coordinate space
    const r = this.host.getBoundingClientRect();
    const k = 1920 / Math.max(1, window.innerWidth);
    try {
      this.av.setDisplayRect(Math.round(r.left * k), Math.round(r.top * k), Math.round(r.width * k), Math.round(r.height * k));
    } catch {
      /* not open yet */
    }
  }

  get src(): string {
    return this.url;
  }
  set src(url: string) {
    this.url = url;
    try {
      this.av.open(url);
      this.av.setListener({
        onbufferingstart: () => this.fire('waiting'),
        onbufferingcomplete: () => {
          if (!this.paused) this.fire('playing');
        },
        oncurrentplaytime: (ms) => {
          this.t = ms / 1000;
          this.fire('timeupdate');
        },
        onstreamcompleted: () => {
          this.ended = true;
          this.paused = true;
          this.fire('ended');
        },
        onerror: (type) => {
          this.error = { code: mediaCode(String(type)), message: String(type) };
          this.fire('error');
        },
      });
      this.av.setDisplayMethod?.('PLAYER_DISPLAY_MODE_LETTER_BOX');
      this.place();
      window.addEventListener('resize', this.resize);
      // UHD over HLS needs the 4K mode switched on before prepare (ignored for a plain file)
      try {
        this.av.setStreamingProperty?.('SET_MODE_4K', 'TRUE');
      } catch {
        /* HD panel / not adaptive */
      }
    } catch (e) {
      this.error = { code: 4, message: (e as Error).message };
      queueMicrotask(() => this.fire('error'));
      return;
    }
    this.av.prepareAsync(
      () => {
        this.prepared = true;
        this.dur = this.av.getDuration() / 1000;
        if (this.wish) this.selectAudio(this.wish); // start on the language the title asked for, not the file's first track
        this.fire('loadedmetadata');
        this.fire('durationchange');
        if (this.t > 0) this.av.seekTo(Math.round(this.t * 1000));
        if (this.wantPlay) void this.play();
      },
      (e) => {
        this.error = { code: 4, message: String((e as { name?: string })?.name ?? e) };
        this.fire('error');
      },
    );
  }

  /** the language to start on (applied once the stream is prepared); the player sets it before `src` */
  preferAudio(w: AudioWish): void {
    this.wish = w;
    if (this.prepared) this.selectAudio(w);
  }

  /** the stream's audio tracks (empty before prepare / when AVPlay cannot list them) */
  audioTracks(): AvAudioTrack[] {
    try { return parseAudioTracks(this.av.getTotalTrackInfo?.()); } catch { return []; }
  }

  /** switch audio in place; false when this stream cannot (one track, no such language, API missing): the caller then restarts the stream */
  selectAudio(w: AudioWish): boolean {
    this.wish = w;
    if (!this.prepared || !this.av.setSelectTrack) return false;
    const tracks = this.audioTracks();
    if (tracks.length < 2) return false;
    const t = pickAvAudio(tracks, w);
    if (!t) return false;
    if (this.chosen === t.index) return true;
    try {
      this.av.setSelectTrack('AUDIO', t.index);
      this.chosen = t.index;
      this.fire('audiotrackchange');
      return true;
    } catch {
      return false;
    }
  }

  get currentTime(): number {
    return this.t;
  }
  set currentTime(sec: number) {
    this.t = Math.max(0, sec);
    if (!this.prepared) return;
    this.fire('seeking');
    this.av.seekTo(
      Math.round(this.t * 1000),
      () => {
        this.fire('seeked');
        this.fire('timeupdate');
      },
      () => this.fire('seeked'),
    );
  }

  get duration(): number {
    return this.dur;
  }

  get playbackRate(): number {
    return this.rate;
  }
  set playbackRate(r: number) {
    this.rate = r;
    try {
      this.av.setSpeed?.(r);
    } catch {
      /* AVPlay only takes some speeds for some streams */
    }
  }

  canPlayType(): CanPlayTypeResult {
    return '';
  }

  play(): Promise<void> {
    if (!this.prepared) {
      this.wantPlay = true;
      return Promise.resolve();
    }
    this.av.play();
    const was = this.paused;
    this.paused = false;
    this.ended = false;
    if (was) this.fire('play');
    this.fire('playing');
    return Promise.resolve();
  }

  pause(): void {
    this.wantPlay = false;
    if (!this.prepared || this.paused) return;
    this.av.pause();
    this.paused = true;
    this.fire('pause');
  }

  /** release the video plane (Back / unmount) */
  destroy(): void {
    window.removeEventListener('resize', this.resize);
    try {
      this.av.stop();
    } catch {
      /* already idle */
    }
    try {
      this.av.close();
    } catch {
      /* already closed */
    }
  }
}
