// Art-fit sweep support: synthetic pictures of awkward shapes served in place of the image proxy (mock build, `?artTest=1`, web/src/art/procedural.ts),
// and the in-page measurement of every <img class="art">: distortion, crop, focal position, requested width. Each picture has a "face" (a circle whose
// top edge sits 3 % from the picture's top) so a crop that cuts heads is visible in the screenshots, and a frame so any crop at all is visible.
import type { Page } from '@playwright/test';
import sharp from 'sharp';
import { entryQuery, type Vp } from './sportsLayout';
import { expect } from '@playwright/test';

export interface Shape { name: string; w: number; h: number }
/** per variant, cycled by the title's hash: the normal picture, then the odd ones */
export const SHAPES: Record<string, Shape[]> = {
  poster: [{ name: 'poster-2x3', w: 600, h: 900 }, { name: 'poster-tall1x2', w: 500, h: 1000 }, { name: 'poster-square', w: 800, h: 800 }, { name: 'poster-tiny', w: 60, h: 90 }, { name: 'poster-wide239', w: 1200, h: 502 }],
  backdrop: [{ name: 'bd-16x9', w: 1920, h: 1080 }, { name: 'bd-wide239', w: 1920, h: 803 }, { name: 'bd-square', w: 1000, h: 1000 }, { name: 'bd-tiny', w: 160, h: 90 }, { name: 'bd-portrait', w: 600, h: 900 }],
  still: [{ name: 'still-16x9', w: 960, h: 540 }, { name: 'still-4x3', w: 800, h: 600 }, { name: 'still-square', w: 600, h: 600 }, { name: 'still-tiny', w: 80, h: 45 }, { name: 'still-wide239', w: 960, h: 402 }],
};
const hashStr = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; return h >>> 0; };
/** `force` = every picture of a variant gets this shape name (the sweep's "normal art" pass: a 16:9 backdrop with a head near its top edge) */
let forced: Record<string, string> = {};
export const forceShapes = (f: Record<string, string>) => { forced = f; };
export const shapeFor = (variant: string, seed: string): Shape => { const l = SHAPES[variant] ?? SHAPES.still; return l.find((x) => x.name === forced[variant]) ?? l[hashStr(seed) % l.length]; };
/** the first title of a kind that gets the normal (first) shape is index 0 of the cycle: the sweep needs every kind on screen, so the cycle is by hash, not by position */

const cache = new Map<string, Buffer>();
async function pic(s: Shape, label: string, w?: number): Promise<Buffer> {
  const key = `${s.name}|${w ?? 0}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { w: W, h: H } = s;
  const r = Math.max(4, Math.min(W, H) * 0.12);
  const cx = W / 2, cy = H * 0.03 + r; // the head's top edge is 3 % from the top of the picture
  const fs = Math.max(8, Math.min(W, H) * 0.06);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a5a8c"/><stop offset="1" stop-color="#7a3a5c"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <rect x="${W * 0.01}" y="${H * 0.01}" width="${W * 0.98}" height="${H * 0.98}" fill="none" stroke="#ffd23f" stroke-width="${Math.max(2, Math.min(W, H) * 0.012)}"/>
    <line x1="0" y1="0" x2="${W}" y2="${H}" stroke="rgba(255,255,255,.25)" stroke-width="2"/><line x1="${W}" y1="0" x2="0" y2="${H}" stroke="rgba(255,255,255,.25)" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="#f2c9a0" stroke="#000" stroke-width="${Math.max(1, r * 0.06)}"/>
    <circle cx="${cx - r * 0.35}" cy="${cy - r * 0.1}" r="${r * 0.1}" fill="#000"/><circle cx="${cx + r * 0.35}" cy="${cy - r * 0.1}" r="${r * 0.1}" fill="#000"/>
    <path d="M ${cx - r * 0.4} ${cy + r * 0.4} Q ${cx} ${cy + r * 0.75} ${cx + r * 0.4} ${cy + r * 0.4}" stroke="#000" stroke-width="${Math.max(1, r * 0.07)}" fill="none"/>
    <rect x="${W * 0.04}" y="${H * 0.9 - r * 0.5}" width="${r}" height="${r}" fill="#2ecc71"/>
    <text x="${W / 2}" y="${H * 0.55}" font-family="sans-serif" font-size="${fs}" fill="#fff" text-anchor="middle">${s.name}</text>
    <text x="${W / 2}" y="${H * 0.55 + fs * 1.3}" font-family="sans-serif" font-size="${fs * 0.7}" fill="#fff" text-anchor="middle">${W}x${H}</text></svg>`;
  let img = sharp(Buffer.from(svg));
  if (w && w < W) img = img.resize({ width: w }); // the proxy never enlarges
  const buf = await img.png().toBuffer();
  void label;
  cache.set(key, buf);
  return buf;
}

export interface ArtReq { variant: string; seed: string; shape: Shape; w?: number }
/** answer every /api/img request with a synthetic picture; the list records what was asked for */
export async function installArtRoutes(page: Page): Promise<ArtReq[]> {
  const log: ArtReq[] = [];
  await page.route(/\/api\/img\?/, async (route) => {
    const u = new URL(route.request().url());
    const src = u.searchParams.get('src') ?? '';
    const m = /^art:(poster|backdrop|still):(.+)$/.exec(src);
    if (!m) return route.continue();
    const shape = shapeFor(m[1], m[2]);
    const w = Number(u.searchParams.get('w')) || undefined;
    log.push({ variant: m[1], seed: m[2], shape, w });
    await route.fulfill({ status: 200, contentType: 'image/png', body: await pic(shape, m[2], w), headers: { 'cache-control': 'no-store' } });
  });
  return log;
}

export async function signInArt(page: Page, vp: Vp) {
  const q = `${entryQuery(vp)}&artTest=1`;
  // iteration without a 6-minute build: ART_CSS=<path> layers the current stylesheet over the built one (same rules, later in the cascade)
  if (process.env.ART_CSS) await page.addInitScript((css) => { const add = () => { const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); }; if (document.head) add(); else document.addEventListener('DOMContentLoaded', add); }, (await import('fs')).readFileSync(process.env.ART_CSS, 'utf8'));
  await page.goto(`/profiles?${q}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?${q}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible({ timeout: 90_000 });
}

export interface ImgInfo { src: string; where: string; kind: string; nat: [number, number]; box: [number, number]; fit: string; pos: string; ar?: string; stretched: boolean; req?: number; cssW: number; dpr: number; ownW: number }
/** every loaded <img class="art"> on screen (or near it): natural vs rendered size, object-fit / -position, whether it is stretched */
export async function measureArt(page: Page): Promise<ImgInfo[]> {
  return page.evaluate(() => {
    const out: any[] = [];
    const nm = (el: Element) => { const slot = el.closest('[data-testid]')?.getAttribute('data-testid') ?? ''; const cls = (el.closest('.card-art, .hero-art, .title-backdrop, .prepare-bg, .tile-preview-media') as HTMLElement | null)?.className ?? ''; return `${slot}|${String(cls).split(/\s+/).slice(0, 3).join('.')}|${String((el as HTMLElement).className).split(/\s+/).slice(0, 4).join('.')}`; };
    document.querySelectorAll<HTMLImageElement>('img.art').forEach((im) => {
      if (!im.complete || !im.naturalWidth) return;
      const r = im.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      const cs = getComputedStyle(im);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const fit = cs.objectFit;
      const natR = im.naturalWidth / im.naturalHeight;
      const boxR = im.offsetWidth / Math.max(1, im.offsetHeight);
      const stretched = (fit === 'fill' || fit === '' || fit === 'scale-down' && false) && Math.abs(natR / boxR - 1) > 0.03;
      const u = new URL(im.currentSrc || im.src, location.href);
      out.push({ src: u.searchParams.get('src') ?? u.pathname, where: nm(im), kind: u.searchParams.get('src')?.split(':')[1] ?? '', nat: [im.naturalWidth, im.naturalHeight], box: [Math.round(im.offsetWidth), Math.round(im.offsetHeight)], fit, pos: cs.objectPosition, ar: im.dataset.ar, stretched, req: Number(u.searchParams.get('w')) || undefined, cssW: im.offsetWidth, dpr: devicePixelRatio, ownW: im.naturalWidth });
    });
    return out;
  });
}
