// The Map's bubbles: the bubble loader's own ball (fx/swarmRender.ts with the loader's fx shader), drawn once per colour into a small
// canvas and reused. Used as a 2D sprite (canvas fallback) and as a three.js texture (TasteGraph3D).
import { createRenderer } from '../fx/swarmRender';
import type { RGB } from '../fx/swarm';

const SPRITE = 96;
const sprites = new Map<string, HTMLCanvasElement>();

export function hexToRgb(c: string): RGB {
  const m = c.match(/^rgb\((\d+),(\d+),(\d+)\)$/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const h = c.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const mix = (c: [number, number, number], t: [number, number, number], k: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(c[i]! + (t[i]! - c[i]!) * k)) as [number, number, number];

// The loader's own bubble: the swarm renderer (fx/swarmRender.ts with the loader's fx shader, fx/swarmFx.ts FS_FX) draws ONE ball on a
// small offscreen canvas per colour, and that picture is reused every frame. So the map's bubbles are the loader's bubbles, not a
// lookalike. Your titles are drawn vivid; picks are the same bubble, faded (they aren't yours yet).
type FxMod = typeof import('../fx/swarmFx');
let fxMod: FxMod | null = null;
let fxLoading: Promise<void> | null = null;
let bubbleCanvas: HTMLCanvasElement | null = null;
let bubbleRenderer: ReturnType<typeof createRenderer> | undefined;
export function loadBubbleFx(): Promise<void> {
  return (fxLoading ??= import('../fx/swarmFx').then((m) => void (fxMod = m)).catch(() => undefined));
}
function paletteOf(color: string): RGB[] {
  const [r, g, b] = hexToRgb(color);
  // the loader blends four tones of the title's hue across a ball: the colour, a lighter and a deeper one, and back
  return [[r, g, b], mix([r, g, b], [255, 255, 255], 0.28), mix([r, g, b], [0, 0, 0], 0.22), mix([r, g, b], [255, 255, 255], 0.12)];
}
export function bubbleSprite(color: string, solid: boolean): HTMLCanvasElement {
  const key = `${color}|${solid ? 1 : 0}|${fxMod ? 'fx' : 'flat'}`;
  const hit = sprites.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = cv.height = SPRITE;
  const x = cv.getContext('2d')!;
  // yours: the loader's bubble at full strength; a pick: the same bubble faint inside a crisp ring of its colour, so the two read
  // apart by shape and not only by brightness (Edison, 11 Dec: the faded dots were too hard to tell from the solid ones)
  const alpha = solid ? 1 : 0.2;
  if (bubbleRenderer === undefined) {
    bubbleCanvas = document.createElement('canvas');
    try {
      bubbleRenderer = createRenderer(bubbleCanvas, { gl: true, grid: 48, fs: fxMod?.FS_FX });
    } catch {
      bubbleRenderer = null;
    }
  }
  if (bubbleRenderer && bubbleCanvas) {
    bubbleRenderer.resize(SPRITE, 1);
    // one ball filling the canvas (the field's edge sits at r), with the loader's lively layers at its usual strength
    bubbleRenderer.draw([{ x: 0, y: 0, r: 0.46, c: 1.5 }], paletteOf(color), alpha, fxMod ? { live: 0.6, ph: 1.2, ring: 0 } : undefined);
    x.drawImage(bubbleCanvas, 0, 0, SPRITE, SPRITE);
  } else {
    x.globalAlpha = alpha;
    x.fillStyle = color;
    x.beginPath();
    x.arc(SPRITE / 2, SPRITE / 2, SPRITE / 2 - 2, 0, Math.PI * 2);
    x.fill();
  }
  if (!solid) {
    const c = hexToRgb(color);
    x.globalAlpha = 1;
    x.strokeStyle = rgba(mix(c, [255, 255, 255], 0.3), 0.95);
    x.lineWidth = SPRITE * 0.055;
    x.beginPath();
    x.arc(SPRITE / 2, SPRITE / 2, SPRITE * 0.42, 0, Math.PI * 2);
    x.stroke();
  }
  cv.dataset.look = fxMod ? 'fx' : 'flat';
  if (sprites.size > 400) sprites.delete(sprites.keys().next().value as string);
  sprites.set(key, cv);
  return cv;
}

export function glowSprite(color: string): HTMLCanvasElement {
  const key = `${color}|glow`;
  const hit = sprites.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = cv.height = SPRITE;
  const x = cv.getContext('2d')!;
  const g = x.createRadialGradient(SPRITE / 2, SPRITE / 2, 0, SPRITE / 2, SPRITE / 2, SPRITE / 2);
  const c = hexToRgb(color);
  g.addColorStop(0.3, rgba(c, 0.55));
  g.addColorStop(1, rgba(c, 0));
  x.fillStyle = g;
  x.fillRect(0, 0, SPRITE, SPRITE);
  sprites.set(key, cv);
  return cv;
}


const posters = new Map<string, Promise<HTMLCanvasElement | null>>();
/** the focused title's poster as a sprite: rounded corners and a thin rim in its colour (the node turns into its poster) */
export function posterSprite(url: string, color: string): Promise<HTMLCanvasElement | null> {
  const key = `${url}|${color}`;
  let p = posters.get(key);
  if (p) return p;
  p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    // decode off the main thread first: drawing an undecoded image decodes it synchronously (a dropped frame on a TV)
    img.onload = () => void (img.decode ? img.decode().catch(() => undefined) : Promise.resolve()).then(() => {
      const W = 160, H = 240, r = 14, b = 4;
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const x = cv.getContext('2d')!;
      const round = (i: number) => {
        x.beginPath();
        x.moveTo(r + i, i);
        x.arcTo(W - i, i, W - i, H - i, r);
        x.arcTo(W - i, H - i, i, H - i, r);
        x.arcTo(i, H - i, i, i, r);
        x.arcTo(i, i, W - i, i, r);
        x.closePath();
      };
      round(0);
      x.fillStyle = rgba(mix(hexToRgb(color), [255, 255, 255], 0.25), 1);
      x.fill();
      x.save();
      round(b);
      x.clip();
      // cover: fill the frame, crop the overflow
      const k = Math.max((W - 2 * b) / img.naturalWidth, (H - 2 * b) / img.naturalHeight);
      const w = img.naturalWidth * k, h = img.naturalHeight * k;
      x.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
      x.restore();
      resolve(cv);
    });
    img.onerror = () => resolve(null);
    img.src = url;
  });
  if (posters.size > 60) posters.delete(posters.keys().next().value as string);
  posters.set(key, p);
  return p;
}
