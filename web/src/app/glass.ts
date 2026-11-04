// "Glass lite": live backdrop-filter blur is one of the most expensive things a TV GPU can do. Lite mode swaps it for a
// translucent fill + specular border (and pre-blurred artwork where blur is part of the look). Auto-selected on Tizen,
// low-end devices, or when the measured frame time exceeds 20 ms; Settings can force either mode.
export function lowEndDevice(): boolean {
  const n = navigator as Navigator & { deviceMemory?: number };
  // a TV layout (Fire TV stick at 4K, Tizen, webOS) never gets live backdrop blur in auto mode: one blurred layer at 3840x2160 costs more than the stick can spare
  return document.documentElement.classList.contains('layout-tv') || /Tizen|Web0S|SMART-TV|AFT\w|evsiuCinemaTV/i.test(navigator.userAgent) || (n.hardwareConcurrency ?? 8) <= 4 || (n.deviceMemory ?? 8) <= 2;
}

/** Median frame interval over ~1 s of rAF (cheap, runs once after first paint). */
function measureFrameMs(frames = 45): Promise<number> {
  return new Promise((resolve) => {
    const ts: number[] = [];
    const tick = (t: number) => {
      ts.push(t);
      if (ts.length < frames) requestAnimationFrame(tick);
      else {
        const d = ts.slice(1).map((x, i) => x - ts[i]).sort((a, b) => a - b);
        resolve(d[Math.floor(d.length / 2)]);
      }
    };
    requestAnimationFrame(tick);
  });
}

export function applyGlassMode(mode: 'auto' | 'full' | 'lite'): void {
  const html = document.documentElement;
  const set = (lite: boolean) => {
    html.classList.toggle('glass-lite', lite);
    html.dataset.glass = lite ? 'lite' : 'full';
    try {
      window.dispatchEvent(new Event('evsiu-glass')); // Effects (Auto) follows
    } catch {
      /* no window */
    }
  };
  if (mode !== 'auto') return set(mode === 'lite');
  set(lowEndDevice());
  if (!html.classList.contains('glass-lite')) {
    // after the first paints settle, check real frame pacing; slow → lite
    setTimeout(() => void measureFrameMs().then((ms) => ms > 20 && set(true)), 2500);
  }
}
