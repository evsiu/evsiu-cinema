// Subtitle renderers for formats a <track> can't show, so Jellyfin never has to burn them in:
// - PGS (Blu-ray bitmaps): parsed in JS (shared/subs/pgs.ts) and drawn on a canvas over the picture
// - ASS/SSA (styled): libass compiled to WebAssembly (@jellyfin/libass-wasm, as jellyfin-web uses), in a worker
import { activeCue, parsePgs, type PgsCue } from '../../../shared/subs/pgs';

export type Dispose = () => void;

/** The rectangle the video picture actually occupies inside the element (object-fit: contain letterboxing). */
function pictureRect(v: HTMLVideoElement): { x: number; y: number; w: number; h: number } {
  const cw = v.clientWidth;
  const ch = v.clientHeight;
  const vw = v.videoWidth || 16;
  const vh = v.videoHeight || 9;
  const s = Math.min(cw / vw, ch / vh);
  return { x: (cw - vw * s) / 2, y: (ch - vh * s) / 2, w: vw * s, h: vh * s };
}

export async function attachPgs(video: HTMLVideoElement, url: string): Promise<Dispose> {
  const buf = await (await fetch(url)).arrayBuffer();
  const cues: PgsCue[] = parsePgs(buf);
  const canvas = document.createElement('canvas');
  canvas.className = 'vp-subcanvas';
  canvas.dataset.testid = 'pgs-canvas';
  video.parentElement?.appendChild(canvas);
  const ctx = canvas.getContext('2d')!;
  let shown: PgsCue | undefined | null = null;
  let raf = 0;
  const draw = () => {
    raf = requestAnimationFrame(draw);
    const cue = activeCue(cues, video.currentTime);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(video.clientWidth * dpr);
    const h = Math.round(video.clientHeight * dpr);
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
    // bitmaps are authored for the PGS screen (e.g. 1920×1080), scaled into the picture area
    const r = pictureRect(video);
    const sx = (r.w / cue.screenWidth) * dpr;
    const sy = (r.h / cue.screenHeight) * dpr;
    for (const o of cue.objects) {
      const img = new ImageData(new Uint8ClampedArray(o.rgba), o.width, o.height);
      const tmp = document.createElement('canvas');
      tmp.width = o.width;
      tmp.height = o.height;
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      ctx.drawImage(tmp, r.x * dpr + o.x * sx, r.y * dpr + o.y * sy, o.width * sx, o.height * sy);
    }
    canvas.dataset.cue = String(cue.start);
  };
  draw();
  (window as unknown as { __evsiuPgs?: number }).__evsiuPgs = cues.length;
  return () => {
    cancelAnimationFrame(raf);
    canvas.remove();
  };
}

export async function attachAss(video: HTMLVideoElement, url: string): Promise<Dispose> {
  if (typeof WebAssembly === 'undefined' || typeof Worker === 'undefined') throw new Error('ASS rendering needs WebAssembly');
  const { default: SubtitlesOctopus } = (await import('@jellyfin/libass-wasm')) as unknown as { default: new (o: Record<string, unknown>) => { dispose(): void } };
  const base = `${import.meta.env.BASE_URL}libass/`;
  const r = new SubtitlesOctopus({
    video,
    subUrl: url,
    workerUrl: `${base}subtitles-octopus-worker.js`,
    legacyWorkerUrl: `${base}subtitles-octopus-worker-legacy.js`,
    fallbackFont: `${base}default.woff2`,
    // TV-friendly limits (jellyfin-web uses the same)
    libassMemoryLimit: 40,
    libassGlyphLimit: 40,
    targetFps: 24,
    prescaleFactor: 0.8,
    renderAhead: 90,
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
export function parseVtt(src: string): VttCue[] {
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
  const cues = parseVtt(await (await fetch(url)).text());
  const box = document.createElement('div');
  box.className = 'vp-avsub';
  box.dataset.testid = 'avplay-subs';
  box.style.cssText = 'position:absolute;left:10%;right:10%;bottom:9%;text-align:center;font-size:2.4rem;line-height:1.3;color:#fff;text-shadow:0 0 6px #000,0 2px 3px #000;white-space:pre-line;pointer-events:none;z-index:2';
  host.appendChild(box);
  let shown = '';
  const id = setInterval(() => {
    const t = media.currentTime;
    const text = cues.filter((c) => c.start <= t && t < c.end).map((c) => c.text).join('\n');
    if (text !== shown) box.textContent = shown = text;
  }, 200);
  return () => {
    clearInterval(id);
    box.remove();
  };
}
