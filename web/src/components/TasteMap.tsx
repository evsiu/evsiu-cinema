// My List > Map: your titles and the picks they point at, as bubbles in slowly turning 3D space.
//
// The server lays the graph out (shared/catalog/taste-map.ts layout3d), so no device runs a simulation: this only projects ~80
// points and blits one cached sprite per bubble on a 2D canvas (works the same on Fire TV's WebView, Safari and desktop; no WebGL).
// Look: the loader's glossy bubbles in each title's own colour. Your titles are solid and vivid; picks are clear glass in their
// colour. Lines appear only for the bubble you're on, each labelled with the real reason ("Same director", "Heist").
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { TasteMapData, TasteMapNode } from '../../../shared/types';
import { Focusable } from '../nav/spatial';
import { artRaw, sizedUrl } from './art';
import { Art } from './ui';
import { titlePath } from './cards';
import { analysisFor, cachedAnalysis } from '../fx/artPalette';
import { contentPalette } from '../fx/loaderPalette';
import { blurhashColor } from '../art/placeholder';
import { isTvLayout } from '../app/layout';

type Dir = 'up' | 'down' | 'left' | 'right';
interface Proj { x: number; y: number; z: number; r: number; i: number }

const SPRITE = 96;
const sprites = new Map<string, HTMLCanvasElement>();

function hexToRgb(c: string): [number, number, number] {
  const m = c.match(/^rgb\((\d+),(\d+),(\d+)\)$/);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  const h = c.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const rgba = (c: [number, number, number], a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const mix = (c: [number, number, number], t: [number, number, number], k: number): [number, number, number] => [0, 1, 2].map((i) => Math.round(c[i]! + (t[i]! - c[i]!) * k)) as [number, number, number];

/** one bubble, drawn once per colour + kind and reused every frame (the loader's gel ball: lit top-left, deeper rim, a specular glint) */
function sprite(color: string, solid: boolean): HTMLCanvasElement {
  const key = `${color}|${solid ? 1 : 0}`;
  const hit = sprites.get(key);
  if (hit) return hit;
  const cv = document.createElement('canvas');
  cv.width = cv.height = SPRITE;
  const x = cv.getContext('2d')!;
  const c = hexToRgb(color);
  const R = SPRITE / 2 - 2;
  const cx = SPRITE / 2, cy = SPRITE / 2;
  const body = x.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx, cy, R);
  if (solid) {
    body.addColorStop(0, rgba(mix(c, [255, 255, 255], 0.55), 1));
    body.addColorStop(0.45, rgba(c, 1));
    body.addColorStop(1, rgba(mix(c, [0, 0, 0], 0.55), 1));
  } else {
    // clear glass: almost see-through in the middle, its colour gathering at the rim (Fresnel)
    body.addColorStop(0, rgba(mix(c, [255, 255, 255], 0.6), 0.16));
    body.addColorStop(0.62, rgba(c, 0.14));
    body.addColorStop(0.92, rgba(c, 0.55));
    body.addColorStop(1, rgba(mix(c, [255, 255, 255], 0.25), 0.85));
  }
  x.fillStyle = body;
  x.beginPath();
  x.arc(cx, cy, R, 0, Math.PI * 2);
  x.fill();
  const glint = x.createRadialGradient(cx - R * 0.38, cy - R * 0.45, 0, cx - R * 0.38, cy - R * 0.45, R * 0.42);
  glint.addColorStop(0, `rgba(255,255,255,${solid ? 0.75 : 0.9})`);
  glint.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = glint;
  x.beginPath();
  x.arc(cx, cy, R, 0, Math.PI * 2);
  x.fill();
  if (sprites.size > 400) sprites.delete(sprites.keys().next().value as string);
  sprites.set(key, cv);
  return cv;
}

function glow(color: string): HTMLCanvasElement {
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

const FALLBACK = '#7aa7ff';
/** the title's own colour: the vivid loader colour of its poster's hue (blurhash average first, the sampled poster when it arrives) */
function useNodeColors(nodes: TasteMapNode[]): string[] {
  const urls = useMemo(() => nodes.map((n) => { const raw = artRaw(n.title.poster); return raw ? sizedUrl(raw, 92) : undefined; }), [nodes]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    let i = 0;
    // six at a time: the posters are tiny, but a TV shouldn't fetch 80 at once
    const next = (): void => {
      if (!live || i >= urls.length) return;
      const u = urls[i++];
      if (!u || cachedAnalysis(u)) return next();
      void analysisFor(u).then(() => { if (live) setTick((t) => t + 1); next(); });
    };
    for (let k = 0; k < 6; k++) next();
    return () => { live = false; };
  }, [urls]);
  return useMemo(() => nodes.map((n, i) => {
    const a = cachedAnalysis(urls[i]);
    if (a) return contentPalette(a, null)[0]!;
    const img = n.title.poster;
    const bh = img.kind === 'url' ? blurhashColor(img.blurhash) : undefined;
    return bh ? vividOf(hexToRgb(bh)) : FALLBACK;
  }), [nodes, urls, tick]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** the loader's vivid colour for an average colour (a blurhash's DC term) */
function vividOf([r, g, b]: [number, number, number]): string {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, d = mx - mn;
  let h = 210;
  if (d > 0.04) {
    const R = r / 255, G = g / 255, B = b / 255;
    h = mx === R ? 60 * (((G - B) / d) % 6) : mx === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
  }
  const avgHex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  return contentPalette({ hue: (h + 360) % 360, gray: d <= 0.04, avgL: 0, avgHex }, null)[0]!;
}

function roleLine(n: TasteMapNode, data: TasteMapData, i: number): string {
  if (n.role === 'seed') return n.signal === 'favourite' ? 'A favourite of yours' : n.signal === 'list' ? 'On My List' : n.signal === 'started' ? 'You started this' : 'You watched this';
  const from = data.edges.filter((e) => e.b === i).sort((a, b) => b.w - a.w).slice(0, 2).map((e) => data.nodes[e.a]!.title.title);
  return from.length ? `Because you liked ${from.join(' and ')}` : 'Picked for you';
}

export function TasteMap({ data }: { data: TasteMapData }) {
  const nav = useNavigate();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const colors = useNodeColors(data.nodes);
  const first = useMemo(() => Math.max(0, data.nodes.findIndex((n) => n.role === 'pick')), [data]);
  const [sel, setSel] = useState(first);
  const selRef = useRef(sel);
  selRef.current = sel;
  const proj = useRef<Proj[]>([]);
  const cam = useRef({ yaw: 0, pitch: -0.18, zoom: 1, targetYaw: 0, targetPitch: -0.18, drag: false, lastInput: 0 });
  const dirty = useRef(true);
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  useEffect(() => void (dirty.current = true), [colors, sel]);

  // turn the selected bubble towards you
  useEffect(() => {
    const p = data.nodes[sel]?.pos;
    if (!p) return;
    const c = cam.current;
    let t = -Math.atan2(p[0], p[2]);
    while (t - c.yaw > Math.PI) t -= Math.PI * 2;
    while (t - c.yaw < -Math.PI) t += Math.PI * 2;
    c.targetYaw = t;
    // and tip the view so it sits near the middle, not at the top or bottom edge
    c.targetPitch = Math.max(-0.7, Math.min(0.7, Math.atan2(p[1], Math.hypot(p[0], p[2]) + 0.6)));
  }, [sel, data]);

  useEffect(() => {
    const cv = canvas.current, box = wrap.current;
    if (!cv || !box) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const tv = isTvLayout();
    const still = tv || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dpr = Math.min(window.devicePixelRatio || 1, tv ? 1.5 : 2);
    let W = 0, H = 0;
    const size = () => {
      W = box.clientWidth;
      H = box.clientHeight;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      dirty.current = true;
    };
    size();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(size) : null;
    ro?.observe(box);
    let raf = 0;
    let last = performance.now();
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(64, now - last);
      last = now;
      const c = cam.current;
      const dy = c.targetYaw - c.yaw;
      const dp = c.targetPitch - c.pitch;
      if (Math.abs(dy) > 0.0005 || Math.abs(dp) > 0.0005) {
        c.yaw += dy * Math.min(1, dt / 220);
        c.pitch += dp * Math.min(1, dt / 220);
        dirty.current = true;
      } else if (!still && !c.drag && now - c.lastInput > 5000) {
        // a slow drift when nobody is steering (desktop / phone only: a TV holds still and spends nothing)
        c.yaw += dt * 0.00006;
        c.targetYaw = c.yaw;
        dirty.current = true;
      }
      if (!dirty.current) return;
      dirty.current = false;
      draw();
    };
    const draw = () => {
      const c = cam.current;
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      const kx = Math.min(W * 0.42, H * 0.95) * c.zoom, ky = H * 0.42 * c.zoom;
      const base = Math.max(9, Math.min(W, H) / 36);
      const out: Proj[] = data.nodes.map((n, i) => {
        const [x0, y0, z0] = n.pos;
        const x1 = x0 * cy + z0 * sy, z1 = -x0 * sy + z0 * cy;
        const y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp;
        const persp = 4 / (4 - z2);
        return { x: W / 2 + x1 * kx * persp, y: H / 2 + y2 * ky * persp, z: z2, r: base * persp * (0.7 + 0.55 * n.score) * (i === selRef.current ? 1.4 : 1), i };
      });
      proj.current = out;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const s = selRef.current;
      const mine = data.edges.filter((e) => e.a === s || e.b === s);
      const order = [...out].sort((a, b) => a.z - b.z);
      const cols = colorsRef.current;
      for (const p of order) {
        const n = data.nodes[p.i]!;
        ctx.globalAlpha = 0.42 + 0.58 * Math.max(0, Math.min(1, (p.z + 1) / 2));
        if (p.i === s) {
          ctx.globalAlpha = 1;
          // the bubble you're on glows in its own colour (no white ring: selections never get a white border)
          ctx.drawImage(glow(cols[p.i] ?? FALLBACK), p.x - p.r * 1.9, p.y - p.r * 1.9, p.r * 3.8, p.r * 3.8);
        }
        ctx.drawImage(sprite(cols[p.i] ?? FALLBACK, n.role === 'seed'), p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      }
      ctx.globalAlpha = 1;
      // lines only for the bubble you're on, over the bubbles so a crowded corner never hides them
      ctx.lineCap = 'round';
      for (const e of mine) {
        const a = out[e.a]!, b = out[e.b]!;
        ctx.strokeStyle = `rgba(255,255,255,${0.18 + 0.4 * e.w})`;
        ctx.lineWidth = 1 + 1.5 * e.w;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      // the reason on each of the selected bubble's lines, at its middle
      ctx.font = `300 ${Math.max(11, Math.round(base * 0.95))}px Jost, system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const placed: [number, number, number, number][] = [];
      for (const e of [...mine].sort((x, y) => y.w - x.w).slice(0, 6)) {
        // the label sits along the line, away from the selected bubble, and never on top of another label
        const me = out[s]!, other = out[e.a === s ? e.b : e.a]!;
        const mx = me.x + (other.x - me.x) * 0.62, my = me.y + (other.y - me.y) * 0.62;
        const w = ctx.measureText(e.why).width + 14;
        const h = Math.max(18, base * 1.5);
        const box: [number, number, number, number] = [mx - w / 2, my - h / 2, w, h];
        if (Math.hypot(other.x - me.x, other.y - me.y) < me.r + other.r + h) continue;
        if (placed.some((q) => box[0] < q[0] + q[2] && q[0] < box[0] + box[2] && box[1] < q[1] + q[3] && q[1] < box[1] + box[3])) continue;
        placed.push(box);
        ctx.fillStyle = 'rgba(0,0,0,0.55)';
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(mx - w / 2, my - h / 2, w, h, h / 2) : ctx.rect(mx - w / 2, my - h / 2, w, h);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fillText(e.why, mx, my + 0.5);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, [data]);

  const pick = (dir: Dir): boolean => {
    const ps = proj.current;
    const me = ps[selRef.current];
    if (!me) return false;
    const v = dir === 'left' ? [-1, 0] : dir === 'right' ? [1, 0] : dir === 'up' ? [0, -1] : [0, 1];
    let best = -1, bestCost = Infinity;
    for (const p of ps) {
      if (p.i === me.i) continue;
      const dx = p.x - me.x, dy = p.y - me.y;
      const along = dx * v[0]! + dy * v[1]!;
      if (along <= 4) continue;
      const across = Math.abs(dx * v[1]! - dy * v[0]!);
      if (across > along * 1.8) continue;
      const cost = along + across * 2.2;
      if (cost < bestCost) { bestCost = cost; best = p.i; }
    }
    if (best < 0) return false;
    cam.current.lastInput = performance.now();
    setSel(best);
    return true;
  };

  const hitAt = (e: React.PointerEvent): number => {
    const r = canvas.current!.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best = -1, bd = Infinity;
    for (const p of proj.current) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < Math.max(p.r, 14) && d < bd) { bd = d; best = p.i; }
    }
    return best;
  };
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const node = data.nodes[sel];
  const open = (i: number) => { const n = data.nodes[i]; if (n) nav(titlePath(n.title)); };

  return (
    <div className="taste-map" data-testid="taste-map">
      <Focusable
        as="div"
        focusKey="MAP-canvas"
        className="tm-stage"
        label={node ? `${node.title.title}. ${roleLine(node, data, sel)}. Arrows move between titles, OK opens it.` : 'Map'}
        testId="taste-map-stage"
        onEnter={() => open(sel)}
        onArrow={(dir) => !pick(dir as Dir)}
      >
        <div ref={wrap} className="tm-canvas-box">
          <canvas
            ref={canvas}
            onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, moved: false }; cam.current.drag = true; (e.target as Element).setPointerCapture?.(e.pointerId); }}
            onPointerMove={(e) => {
              const d = drag.current;
              if (d) {
                const dx = e.clientX - d.x, dy = e.clientY - d.y;
                if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
                if (d.moved) {
                  const c = cam.current;
                  c.yaw += dx * 0.006;
                  c.targetYaw = c.yaw;
                  c.pitch = Math.max(-1.1, Math.min(1.1, c.pitch + dy * 0.004));
                  c.targetPitch = c.pitch;
                  c.lastInput = performance.now();
                  d.x = e.clientX;
                  d.y = e.clientY;
                  dirty.current = true;
                }
                return;
              }
              const i = hitAt(e);
              canvas.current!.style.cursor = i >= 0 ? 'pointer' : 'grab';
            }}
            onPointerUp={(e) => {
              const d = drag.current;
              drag.current = null;
              cam.current.drag = false;
              if (d && !d.moved) {
                const i = hitAt(e);
                if (i < 0) return;
                cam.current.lastInput = performance.now();
                // first click selects (and shows its lines), a click on the selected bubble opens it
                if (i === selRef.current) open(i);
                else setSel(i);
              }
            }}
            onWheel={(e) => {
              const c = cam.current;
              c.zoom = Math.max(0.6, Math.min(2.4, c.zoom * Math.exp(-e.deltaY * 0.0012)));
              c.lastInput = performance.now();
              dirty.current = true;
            }}
          />
        </div>
      </Focusable>
      {node && (
        <div className="tm-card" data-testid="taste-map-card" onClick={() => open(sel)}>
          <Art image={node.title.poster} className="tm-poster" w={92} />
          <div className="tm-text">
            <div className="tm-title">{node.title.title}</div>
            <div className="tm-sub">{[node.title.year || null, node.title.kind === 'show' ? 'Series' : 'Film'].filter(Boolean).join(' · ')}</div>
            <div className="tm-why">{roleLine(node, data, sel)}</div>
          </div>
        </div>
      )}
      <div className="tm-key" aria-hidden="true">
        <span><i className="tm-dot solid" />Yours</span>
        <span><i className="tm-dot clear" />For you</span>
      </div>
    </div>
  );
}
