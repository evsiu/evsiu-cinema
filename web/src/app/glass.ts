// "Glass lite": live backdrop-filter blur is one of the most expensive things a TV GPU can do. Lite mode swaps it for a
// translucent fill + specular border (and pre-blurred artwork where blur is part of the look). Auto-selected on Tizen,
// or low-end devices and browsers drawing without a graphics card (decided once at start, never from frame timing); Settings can force
// either mode.
export function lowEndDevice(): boolean {
  const n = navigator as Navigator & { deviceMemory?: number };
  // a TV layout (Fire TV stick at 4K, Tizen, webOS) never gets live backdrop blur in auto mode: one blurred layer at 3840x2160 costs more than the stick can spare
  return document.documentElement.classList.contains('layout-tv') || /Tizen|Web0S|SMART-TV|AFT\w|evsiuCinemaTV/i.test(navigator.userAgent) || (n.hardwareConcurrency ?? 8) <= 4 || (n.deviceMemory ?? 8) <= 2 || softwareRendering();
}

let software: boolean | undefined;
/**
 * The browser draws without a graphics card (Chrome's SwiftShader, Mesa llvmpipe, Windows' basic display driver): GPU acceleration is
 * off, blocklisted or missing, often on a home server's own desktop. Every blurred glass layer is then painted by the CPU: a friend's
 * fresh install scrolled at 12-20 fps in full glass and 60 fps in lite on such a Chrome (11 Dec 2026). Asked once per load.
 */
export function softwareRendering(): boolean {
  if (software !== undefined) return software;
  software = false;
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl') ?? c.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return software; // no WebGL says nothing certain (a privacy setting, an old browser)
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
    software = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Basic Render Driver/i.test(renderer);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    /* no canvas */
  }
  return software;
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
  // decided once from the device, never from a frame-time sample: the old "frames slower than 20 ms 2.5 s after load -> lite" check flipped
  // capable desktops to the matte lite look on a busy first second or a browser capping a tab at 30 fps (Edge efficiency mode), and back to
  // Liquid Glass on the next load (Edison, 10 Dec: "keeps switching from the liquid glass effect to matte"). TVs and weak hardware stay lite.
  set(lowEndDevice());
}
