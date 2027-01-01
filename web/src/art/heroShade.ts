// How strong the hero's text shade has to be for THIS picture (zl-black-glass.css, .hero .scrim-left, --hero-shade).
// The hero used to darken every picture by the same heavy amount so that white copy survived the brightest one. Now the part of the picture
// under the title, meta line and buttons is sampled once per slide (a 32x20 read) and the shade follows its brightness: a night scene keeps nearly all
// of its picture, a white sky gets the full shade behind the copy.
// It is read from the 96 px copy of the picture, which the page asks for anyway for its hue (fx/titleHue.ts). A canvas can't use the picture the browser has
// decoded for the screen: reading from the big one decoded all of it a second time, on the main thread, just as the page came in (31 Dec 2026: 40-110 ms of
// a Fire TV's time per title, the longest stop in opening one).

/** shade strength (the scrim's opacity) for a picture whose bright parts under the copy reach `p` (0 black .. 1 white, encoded luma) */
export function shadeForLuma(p: number): number {
  if (!Number.isFinite(p)) return SHADE_DEFAULT;
  return Math.round(Math.min(1, Math.max(SHADE_MIN, SHADE_MIN + (p - 0.3) * 1.2)) * 100) / 100;
}
export const SHADE_MIN = 0.4;
/** before a picture is measured, or where it can't be (a tainted or undecodable image): the shade a mid-bright picture gets */
export const SHADE_DEFAULT = 0.75;

/** the `q` quantile (0..1) of a list of numbers */
export function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!;
}

/** encoded luma of RGBA bytes, one value per pixel */
export function lumas(px: ArrayLike<number>): number[] {
  const out: number[] = [];
  for (let k = 0; k + 3 < px.length; k += 4) if (px[k + 3]! > 8) out.push((0.2126 * px[k]! + 0.7152 * px[k + 1]! + 0.0722 * px[k + 2]!) / 255);
  return out;
}

/** where a box of the element's own size shows the picture: object-fit cover / contain with object-position, in picture pixels */
export function sourceRect(nat: { w: number; h: number }, box: { w: number; h: number }, fit: string, pos: [number, number], region: { x: number; y: number; w: number; h: number }) {
  const s = fit === 'contain' ? Math.min(box.w / nat.w, box.h / nat.h) : fit === 'fill' ? NaN : Math.max(box.w / nat.w, box.h / nat.h);
  const sx = Number.isNaN(s) ? box.w / nat.w : s;
  const sy = Number.isNaN(s) ? box.h / nat.h : s;
  const offX = (box.w - nat.w * sx) * pos[0];
  const offY = (box.h - nat.h * sy) * pos[1];
  const x0 = Math.max(0, (region.x - offX) / sx);
  const y0 = Math.max(0, (region.y - offY) / sy);
  const x1 = Math.min(nat.w, (region.x + region.w - offX) / sx);
  const y1 = Math.min(nat.h, (region.y + region.h - offY) / sy);
  return x1 - x0 < 1 || y1 - y0 < 1 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

const pct = (v: string, size: number, nat: number): number => {
  // object-position comes back as two lengths: "50% 8%" or "12px 30px"
  if (v.endsWith('%')) return parseFloat(v) / 100;
  const px = parseFloat(v);
  return Number.isFinite(px) && size !== nat ? px / (size - nat) : 0.5;
};

const cache = new Map<string, number>();
let canvas: HTMLCanvasElement | undefined;

/** the address of the 96 px copy of a sized picture (the one fx/titleHue.ts hueUrl asks for); undefined for a picture that has no sizes */
export function smallCopyOf(src: string): string | undefined {
  return src.includes('/api/img?') && /[?&]w=\d+/.test(src) ? src.replace(/([?&]w=)\d+/, (_, w: string) => `${w}96`).replace(/&r=\d+$/, '') : undefined;
}
const small = new Map<string, HTMLImageElement>();
/** the small copy, asked for once */
export function smallCopy(url: string): HTMLImageElement {
  let im = small.get(url);
  if (!im) {
    im = new Image();
    im.crossOrigin = 'anonymous'; // (as fx/artPalette.ts asks for it: one download for both)
    im.src = url;
    if (small.size > 12) small.delete(small.keys().next().value as string);
    small.set(url, im);
  }
  return im;
}

/** this picture's shade is known already */
export const knownShade = (img: HTMLImageElement): boolean => cache.has(img.currentSrc || img.src);

/** the shade for this hero picture under this copy block, or undefined when it can't be read (then the CSS default stays).
 *  `from`: the loaded smaller copy of the same picture to read it from */
export function measureShade(img: HTMLImageElement, copy: Element, from: HTMLImageElement = img): number | undefined {
  const src = img.currentSrc || img.src;
  if (!src || !img.naturalWidth || !from.naturalWidth) return undefined;
  const hit = cache.get(src);
  if (hit !== undefined) return hit;
  try {
    const ir = img.getBoundingClientRect();
    const cr = copy.getBoundingClientRect();
    if (ir.width < 2 || ir.height < 2) return undefined;
    const cs = getComputedStyle(img);
    const [px = '50%', py = '50%'] = cs.objectPosition.split(' ');
    const nat = { w: from.naturalWidth, h: from.naturalHeight };
    // the Ken Burns zoom changes the box a little; the share of the picture behind the copy is what counts
    const box = { w: img.offsetWidth || ir.width, h: img.offsetHeight || ir.height };
    const k = box.w / ir.width;
    const region = { x: (cr.left - ir.left) * k, y: (cr.top - ir.top) * k, w: cr.width * k, h: cr.height * k };
    const r = sourceRect(nat, box, cs.objectFit, [pct(px, box.w, nat.w), pct(py, box.h, nat.h)], region);
    if (!r) return undefined;
    canvas ??= document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 20;
    const ctx = canvas.getContext('2d', { willReadFrequently: true } as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null;
    if (!ctx) return undefined;
    ctx.clearRect(0, 0, 32, 20);
    ctx.drawImage(from, r.x, r.y, r.w, r.h, 0, 0, 32, 20);
    const v = shadeForLuma(quantile(lumas(ctx.getImageData(0, 0, 32, 20).data), 0.85));
    if (cache.size > 40) cache.clear();
    cache.set(src, v);
    return v;
  } catch {
    return undefined; // a cross-origin or undecodable picture: keep the default shade
  }
}
