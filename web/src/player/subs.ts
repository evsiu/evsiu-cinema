// Subtitle renderers for formats a <track> can't show, so Jellyfin never has to burn them in:
// - PGS (Blu-ray bitmaps): parsed in JS (shared/subs/pgs.ts) and drawn on a canvas over the picture
// - ASS/SSA (styled): libass compiled to WebAssembly (@jellyfin/libass-wasm, as jellyfin-web uses), in a worker
import { activeCue, parsePgs, type PgsCue } from '../../../shared/subs/pgs';
import { parseVtt as parseWindow, WIN_SEC, windowOf } from '../../../shared/subs/cuewindow';

export type Dispose = () => void;
/** what the lines at the playhead wait for: 'loading', or 'untranslated' when the server could not translate them (it is asked again), 'none' when no subtitle site has them; false: they are here */
export type SubsWait = 'loading' | 'untranslated' | 'none' | false;
export type OnWaiting = (waiting: SubsWait) => void;

/** The rectangle the video picture actually occupies inside the element (object-fit: contain letterboxing). */
function pictureRect(v: HTMLVideoElement, box: HTMLElement = v): { x: number; y: number; w: number; h: number } {
  const cw = box.clientWidth;
  const ch = box.clientHeight;
  const vw = v.videoWidth || 16;
  const vh = v.videoHeight || 9;
  const s = Math.min(cw / vw, ch / vh);
  return { x: (cw - vw * s) / 2, y: (ch - vh * s) / 2, w: vw * s, h: vh * s };
}

/** where the disc's subtitle screen sits over a picture: the same scale both ways, filling the picture's longer side, same centre */
export function pgsPlace(r: { x: number; y: number; w: number; h: number }, screen: { w: number; h: number }): { x: number; y: number; scale: number } {
  const scale = Math.max(r.w / (screen.w || 1920), r.h / (screen.h || 1080));
  return { x: r.x + (r.w - screen.w * scale) / 2, y: r.y + (r.h - screen.h * scale) / 2, scale };
}

/** `host`: the box the picture fills, for a player that is not a <video> (Samsung AVPlay draws under the page, so the canvas sits over it) */
export async function attachPgs(video: HTMLVideoElement, url: string, host?: HTMLElement): Promise<Dispose> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const cues = parsePgs(await res.arrayBuffer());
  (window as unknown as { __evsiuPgs?: number }).__evsiuPgs = cues.length;
  return drawPgs(video, () => cues, host);
}

/** the bitmaps of the windows read so far, as one list: the windows overlap, and a line can start in one and be wiped in another */
export function pgsParts(): { add(sup: ArrayBuffer | Uint8Array): void; cues: PgsCue[] } {
  const at = new Map<number, PgsCue>();
  const wiped = new Set<number>();
  const key = (t: number) => Math.round(t * 100);
  const list = {
    cues: [] as PgsCue[],
    add(sup: ArrayBuffer | Uint8Array) {
      for (const c of parsePgs(sup, (t) => wiped.add(t))) if (c.objects.length && !(at.get(key(c.start))?.end !== Infinity && at.has(key(c.start)))) at.set(key(c.start), c);
      const ends = [...wiped].sort((a, b) => a - b);
      const sorted = [...at.values()].sort((a, b) => a.start - b.start);
      // a line stays up until the screen is wiped or the next line comes, whichever window says so
      list.cues = sorted.map((c, i) => ({ ...c, end: Math.min(c.end, sorted[i + 1]?.start ?? Infinity, ends.find((t) => t > c.start) ?? Infinity) }));
    },
  };
  return list;
}

/** Blu-ray bitmaps read around the playhead, window by window (`<base>/<window>.sup`): shown at once instead of after a whole-film read */
export function attachPgsWindows(video: HTMLVideoElement, base: string, o: { onWaiting?: OnWaiting; host?: HTMLElement; fetchImpl?: typeof fetch } = {}): Dispose {
  const parts = pgsParts();
  const stop = loadWindows(video, (w) => `${base}/${w}.sup`, async (r) => parts.add(await r.arrayBuffer()), o);
  const undraw = drawPgs(video, () => parts.cues, o.host);
  return () => {
    stop();
    undraw();
  };
}

function drawPgs(video: HTMLVideoElement, list: () => PgsCue[], host?: HTMLElement): Dispose {
  const canvas = document.createElement('canvas');
  canvas.className = 'vp-subcanvas';
  canvas.dataset.testid = 'pgs-canvas';
  (host ?? video.parentElement)?.appendChild(canvas);
  const box = host ?? video;
  const ctx = canvas.getContext('2d')!;
  let shown: PgsCue | undefined | null = null;
  let raf = 0;
  const draw = () => {
    raf = requestAnimationFrame(draw);
    const cue = activeCue(list(), video.currentTime);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(box.clientWidth * dpr);
    const h = Math.round(box.clientHeight * dpr);
    const resized = canvas.width !== w || canvas.height !== h;
    if (cue === shown && !resized) return;
    shown = cue;
    if (resized) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    if (!cue) {
      canvas.dataset.cue = '';
      return;
    }
    // bitmaps are authored for the disc's screen (1920×1080), which a cropped file (3840×1600) no longer fills: one scale for both ways,
    // centred on the picture, so a wide film's lines keep their shape. What would fall below the player is lifted into it
    const at = pgsPlace(pictureRect(video, box), { w: cue.screenWidth, h: cue.screenHeight });
    const lift = Math.max(0, ...cue.objects.map((o) => at.y + (o.y + o.height) * at.scale - box.clientHeight));
    for (const o of cue.objects) {
      const img = new ImageData(new Uint8ClampedArray(o.rgba), o.width, o.height);
      const tmp = document.createElement('canvas');
      tmp.width = o.width;
      tmp.height = o.height;
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      ctx.drawImage(tmp, (at.x + o.x * at.scale) * dpr, (at.y + o.y * at.scale - lift) * dpr, o.width * at.scale * dpr, o.height * at.scale * dpr);
    }
    canvas.dataset.cue = String(cue.start);
  };
  draw();
  return () => {
    cancelAnimationFrame(raf);
    canvas.remove();
  };
}

/** `broke`: the drawing stopped by itself after it had begun (libass removes its canvas then) */
export async function attachAss(video: HTMLVideoElement, url: string, broke?: (why: string) => void): Promise<Dispose> {
  if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') throw new Error('ASS rendering needs WebAssembly');
  const { default: SubtitlesOctopus } = (await import('@jellyfin/libass-wasm')) as unknown as { default: new (o: Record<string, unknown>) => { dispose(): void } };
  // the whole track first (the server reads it out of the film): the caller shows the plain lines until this answers
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const subContent = await res.text();
  const base = `${import.meta.env.BASE_URL}libass/`;
  const r = new SubtitlesOctopus({
    video,
    subContent,
    workerUrl: `${base}subtitles-octopus-worker.js`,
    legacyWorkerUrl: `${base}subtitles-octopus-worker-legacy.js`,
    fallbackFont: `${base}default.woff2`,
    // TV-friendly limits (jellyfin-web uses the same)
    libassMemoryLimit: 40,
    libassGlyphLimit: 40,
    targetFps: 24,
    prescaleFactor: 0.8,
    renderAhead: 90,
    onError: (e: unknown) => broke?.(String((e as ErrorEvent)?.message || e)),
  });
  (window as unknown as { __evsiuAss?: boolean }).__evsiuAss = true;
  return () => {
    try {
      r.dispose();
    } catch {
      /* already gone */
    }
  };
}

/** WebVTT cue timing → seconds ("01:02:03.456" or "02:03.456") */
function vttTime(s: string): number {
  const p = s.trim().split(':').map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
}

export interface VttCue {
  start: number;
  end: number;
  text: string;
}

/** Minimal WebVTT parser: timings + text (tags stripped). Enough for the AVPlay path, which has no <track>. */
function parseVtt(src: string): VttCue[] {
  const out: VttCue[] = [];
  for (const block of src.replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const text = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
    if (text) out.push({ start: vttTime(a), end: vttTime(b.trim().split(/\s+/)[0]), text });
  }
  return out;
}

/**
 * WebVTT drawn as text over a media element that has no <track> support (Samsung AVPlay renders on the video plane;
 * the page draws the subtitles on top).
 */
export async function attachVttOverlay(media: { currentTime: number }, host: HTMLElement, url: string): Promise<Dispose> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const cues = parseVtt(await res.text());
  return drawText(media, host, () => cues);
}

/** the same, with the lines read around the playhead (attachCueWindows): shown at once instead of after a whole-film read */
export function attachCueOverlay(video: HTMLVideoElement, host: HTMLElement, base: string, o: CueWindowsOpts): Dispose {
  const cues: VttCue[] = [];
  const track = { mode: 'showing', cues: null, addCue: (c: VTTCue) => void cues.push({ start: c.startTime, end: c.endTime, text: c.text.replace(/<[^>]+>/g, '') }) } as unknown as TextTrack;
  const stop = attachCueWindows(video, base, { ...o, track });
  const undraw = drawText(video, host, () => cues);
  return () => {
    stop();
    undraw();
  };
}

function drawText(media: { currentTime: number }, host: HTMLElement, list: () => VttCue[]): Dispose {
  const box = document.createElement('div');
  box.className = 'vp-avsub';
  box.dataset.testid = 'avplay-subs';
  box.style.cssText = 'position:absolute;left:10%;right:10%;bottom:9%;text-align:center;font-size:2.4rem;line-height:1.3;color:#fff;text-shadow:0 0 6px #000,0 2px 3px #000;white-space:pre-line;pointer-events:none;z-index:2';
  host.appendChild(box);
  let shown = '';
  const id = setInterval(() => {
    const t = media.currentTime;
    const text = list().filter((c) => c.start <= t && t < c.end).map((c) => c.text).join('\n');
    if (text !== shown) box.textContent = shown = text;
  }, 200);
  return () => {
    clearInterval(id);
    box.remove();
  };
}

// ---- text subtitles window by window (server/src/playback/subwindow.ts) ----
// The cues around the playhead are fetched one short window at a time and added to a script-made text track, so a pick shows at
// once instead of after Jellyfin has read the whole film for the track. ::cue styling (font, shadow, size) applies as to a <track>.

/** one script track per video element and subtitle stream: addTextTrack can't be undone, so a stream picked again reuses its track */
const made = new WeakMap<HTMLVideoElement, Map<string, TextTrack>>();

/** while the control bar is up, text cues sit above it (as on Apple TV) instead of behind it: the line counted from the bottom */
const LIFT_LINE = -5;
const lifted = new WeakMap<HTMLVideoElement, boolean>();
const lineFor = (v: HTMLVideoElement): LineAndPositionSetting => (lifted.get(v) ? LIFT_LINE : 'auto');
export function setCueLift(video: HTMLVideoElement | null | undefined, lift: boolean): void {
  if (!video) return;
  lifted.set(video, lift);
  const line = lineFor(video);
  for (const tt of Array.from(video.textTracks)) {
    if (tt.mode !== 'showing') continue;
    for (const c of Array.from(tt.cues ?? [])) if ((c as VTTCue).line !== line) (c as VTTCue).line = line;
  }
}

/** the script track attachCueWindows made for this stream, if any */
export function cueTrackFor(video: HTMLVideoElement, base: string | undefined): TextTrack | undefined {
  return base ? made.get(video)?.get(base) : undefined;
}

export interface CueWindowsOpts {
  /** where the cues go instead of a text track of the video (Samsung AVPlay has none) */
  track?: TextTrack;
  label: string;
  lang: string;
  /** the first window has not arrived yet / has (false): the player may say "Subtitles loading" or that the translation failed */
  onWaiting?: OnWaiting;
  /** looked for on the subtitle sites while the title plays: the server may answer that nobody has them */
  online?: boolean;
  fetchImpl?: typeof fetch;
}

export function attachCueWindows(video: HTMLVideoElement, base: string, o: CueWindowsOpts): Dispose {
  let tracks = made.get(video);
  if (!tracks) made.set(video, (tracks = new Map()));
  let track = o.track ?? tracks.get(base);
  if (!track) {
    track = video.addTextTrack('subtitles', o.label, o.lang);
    tracks.set(base, track);
  }
  const tt = track;
  tt.mode = 'showing';
  const have = new Set<string>();
  for (const c of Array.from(tt.cues ?? [])) have.add(`${c.startTime}|${(c as VTTCue).text}`);
  const stop = loadWindows(video, (w) => `${base}/${w}.vtt`, async (r) => {
    for (const c of parseWindow(await r.text())) {
      const k = `${c.start}|${c.text}`;
      if (have.has(k)) continue;
      have.add(k);
      const cue = new VTTCue(c.start, c.end, c.text);
      cue.line = lineFor(video);
      tt.addCue(cue);
    }
  }, o);
  return () => {
    stop();
    tt.mode = 'disabled';
  };
}

/** windows asked for at once. A browser opens six connections to a server, and the picture and the sound need theirs (24 Dec, live: after
 *  a few jumps the abandoned windows of a cold film held four, and the next picture piece waited 7 to 10 s before it was even asked for) */
const AT_ONCE = 2;

/** asks for the windows around the playhead (the one it is in, then the next), each once, again after a failure; `take` stores an answer */
function loadWindows(video: HTMLVideoElement, urlOf: (w: number) => string, take: (r: Response) => Promise<void>, o: { onWaiting?: OnWaiting; online?: boolean; fetchImpl?: typeof fetch }): Dispose {
  const done = new Set<number>();
  const busy = new Map<number, AbortController>();
  const tries = new Map<number, number>();
  let stop = false;
  let waiting: SubsWait = false;
  const setWaiting = (w: SubsWait) => {
    if (w === waiting) return;
    waiting = w;
    o.onWaiting?.(w);
  };
  const f = o.fetchImpl ?? fetch;
  const load = (w: number) => {
    if (stop || done.has(w) || busy.has(w) || busy.size >= AT_ONCE || (tries.get(w) ?? 0) >= 5) return;
    const gone = new AbortController();
    busy.set(w, gone);
    tries.set(w, (tries.get(w) ?? 0) + 1);
    void f(urlOf(w), { signal: gone.signal })
      .then((r) => (r.ok ? (stop ? undefined : take(r)) : Promise.reject(new Error(String(r.status)))))
      .then(() => {
        if (stop) return;
        done.add(w);
        if (w === windowOf(video.currentTime)) setWaiting(false);
      })
      .catch((e: Error) => {
        if (gone.signal.aborted) return;
        if (!stop && w === windowOf(video.currentTime)) setWaiting(e.message === '502' ? 'untranslated' : e.message === '404' && o.online ? 'none' : 'loading');
        // it gives up on a window after a few quick tries, and starts over a little later (a translator that refused comes back)
        if ((tries.get(w) ?? 0) >= 5) setTimeout(() => !stop && (tries.delete(w), tick()), 30_000);
        // the NAS answered late or not at all: ask again shortly (a cold stretch of the file gets faster as it is cached)
        if (!stop) setTimeout(() => (busy.get(w) === gone && busy.delete(w), tick()), 2500);
        return;
      })
      .finally(() => {
        if (!done.has(w)) return;
        busy.delete(w);
        tick(); // the next one may have waited for this place
      });
  };
  /** a jump left these behind: they gave the browser's few connections to a place nobody watches, and the picture had to wait for one */
  const dropFar = () => {
    const now = windowOf(video.currentTime);
    for (const [w, gone] of busy) {
      if (w >= now && w <= now + 2) continue;
      busy.delete(w);
      tries.delete(w);
      gone.abort();
    }
  };
  const tick = () => {
    // mid-jump: onSeek asks for the target window once the jump settles
    if (stop || video.seeking) return;
    const t = video.currentTime;
    const w = windowOf(t);
    if (done.has(w)) setWaiting(false);
    load(w);
    load(w + 1);
    if (t - w * WIN_SEC > WIN_SEC / 2) load(w + 2);
  };
  tick();
  const slow = setTimeout(() => !stop && !done.has(windowOf(video.currentTime)) && setWaiting(waiting || 'loading'), 1500);
  // A jump: every window read is the server reading that stretch of the file, at the same moment the player needs the picture
  // there (Frankenweenie, 10 Dec: each jump also read two subtitle windows, 4-9 s each, from a cold file). So a drag that passes
  // through many positions asks for nothing until it settles, then only the window at the target; the next one follows on 'seeked'.
  let settle: ReturnType<typeof setTimeout> | undefined;
  const onSeek = () => {
    dropFar();
    if (!done.has(windowOf(video.currentTime))) setTimeout(() => !stop && !done.has(windowOf(video.currentTime)) && setWaiting(waiting || 'loading'), 1500);
    clearTimeout(settle);
    settle = setTimeout(() => !stop && load(windowOf(video.currentTime)), 250);
  };
  const onSeeked = () => {
    clearTimeout(settle);
    tick();
  };
  video.addEventListener('timeupdate', tick);
  video.addEventListener('seeking', onSeek);
  video.addEventListener('seeked', onSeeked);
  return () => {
    stop = true;
    for (const gone of busy.values()) gone.abort();
    clearTimeout(slow);
    clearTimeout(settle);
    video.removeEventListener('timeupdate', tick);
    video.removeEventListener('seeking', onSeek);
    video.removeEventListener('seeked', onSeeked);
    setWaiting(false);
  };
}
