// Samples the live picture to find the ad window and the channel's marks (shared/ad-box.ts does the maths).
// The main video keeps playing under our ad, so it can be read at any time: the break starts at once, full picture, and the window
// settles in a second later. What was found is remembered per channel, so the next break starts in the right place.
import { confirmBox, detectAdBox, findBugs, type Frac, type Gray } from '../../../shared/ad-box';

export interface AdGeo { box: Frac | null; bugs: Frac[] }
const W = 128;
const H = 72;

export class AdSampler {
  private ring: Gray[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private canvas: HTMLCanvasElement | undefined;
  private broken = false;
  constructor(private video: () => HTMLVideoElement | null) {}

  private grab(): Gray | null {
    const v = this.video();
    if (this.broken || !v || v.readyState < 2 || v.videoWidth < 2) return null;
    try {
      const c = (this.canvas ??= Object.assign(document.createElement('canvas'), { width: W, height: H }));
      const x = c.getContext('2d', { willReadFrequently: true });
      if (!x) return null;
      x.drawImage(v, 0, 0, W, H);
      const d = x.getImageData(0, 0, W, H).data;
      const px = new Uint8ClampedArray(W * H);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) px[j] = (d[i]! * 77 + d[i + 1]! * 150 + d[i + 2]! * 29) >> 8;
      return { w: W, h: H, px };
    } catch {
      this.broken = true; // a picture the page may not read (a cross-origin stream): no measuring, the ad stays full-picture
      return null;
    }
  }

  /** keep the last few seconds of the programme: the marks that were already there before a break */
  startRing(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const v = this.video();
      if (!v || v.paused || document.hidden) return;
      const g = this.grab();
      if (!g) return;
      this.ring.push(g);
      if (this.ring.length > 6) this.ring.shift();
    }, 600);
  }
  stopRing(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
  private before: Gray[] = [];
  private history: (Frac | null)[] = [];
  private duringAll: Gray[] = [];
  /** a break starts: the frames of the programme just before it are kept for the marks, the ring stops, and the votes start over */
  begin(): void {
    this.before = this.ring.slice();
    this.history = [];
    this.duringAll = [];
    this.stopRing();
  }
  /**
   * One measurement of the break in progress (`ms` of frames, 8 of them). The window is trusted once two of the last three measurements
   * agree (shared/ad-box.ts `confirmBox`), so call it again every few seconds while the break runs. Marks (bugs) are the corner graphics
   * that stay still through ALL the frames taken during the break, across the ads that come and go, as well as before it.
   * undefined = nothing decided yet (keep what is shown), null = the picture cannot be read (the ad covers everything).
   */
  async measure(ms = 1500): Promise<AdGeo | null | undefined> {
    if (this.broken) return null;
    const during: Gray[] = [];
    const n = 8;
    for (let i = 0; i < n; i++) {
      await new Promise((r) => setTimeout(r, ms / n));
      const g = this.grab();
      if (g) during.push(g);
    }
    if (this.broken) return null;
    if (during.length < 4) return undefined;
    this.history.push(detectAdBox(during, this.before));
    this.duringAll.push(...during.filter((_g, i) => i % 2 === 0));
    while (this.duringAll.length > 24) this.duringAll.splice(1, 1); // keep the first frames (the start of the break) and the latest
    const box = confirmBox(this.history);
    if (box === undefined) return undefined;
    return { box, bugs: findBugs(this.before, this.duringAll, box) };
  }
  reset(): void { this.ring = []; this.before = []; this.history = []; this.duringAll = []; }
}

const KEY = (k: string) => `evsiu.adgeo:${k}`;
export function loadGeo(channel: string): AdGeo | null {
  try {
    const t = localStorage.getItem(KEY(channel));
    return t ? (JSON.parse(t) as AdGeo) : null;
  } catch { return null; }
}
export function saveGeo(channel: string, g: AdGeo): void {
  try { localStorage.setItem(KEY(channel), JSON.stringify(g)); } catch { /* storage may be unavailable */ }
}

/** the rectangle (in container pixels) a picture of videoW x videoH occupies when fitted inside w x h (object-fit: contain) */
export function frameRect(w: number, h: number, vw: number, vh: number): { x: number; y: number; w: number; h: number } {
  if (!(vw > 0 && vh > 0)) return { x: 0, y: 0, w, h };
  const s = Math.min(w / vw, h / vh);
  const fw = vw * s;
  const fh = vh * s;
  return { x: (w - fw) / 2, y: (h - fh) / 2, w: fw, h: fh };
}
