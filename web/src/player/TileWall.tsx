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

type Pal = { dark: [string, string]; line: string; seam: string; hi: string; face: [string, string, string]; glow: string; rim: string; veil: string };
const NIGHT: Pal = {
  dark: ['rgba(30,32,42,0.78)', 'rgba(12,13,19,0.86)'],
  line: 'rgba(255,255,255,0.07)',
  seam: 'rgba(4,5,9,0.9)',
  hi: 'rgba(255,232,200,0.7)',
  face: ['rgba(255,222,180,0.5)', 'rgba(255,170,96,0.2)', 'rgba(255,214,168,0.36)'],
  glow: '255,168,84',
  rim: 'rgba(255,190,120,0.55)',
  veil: 'rgba(10,11,16,0.34)',
};
const DAY: Pal = {
  dark: ['rgba(176,204,220,0.72)', 'rgba(128,162,182,0.78)'],
  line: 'rgba(10,60,90,0.12)',
  seam: 'rgba(24,52,74,0.5)',
  hi: 'rgba(255,255,255,0.95)',
  face: ['rgba(206,236,246,0.85)', 'rgba(96,160,190,0.4)', 'rgba(190,224,238,0.72)'],
  glow: '70,150,180',
  rim: 'rgba(60,130,160,0.5)',
  veil: 'rgba(214,230,238,0.22)',
};

const easeOutBack = (t: number) => { const c = 1.45; const x = t - 1; return 1 + (c + 1) * x * x * x + c * x * x; };
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

/** one block, drawn once: `kind` 'dark' (not reached yet), 'lit' (reached), 'rim' (clear glass, only the edge) */
function sprite(kind: 'dark' | 'lit' | 'rim', px: number, dpr: number, p: Pal, lite: boolean): HTMLCanvasElement {
  const s = Math.max(2, Math.round(px * dpr));
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const gap = Math.max(1, Math.round(1.5 * dpr));
  const x = gap, w = s - gap * 2, rad = s * 0.12;
  // the dark seam the block sits in
  g.fillStyle = p.seam;
  if (kind !== 'rim') g.fillRect(0, 0, s, s);
  g.save();
  rr(g, x, x, w, w, rad);
  g.clip();
  if (kind === 'dark') {
    const f = g.createLinearGradient(0, 0, s, s);
    f.addColorStop(0, p.dark[0]);
    f.addColorStop(1, p.dark[1]);
    g.fillStyle = f;
    g.fillRect(0, 0, s, s);
  } else if (kind === 'lit') {
    const f = g.createLinearGradient(0, 0, s, s);
    f.addColorStop(0, p.face[0]);
    f.addColorStop(0.52, p.face[1]);
    f.addColorStop(1, p.face[2]);
    g.fillStyle = 'rgba(12,13,19,0.55)';
    g.fillRect(0, 0, s, s);
    g.fillStyle = f;
    g.fillRect(0, 0, s, s);
    const r = g.createRadialGradient(s * 0.5, s * 0.55, 0, s * 0.5, s * 0.55, s * 0.62);
    r.addColorStop(0, `rgba(${p.glow},0.55)`);
    r.addColorStop(1, `rgba(${p.glow},0)`);
    g.fillStyle = r;
    g.fillRect(0, 0, s, s);
  }
  if (kind !== 'rim' && !lite) {
    // moulded relief on the back of the block: a diagonal rib pattern and a pressed X
    g.lineWidth = Math.max(1, dpr * 0.8);
    g.strokeStyle = p.line;
    const step = Math.max(5, Math.round(7 * dpr));
    g.beginPath();
    for (let k = -s; k < s * 2; k += step) { g.moveTo(k, 0); g.lineTo(k + s, s); }
    g.stroke();
    g.beginPath();
    g.moveTo(x + w * 0.2, x + w * 0.2); g.lineTo(x + w * 0.8, x + w * 0.8);
    g.moveTo(x + w * 0.8, x + w * 0.2); g.lineTo(x + w * 0.2, x + w * 0.8);
    g.strokeStyle = kind === 'lit' ? 'rgba(255,255,255,0.18)' : p.line;
    g.stroke();
  }
  g.restore();
  // bevel: light on the top-left rim, coloured light on the bottom-right
  g.lineWidth = Math.max(1, dpr);
  rr(g, x + 0.5, x + 0.5, w - 1, w - 1, rad);
  const b = g.createLinearGradient(0, 0, s, s);
  b.addColorStop(0, kind === 'dark' ? 'rgba(255,255,255,0.22)' : p.hi);
  b.addColorStop(0.3, 'rgba(255,255,255,0.04)');
  b.addColorStop(0.7, 'rgba(255,255,255,0.03)');
  b.addColorStop(1, kind === 'dark' ? 'rgba(255,255,255,0.08)' : p.rim);
  g.strokeStyle = b;
  g.stroke();
  if (kind === 'rim') { rr(g, 0.5, 0.5, s - 1, s - 1, rad + gap); g.strokeStyle = p.seam; g.globalAlpha = 0.6; g.stroke(); }
  return c;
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
    let sprites: { dark: HTMLCanvasElement; lit: HTMLCanvasElement; rim: HTMLCanvasElement } | null = null;
    let themeKey = '';
    let img: HTMLImageElement | null = null;
    let raf = 0;
    let lastDraw = 0;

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
      if (key === themeKey && sprites) return;
      themeKey = key;
      const p = palette();
      sprites = { dark: sprite('dark', cell, dpr, p, lite), lit: sprite('lit', cell, dpr, p, lite), rim: sprite('rim', cell, dpr, p, lite) };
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
      if (!sprites || !n) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      const s = sprites;
      const px = cell * dpr;
      const p = palette();
      // the picture, cover-fitted to the wall, for the lens
      let sc = 1, ox = 0, oy = 0;
      if (img && img.naturalWidth) {
        sc = Math.max(cv.width / img.naturalWidth, cv.height / img.naturalHeight);
        ox = (cv.width - img.naturalWidth * sc) / 2;
        oy = (cv.height - img.naturalHeight * sc) / 2;
      }
      let busy = false;
      for (let i = 0; i < n; i++) {
        const cx = (i % cols) * px, cy = Math.floor(i / cols) * px;
        // 1. the dark block is always the base
        ctx.globalAlpha = 1;
        const t0 = litAt[i];
        const lt = t0 < 0 ? 0 : clamp01((now - t0) / 380);
        const ct = clearAt[i] < 0 ? 0 : clamp01((now - clearAt[i]) / 450);
        if (ct < 1) ctx.drawImage(s.dark, cx, cy, px, px);
        if (t0 >= 0 && now < t0 + 380) busy = true;
        if (clearAt[i] >= 0 && now < clearAt[i] + 450) busy = true;
        // 2. the block lights: scale and fade in, then a slow breath
        if (lt > 0 && ct < 1) {
          const e = reduced ? 1 : easeOutBack(lt);
          const sz = px * (0.86 + 0.14 * e);
          const breath = reduced || lite || ct > 0 ? 1 : 0.93 + 0.07 * Math.sin(now / 900 + phase[i] * 6.283);
          ctx.globalAlpha = clamp01(lt * 1.4) * (1 - ct) * breath;
          ctx.drawImage(s.lit, cx + (px - sz) / 2, cy + (px - sz) / 2, sz, sz);
          // glint across a block that has just lit (Full only)
          if (!lite && !reduced && lt < 1) {
            const gx = cx + px * (-0.4 + 1.8 * lt);
            ctx.save();
            ctx.beginPath(); ctx.rect(cx, cy, px, px); ctx.clip();
            const gr = ctx.createLinearGradient(gx, cy, gx + px * 0.35, cy + px * 0.35);
            gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, `rgba(255,255,255,${0.55 * (1 - lt)})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.globalAlpha = 1; ctx.fillStyle = gr; ctx.fillRect(cx, cy, px, px);
            ctx.restore();
          }
        }
        // 3. the block turns clear: the picture comes up through a little lens, the rim stays as glass
        if (ct > 0) {
          const a = reduced ? 1 : ct * ct * (3 - 2 * ct);
          ctx.save();
          rr(ctx, cx + 1, cy + 1, px - 2, px - 2, px * 0.12);
          ctx.clip();
          if (img && img.naturalWidth) {
            const zoom = lite ? 1 : 1.07 - 0.07 * a;
            const sw = (px / sc) / zoom, sh = (px / sc) / zoom;
            const sx = (cx - ox) / sc + (px / sc - sw) / 2 + (lite ? 0 : (1 - a) * sw * 0.05);
            const sy = (cy - oy) / sc + (px / sc - sh) / 2 + (lite ? 0 : (1 - a) * sh * 0.05);
            ctx.globalAlpha = a;
            ctx.drawImage(img, sx, sy, sw, sh, cx, cy, px, px);
            ctx.globalAlpha = a;
            ctx.fillStyle = p.veil;
            ctx.fillRect(cx, cy, px, px);
          }
          ctx.restore();
          ctx.globalAlpha = a;
          ctx.drawImage(s.rim, cx, cy, px, px);
        }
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
      const breathing = !lite && !reduced && resolveStart < 0 && scheduled > 0;
      // the breath only needs ~24 fps
      if (breathing && now - lastDraw < 40 && !(litAt.some((v) => v > now - 400))) { more(); return; }
      lastDraw = now;
      const busy = draw(now);
      const pending = scheduled < litCount(live.current.progress, n, live.current.ready) || (live.current.ready && resolveStart < 0 && scheduled >= n);
      if (resolveStart >= 0 && !busy && !doneSent) { doneSent = true; setResolved(true); cleared.current?.(); }
      if (busy || pending || breathing) more();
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
