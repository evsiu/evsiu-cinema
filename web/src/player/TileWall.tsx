import { useEffect, useRef, useState } from 'react';
import { litCount, tileOrder } from '../../../shared/prepare-progress';
import { imageUrl } from '../art/procedural';
import { measureWidth, sizedUrl } from '../components/art';
import type { ImageRef } from '../../../shared/types';

/**
 * The Preparing screen's wall of glass blocks (Hermès Ginza). Every block is a real glass tile: a rounded, chamfered
 * face with moulded relief, a bevel and light from inside. Dark while its share of the progress hasn't happened yet,
 * lit when it has. When the title is ready every block turns clear in turn, with a small lens that magnifies the
 * backdrop picture through it, so the wall dissolves into the picture instead of wiping away.
 * One canvas, two pre-drawn sprites per theme, redrawn only while something moves.
 */
interface Props {
  /** 0..1 from shared/prepare-progress */
  progress: number;
  ready: boolean;
  /** the same title always lights the same way */
  seed: string;
  image?: ImageRef;
  /** the last block has cleared */
  onCleared?: () => void;
}

type Pal = { dark: [string, string]; line: string; seam: string; edgeHi: string; edgeLo: string; veil: number; veilClear: number; veilRgb: string; flash: string; plain: string };
const NIGHT: Pal = {
  dark: ['rgba(26,28,38,0.9)', 'rgba(9,10,15,0.94)'],
  line: 'rgba(255,255,255,0.05)',
  seam: 'rgb(5,6,10)',
  edgeHi: 'rgba(255,255,255,0.5)',
  edgeLo: 'rgba(255,214,170,0.22)',
  veil: 0.4,
  veilClear: 0.28,
  veilRgb: '8,9,14',
  flash: '255,236,206',
  plain: 'rgba(255,255,255,0.12)',
};
const DAY: Pal = {
  dark: ['rgba(168,198,214,0.9)', 'rgba(120,156,178,0.94)'],
  line: 'rgba(10,60,90,0.1)',
  seam: 'rgb(60,88,108)',
  edgeHi: 'rgba(255,255,255,0.9)',
  edgeLo: 'rgba(40,110,140,0.3)',
  veil: 0.12,
  veilClear: 0.06,
  veilRgb: '226,238,244',
  flash: '255,255,255',
  plain: 'rgba(255,255,255,0.35)',
};

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (t: number) => t * t * (3 - 2 * t);

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

interface Sprites {
  /** smoked glass block that has not been reached yet (face + frame) */
  dark: HTMLCanvasElement;
  /** the frame only: seam in the corners and between blocks, a bevel and an inner shadow; the middle is clear */
  frame: HTMLCanvasElement;
  /** the moulded back of a block: diagonal ribs and a pressed X, transparent, laid over the picture */
  relief: HTMLCanvasElement;
}

function blank(px: number, dpr: number): [HTMLCanvasElement, CanvasRenderingContext2D, number] {
  const s = Math.max(2, Math.round(px * dpr));
  const c = document.createElement('canvas');
  c.width = c.height = s;
  return [c, c.getContext('2d')!, s];
}

function sprites(px: number, dpr: number, p: Pal, lite: boolean): Sprites {
  // relief
  const [relief, rg, s] = blank(px, dpr);
  const gap = Math.max(1, Math.round(1.5 * dpr));
  const x = gap, w = s - gap * 2, rad = s * 0.1;
  if (!lite) {
    rg.save();
    rr(rg, x, x, w, w, rad);
    rg.clip();
    rg.lineWidth = Math.max(1, dpr * 0.8);
    rg.strokeStyle = 'rgba(255,255,255,0.1)';
    const step = Math.max(5, Math.round(7 * dpr));
    rg.beginPath();
    for (let k = -s; k < s * 2; k += step) { rg.moveTo(k, 0); rg.lineTo(k + s, s); }
    rg.stroke();
    rg.strokeStyle = 'rgba(0,0,0,0.12)';
    rg.beginPath();
    for (let k = -s; k < s * 2; k += step) { rg.moveTo(k + 1, 0); rg.lineTo(k + 1 + s, s); }
    rg.stroke();
    // the pressed X
    rg.lineWidth = Math.max(1, dpr);
    rg.strokeStyle = 'rgba(255,255,255,0.16)';
    rg.beginPath();
    rg.moveTo(x + w * 0.16, x + w * 0.16); rg.lineTo(x + w * 0.84, x + w * 0.84);
    rg.moveTo(x + w * 0.84, x + w * 0.16); rg.lineTo(x + w * 0.16, x + w * 0.84);
    rg.stroke();
    rg.strokeStyle = 'rgba(0,0,0,0.2)';
    rg.beginPath();
    rg.moveTo(x + w * 0.16 + 1.5, x + w * 0.16 + 1.5); rg.lineTo(x + w * 0.84 + 1.5, x + w * 0.84 + 1.5);
    rg.moveTo(x + w * 0.84 + 1.5, x + w * 0.16 + 1.5); rg.lineTo(x + w * 0.16 + 1.5, x + w * 0.84 + 1.5);
    rg.stroke();
    rg.restore();
  }
  // frame
  const [frame, fg] = blank(px, dpr);
  fg.fillStyle = p.seam;
  fg.beginPath();
  fg.rect(0, 0, s, s);
  if (typeof fg.roundRect === 'function') fg.roundRect(x, x, w, w, rad);
  else fg.rect(x, x, w, w);
  fg.fill('evenodd');
  // inner shadow: the glass is thick, edges fall away
  fg.save();
  rr(fg, x, x, w, w, rad);
  fg.clip();
  const sh = fg.createRadialGradient(s / 2, s / 2, s * 0.34, s / 2, s / 2, s * 0.72);
  sh.addColorStop(0, 'rgba(0,0,0,0)');
  sh.addColorStop(1, 'rgba(0,0,0,0.38)');
  fg.fillStyle = sh;
  fg.fillRect(0, 0, s, s);
  // the sheen of a thick pane: light falls across the face from the top-left
  const sn = fg.createLinearGradient(0, 0, s, s);
  sn.addColorStop(0, 'rgba(255,255,255,0.2)');
  sn.addColorStop(0.28, 'rgba(255,255,255,0.05)');
  sn.addColorStop(0.55, 'rgba(255,255,255,0)');
  sn.addColorStop(1, 'rgba(0,0,0,0.18)');
  fg.fillStyle = sn;
  fg.fillRect(0, 0, s, s);
  fg.restore();
  // bevel: a thin light edge top-left, a warm one bottom-right
  fg.lineWidth = Math.max(1, dpr);
  rr(fg, x + 0.5, x + 0.5, w - 1, w - 1, rad);
  const b = fg.createLinearGradient(0, 0, s, s);
  b.addColorStop(0, p.edgeHi);
  b.addColorStop(0.35, 'rgba(255,255,255,0.05)');
  b.addColorStop(0.65, 'rgba(255,255,255,0.03)');
  b.addColorStop(1, p.edgeLo);
  fg.strokeStyle = b;
  fg.stroke();
  // dark: a smoked face under the same frame
  const [dark, dg] = blank(px, dpr);
  const f = dg.createLinearGradient(0, 0, s, s);
  f.addColorStop(0, p.dark[0]);
  f.addColorStop(1, p.dark[1]);
  dg.fillStyle = f;
  dg.fillRect(0, 0, s, s);
  dg.drawImage(relief, 0, 0);
  dg.drawImage(frame, 0, 0);
  return { dark, frame, relief };
}

export function TileWall({ progress, ready, seed, image, onCleared }: Props) {
  const cleared = useRef(onCleared);
  cleared.current = onCleared;
  const wrap = useRef<HTMLCanvasElement>(null);
  const [total, setTotal] = useState(0);
  const [resolved, setResolved] = useState(false);
  const live = useRef({ progress, ready, seed });
  live.current = { progress, ready, seed };
  const kick = useRef<() => void>(() => {});
  const lit = total ? litCount(progress, total, ready) : 0;

  useEffect(() => {
    kick.current();
  }, [progress, ready]);

  const rawUrl = imageUrl(image);

  useEffect(() => {
    const cv = wrap.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const html = document.documentElement;
    const lite = html.classList.contains('glass-lite');
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, lite ? 1 : 1.5);
    const cell = lite ? 88 : 56;
    let cols = 0, rows = 0, W = 0, H = 0, n = 0;
    let order: Int32Array<ArrayBufferLike> = new Int32Array(0);
    let litAt = new Float32Array(0); // ms (performance.now) the block starts to light, -1 = not scheduled
    let clearAt = new Float32Array(0);
    let phase = new Float32Array(0);
    let scheduled = 0;
    let resolveStart = -1;
    let doneSent = false;
    let sp: Sprites | null = null;
    let themeKey = '';
    let img: HTMLImageElement | null = null;
    let raf = 0;

    if (rawUrl) {
      try {
        const im = new Image();
        im.decoding = 'async';
        im.onload = () => { img = im; kick.current(); };
        im.src = sizedUrl(rawUrl, measureWidth(cv, 1280));
      } catch { /* the wall dissolves to the plain backdrop instead */ }
    }

    const palette = () => (html.dataset.theme === 'day' ? DAY : NIGHT);
    const build = () => {
      const key = (html.dataset.theme === 'day' ? 'd' : 'n') + dpr;
      if (key === themeKey && sp) return;
      themeKey = key;
      const p = palette();
      sp = sprites(cell, dpr, p, lite);
    };

    const layout = () => {
      const r = cv.getBoundingClientRect();
      W = Math.max(1, Math.round(r.width));
      H = Math.max(1, Math.round(r.height));
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      const c2 = Math.max(4, Math.ceil(W / cell)), r2 = Math.max(3, Math.ceil(H / cell));
      if (c2 !== cols || r2 !== rows) {
        const prevLit = scheduled;
        cols = c2; rows = r2; n = cols * rows;
        order = tileOrder(live.current.seed, cols, rows);
        litAt = new Float32Array(n).fill(-1);
        clearAt = new Float32Array(n).fill(-1);
        phase = new Float32Array(n);
        for (let i = 0; i < n; i++) phase[i] = ((i * 2654435761) >>> 0) / 4294967296;
        scheduled = 0;
        resolveStart = -1;
        // blocks that were already lit stay lit across a resize (no re-play of the whole wall)
        const now = performance.now();
        for (let k = 0; k < Math.min(prevLit, n); k++) litAt[order[k]] = now - 1000;
        scheduled = Math.min(prevLit, n);
        setTotal(n);
      }
    };

    const schedule = (now: number) => {
      const { progress: pr, ready: rd } = live.current;
      const target = litCount(pr, n, rd);
      if (target > scheduled) {
        const cnt = target - scheduled;
        const span = reduced ? 0 : Math.min(900, 140 + cnt * 26);
        for (let k = 0; k < cnt; k++) litAt[order[scheduled + k]] = now + (cnt > 1 ? (k / (cnt - 1)) * span : 0) + (reduced ? 0 : (phase[order[scheduled + k]] * 70));
        scheduled = target;
      }
      if (rd && resolveStart < 0 && scheduled >= n) {
        let last = 0;
        for (let i = 0; i < n; i++) last = Math.max(last, litAt[i]);
        if (now >= last + (reduced ? 0 : 160)) {
          resolveStart = now;
          for (let k = 0; k < n; k++) clearAt[order[k]] = reduced ? now : now + (k / n) * 600 + phase[order[k]] * 120;
        }
      }
    };

    const draw = (now: number) => {
      if (!sp || !n) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      const px = cell * dpr;
      const p = palette();
      const has = !!img;
      const iw = img ? img.naturalWidth || 1600 : 1, ih = img ? img.naturalHeight || 900 : 1;
      // the picture cover-fitted to the whole wall; every block looks at its own piece of it through its own lens
      const sc = Math.max(cv.width / iw, cv.height / ih);
      const ox = (cv.width - iw * sc) / 2, oy = (cv.height - ih * sc) / 2;
      let busy = false;
      for (let i = 0; i < n; i++) {
        const cx = (i % cols) * px, cy = Math.floor(i / cols) * px;
        const t0 = litAt[i];
        const lt = t0 < 0 ? 0 : smooth(clamp01((now - t0) / 520));
        const ct = clearAt[i] < 0 ? 0 : smooth(clamp01((now - clearAt[i]) / 450));
        if (t0 >= 0 && now < t0 + 520) busy = true;
        if (clearAt[i] >= 0 && now < clearAt[i] + 450) busy = true;
        ctx.globalAlpha = 1;
        ctx.drawImage(sp.dark, cx, cy, px, px);
        if (lt <= 0) continue;
        // the lit block: the picture seen through it, magnified a little and shifted a little, differently for every block
        ctx.globalAlpha = lt;
        if (has && img) {
          const ph = phase[i], ph2 = ((i * 40503) % 1000) / 1000;
          const zoom = lite ? 1.04 : (1.08 + ph * 0.08) - (0.06 + ph * 0.04) * ct;
          const sw = px / sc / zoom, sh = px / sc / zoom;
          const shift = lite ? 0 : (1 - ct * 0.75) * 0.34;
          const sx = (cx - ox) / sc + (px / sc - sw) / 2 + (ph - 0.5) * sw * shift * 2;
          const sy = (cy - oy) / sc + (px / sc - sh) / 2 + (ph2 - 0.5) * sh * shift * 2;
          ctx.drawImage(img, sx, sy, sw, sh, cx, cy, px, px);
          ctx.fillStyle = `rgba(${p.veilRgb},${p.veil + (p.veilClear - p.veil) * ct})`;
          ctx.fillRect(cx, cy, px, px);
        } else {
          ctx.fillStyle = p.plain;
          ctx.fillRect(cx, cy, px, px);
        }
        if (!lite) { ctx.globalAlpha = lt * (0.75 - 0.4 * ct); ctx.drawImage(sp.relief, cx, cy, px, px); }
        // the block just came on: a short warm flash that fades, like a lamp behind glass
        if (!reduced && lt < 1) {
          ctx.globalAlpha = 0.14 * (1 - lt) * (1 - lt);
          ctx.fillStyle = `rgb(${p.flash})`;
          ctx.fillRect(cx, cy, px, px);
        }
        ctx.globalAlpha = lt;
        ctx.drawImage(sp.frame, cx, cy, px, px);
      }
      ctx.globalAlpha = 1;
      return busy;
    };

    let running = false;
    const frame = (t: number) => {
      raf = 0;
      running = false;
      const now = t || performance.now();
      schedule(now);
      const busy = draw(now);
      const pending = scheduled < litCount(live.current.progress, n, live.current.ready) || (live.current.ready && resolveStart < 0 && scheduled >= n);
      if (resolveStart >= 0 && !busy && !doneSent) { doneSent = true; setResolved(true); cleared.current?.(); }
      if (busy || pending) more();
    };
    const more = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(frame);
    };
    kick.current = () => { build(); more(); };

    layout();
    build();
    more();
    const ro = new ResizeObserver(() => { layout(); more(); });
    ro.observe(cv);
    const mo = new MutationObserver(() => { build(); more(); });
    mo.observe(html, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      kick.current = () => {};
    };
  }, [rawUrl, seed]);

  return <canvas ref={wrap} className="tile-wall" data-testid="tile-wall" data-lit={lit} data-total={total} data-resolved={resolved ? '1' : '0'} aria-hidden="true" />;
}
