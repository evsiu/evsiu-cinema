// My List > Map: your titles and the picks they point at, as bubbles in slowly turning 3D space.
//
// The server lays the graph out (shared/catalog/taste-map.ts layout3d), so no device runs a simulation: this only projects ~80
// points and blits one cached sprite per bubble on a 2D canvas (works the same on Fire TV's WebView, Safari and desktop; no WebGL).
// Look: the loader's glossy bubbles in each title's own colour. Your titles are solid and vivid; picks are clear glass in their
// colour. Lines appear only for the bubble you're on, each labelled with the real reason ("Same director", "Heist").
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { Graph3DHandle } from './TasteGraph3D';
import { useNavigate } from 'react-router-dom';
import type { TasteMapData, TasteMapNode } from '../../../shared/types';
import { Focusable } from '../nav/spatial';
import { artRaw, sizedUrl } from './art';
import { Art } from './ui';
import { titlePath } from './cards';
import { analysisFor, cachedAnalysis } from '../fx/artPalette';
import { titleColourArt } from '../fx/titleHue';
import { contentPalette } from '../fx/loaderPalette';
import { blurhashColor } from '../art/placeholder';
import { isTvLayout } from '../app/layout';
import { bubbleSprite as sprite, glowSprite as glow, hexToRgb, loadBubbleFx, posterSprite } from './tasteBubbles';
import { hueColor, placeInGalaxy } from './galaxyOverlay';
import { bubblesOn, FLOW_MS, flowsFor, formationEnd, formationPlan, formed, involved, popScale } from './tasteFlow';
import type { Galaxy, GalaxyNode } from '../../../shared/galaxy/types';
import { useApp } from '../app/context';

/** how many other titles a TV draws around yours */
const TV_DOTS = 1500;
const NO_NODES: TasteMapNode[] = [];

/** a TV's still region glow: the six largest regions near you as soft radial gradients behind the canvas */
function tvGlow(bg: { regions: { x: number; y: number; z: number; color: string }[] }): string {
  return bg.regions
    .filter((r) => Math.hypot(r.x, r.y, r.z) < 2.2)
    .slice(0, 6)
    .map((r) => `radial-gradient(circle at ${Math.round(50 + r.x * 32)}% ${Math.round(50 + r.y * 34)}%, ${r.color}2e 0, transparent 28%)`)
    .join(', ') || 'none';
}

type Dir = 'up' | 'down' | 'left' | 'right';

// the 3D engine (three.js) is its own chunk, fetched only when the Map opens on a device with WebGL2; others keep the 2D canvas
// the single-file demo and the Tizen package inline every chunk: they leave the 3D engine out (constant, so the bundler drops it)
const Graph3D = import.meta.env.VITE_DEMO === '1' || import.meta.env.VITE_TIZEN === '1' ? null : lazy(() => import('./TasteGraph3D'));
let gl2: boolean | null = null;
function hasWebGl2(): boolean {
  if (gl2 !== null) return gl2;
  try {
    if (new URLSearchParams(location.search).get('map') === '2d') return (gl2 = false);
    const c = document.createElement('canvas');
    const g = c.getContext('webgl2');
    gl2 = !!g;
    (g?.getExtension('WEBGL_lose_context') as { loseContext?: () => void } | null)?.loseContext?.();
  } catch {
    gl2 = false;
  }
  return gl2;
}
interface Proj { x: number; y: number; z: number; r: number; i: number }

const FALLBACK = '#7aa7ff';
/** the title's own colour: the vivid loader colour of its one colour picture (fx/titleHue titleColourArt; blurhash average first, the sampled picture when it arrives) */
function useNodeColors(nodes: TasteMapNode[]): string[] {
  const urls = useMemo(() => nodes.map((n) => { const raw = artRaw(titleColourArt(n.title)); return raw ? sizedUrl(raw, 96) : undefined; }), [nodes]);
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
    const img = titleColourArt(n.title) ?? n.title.poster;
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

export function TasteMap({ data: raw, galaxy }: { data: TasteMapData; galaxy?: Galaxy | null }) {
  const nav = useNavigate();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // TVs keep the light 2D canvas (Fire TV: 16.8 ms p95 at 6x CPU vs 67 ms for three.js); ?map=3d forces the 3D engine
  const three = useMemo(() => !!Graph3D && hasWebGl2() && (!isTvLayout() || new URLSearchParams(location.search).get('map') === '3d'), []);
  // in the galaxy: your titles sit where they are among all titles, in their taste region's colour, with the rest around them
  // (desktop / phone draw every title; a TV the nearest 1,500)
  const placed = useMemo(() => (galaxy ? placeInGalaxy(raw, galaxy, three ? Infinity : TV_DOTS) : null), [raw, galaxy, three]);
  const data = placed?.data ?? raw;
  const bgRef = useRef(placed?.bg);
  bgRef.current = placed?.bg;
  const sampled = useNodeColors(placed ? NO_NODES : data.nodes);
  const colors = placed?.colors ?? sampled;
  const [dot, setDot] = useState<{ i: number; node?: GalaxyNode | null } | null>(null);
  const { source } = useApp();
  const posters = useMemo(() => data.nodes.map((n) => { const raw = artRaw(n.title.poster); return raw ? sizedUrl(raw, 185) : undefined; }), [data]);
  // a click / tap on the map selects what it hit (TasteGraph3D / the canvas handlers); the stage's own activation (it is a Focusable,
  // whose click runs onEnter) must not also open the selected title: every click used to open the top pick (Edison, 11 Dec: "only opens Guardians")
  const lastPointer = useRef(0);
  const still = useMemo(() => isTvLayout() || matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  const g3 = useRef<Graph3DHandle | null>(null);
  const labelBox = useRef<HTMLDivElement>(null);
  // the reasons on the selected title's lines (3D): a handful of labels moved directly, never a React render per frame
  const setLabels = (ls: { x: number; y: number; text: string }[]) => {
    const el = labelBox.current;
    if (!el) return;
    while (el.children.length < ls.length) el.appendChild(document.createElement('span'));
    [...el.children].forEach((c, i) => {
      const l = ls[i];
      const h = c as HTMLElement;
      if (!l) { h.style.display = 'none'; return; }
      h.style.display = '';
      if (h.textContent !== l.text) h.textContent = l.text;
      h.style.transform = `translate(${Math.round(l.x)}px, ${Math.round(l.y)}px) translate(-50%, -50%)`;
    });
  };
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
  // when the selection last changed: its bubbles flow for a few rounds, then the map rests (nothing drawn while nothing moves)
  const selAt = useRef(performance.now());
  useEffect(() => void (selAt.current = performance.now()), [sel]);
  useEffect(() => void loadBubbleFx().then(() => void (dirty.current = true)), []);
  // the focused title's poster for the 2D view (3D loads its own)
  const posterCv = useRef<{ i: number; cv: HTMLCanvasElement } | null>(null);
  useEffect(() => {
    const url = posters[sel];
    if (three || !url) return;
    let live = true;
    // wait until the selection rests, so moving across many bubbles doesn't fetch and decode a poster for each
    const t = window.setTimeout(() => {
      void posterSprite(url, colors[sel] ?? FALLBACK).then((cv) => {
        if (live && cv) {
          posterCv.current = { i: sel, cv };
          dirty.current = true;
        }
      });
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [sel, posters, colors, three]);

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
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const openAt = performance.now();
    const plan = reduce ? new Map<number, number>() : formationPlan(data);
    const endForm = formationEnd(plan) + 200;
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
      const t = now - openAt;
      // the opening formation, then the selected title's flows (a TV runs them 3 rounds and rests; elsewhere they keep flowing)
      const flowing = (!reduce && t < endForm) || (!reduce && flowsFor(data, selRef.current).length > 0 && (!still || now - selAt.current < FLOW_MS * 3));
      if (!dirty.current && !flowing) return;
      dirty.current = false;
      draw(now);
    };
    const draw = (now = performance.now()) => {
      const t = now - openAt;
      const c = cam.current;
      const cy = Math.cos(c.yaw), sy = Math.sin(c.yaw), cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
      const kx = Math.min(W * 0.42, H * 0.95) * c.zoom, ky = H * 0.42 * c.zoom;
      const base = Math.max(9, Math.min(W, H) / 36);
      const out: Proj[] = data.nodes.map((n, i) => {
        const [x0, y0, z0] = n.pos;
        const x1 = x0 * cy + z0 * sy, z1 = -x0 * sy + z0 * cy;
        const y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp;
        const persp = 4 / (4 - z2);
        return { x: W / 2 + x1 * kx * persp, y: H / 2 + y2 * ky * persp, z: z2, r: base * persp * 0.95 * (i === selRef.current ? 1.4 : 1) * popScale(formed(plan, i, t)), i };
      });
      proj.current = out;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const bg = bgRef.current;
      if (bg) {
        // the taste regions' faint glow, then every other title as a dim dot (one fill per hue bucket: 1,500 dots in 12 fills)
        const P3 = (x0: number, y0: number, z0: number) => {
          const x1 = x0 * cy + z0 * sy, z1 = -x0 * sy + z0 * cy;
          const y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp;
          const persp = 4 / Math.max(0.5, 4 - z2);
          return [W / 2 + x1 * kx * persp, H / 2 + y2 * ky * persp, persp] as const;
        };
        // the regions' glow (desktop / phone: it turns with the map; a TV gets it as a still CSS backdrop instead,
        // a canvas glow per frame cost its frame budget)
        if (!tv) {
          ctx.globalAlpha = 0.16;
          for (const r of bg.regions.slice(0, 40)) {
            const [x, y, k] = P3(r.x, r.y, r.z);
            const rad = Math.min(400, Math.max(40, r.r * kx * k));
            if (x < -rad || y < -rad || x > W + rad || y > H + rad) continue;
            ctx.drawImage(glow(r.color), x - rad, y - rad, rad * 2, rad * 2);
          }
        }
        ctx.globalAlpha = 0.5;
        const dotR = Math.max(1, base * 0.09);
        for (let b = 0; b < 12; b++) {
          ctx.beginPath();
          let any = false;
          for (let k = bg.bucketStart[b]!; k < bg.bucketStart[b + 1]!; k++) {
            const [x, y, pk] = P3(bg.pos[3 * k]!, bg.pos[3 * k + 1]!, bg.pos[3 * k + 2]!);
            if (x < 0 || y < 0 || x > W || y > H) continue;
            const r = dotR * bg.size[k]! * pk;
            ctx.rect(x - r, y - r, r * 2, r * 2);
            any = true;
          }
          if (!any) continue;
          const [rr, gg, bb] = hueColor((b + 0.5) * 30, 0.7, 0.62);
          ctx.fillStyle = `rgb(${Math.round(rr * 255)},${Math.round(gg * 255)},${Math.round(bb * 255)})`;
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      const s = selRef.current;
      const mine = data.edges.filter((e) => e.a === s || e.b === s);
      // every link, faint, under the bubbles (a real node graph); the selected title's own are drawn bright over them below
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const e of data.edges) {
        if (e.a === s || e.b === s) continue;
        const a = out[e.a], b = out[e.b];
        if (!a || !b || a.r <= 0.5 || b.r <= 0.5) continue;
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();
      const order = [...out].sort((a, b) => a.z - b.z);
      const cols = colorsRef.current;
      const story = involved(data, s);
      const flows = reduce ? [] : flowsFor(data, s);
      for (const p of order) {
        const n = data.nodes[p.i]!;
        if (p.r <= 0.5) continue;
        // the titles in the selected one's story stay bright; the rest step back while it is told
        ctx.globalAlpha = (0.42 + 0.58 * Math.max(0, Math.min(1, (p.z + 1) / 2))) * (flows.length && !story.has(p.i) ? 0.45 : 1);
        if (flows.length && p.i !== s && story.has(p.i)) {
          // a contributing title glows softly in its own colour
          const a = ctx.globalAlpha;
          ctx.globalAlpha = 0.55;
          ctx.drawImage(glow(cols[p.i] ?? FALLBACK), p.x - p.r * 1.6, p.y - p.r * 1.6, p.r * 3.2, p.r * 3.2);
          ctx.globalAlpha = a;
        }
        if (p.i === s) {
          ctx.globalAlpha = 1;
          // the bubble you're on glows in its own colour (no white ring: selections never get a white border)
          ctx.drawImage(glow(cols[p.i] ?? FALLBACK), p.x - p.r * 1.9, p.y - p.r * 1.9, p.r * 3.8, p.r * 3.8);
        }
        const pc = p.i === s && posterCv.current?.i === s ? posterCv.current.cv : null;
        // the bubble you're on turns into its poster (2:3, a little larger)
        if (pc) ctx.drawImage(pc, p.x - p.r * 0.87, p.y - p.r * 1.3, p.r * 1.73, p.r * 2.6);
        else ctx.drawImage(sprite(cols[p.i] ?? FALLBACK, n.role === 'seed'), p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      }
      // the bubbles: small loader bubbles in the source's colour travel each link and merge into the title they formed
      const per = tv ? 2 : 3;
      const travel = (f: { from: number; to: number; w: number }, k: number, tt: number, n = per, at?: { p: number; s: number }[]) => {
        const a = out[f.from], b = out[f.to];
        if (!a || !b) return;
        const img = sprite(cols[f.from] ?? FALLBACK, true);
        for (const q of at ?? bubblesOn(tt, k, n)) {
          const r = Math.max(2.5, base * (0.32 + 0.26 * f.w)) * q.s;
          if (r < 0.8) continue;
          const x = a.x + (b.x - a.x) * q.p, y = a.y + (b.y - a.y) * q.p;
          ctx.globalAlpha = 0.95;
          ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
        }
      };
      flows.forEach((f, k) => travel(f, k, now - selAt.current));
      // opening: each pick is fed by its titles' bubbles just before it pops into being
      if (t < endForm) {
        for (const [i, at] of plan) {
          if (t < at - FLOW_MS * 0.6 || t > at + 120) continue;
          const into = data.edges.filter((e) => e.b === i).sort((x, y) => y.w - x.w).slice(0, 3);
          // one bubble per contributing title, leaving it and arriving exactly as the pick appears
          const D = FLOW_MS * 0.6;
          const q = Math.max(0, Math.min(1, (t - (at - D)) / D));
          const one = [{ p: q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2, s: Math.sin(Math.PI * Math.min(1, q * 1.1)) ** 0.7 }];
          into.forEach((e, k) => travel({ from: e.a, to: i, w: e.w }, k, 0, 1, one));
        }
      }
      ctx.globalAlpha = 1;
      // the bubble you're on: its lines bright, over the bubbles so a crowded corner never hides them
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
    const ps = three ? (g3.current?.screen() ?? []) : proj.current;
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
    setDot(null);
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
    <div className="taste-map" data-testid="taste-map" data-engine={three ? '3d' : '2d'} style={!three && placed ? { backgroundImage: tvGlow(placed.bg) } : undefined}>
      <Focusable
        as="div"
        focusKey="MAP-canvas"
        className="tm-stage"
        label={node ? `${node.title.title}. ${roleLine(node, data, sel)}. Arrows move between titles, OK opens it.` : 'Map'}
        testId="taste-map-stage"
        onEnter={() => { if (performance.now() - lastPointer.current > 700) open(sel); }}
        onArrow={(dir) => !pick(dir as Dir)}
      >
        <div ref={wrap} className="tm-canvas-box" onPointerDownCapture={() => void (lastPointer.current = performance.now())} onClickCapture={() => void (lastPointer.current = performance.now())}>
          {three && Graph3D ? (
            <Suspense fallback={null}>
              <Graph3D data={data} colors={colors} posters={posters} sel={sel} still={still} handle={g3} onLabels={setLabels} bg={placed?.bg}
                onPickDot={(k) => {
                  const bg = placed?.bg;
                  if (!bg || !galaxy) return;
                  const i = bg.idx[k]!;
                  setDot({ i });
                  void source.getGalaxyNode(galaxy.keys[i]!).then((node) => setDot((d) => (d?.i === i ? { i, node } : d)));
                }}
                onSelect={(i) => { cam.current.lastInput = performance.now(); setDot(null); setSel(i); }} onOpen={open} />
              <div ref={labelBox} className="tm-labels" aria-hidden="true" />
            </Suspense>
          ) : (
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
          )}
        </div>
      </Focusable>
      {dot && (
        <div className="tm-card tm-dotcard" data-testid="taste-map-dot" onClick={() => dot.node?.titleId && nav(`/title/${dot.node.kind === 'tv' ? 'show' : 'movie'}/${encodeURIComponent(dot.node.titleId)}`)}>
          {dot.node?.poster ? <img className="tm-poster" src={dot.node.poster} alt="" /> : <div className="tm-poster" />}
          <div className="tm-text">
            <div className="tm-title">{dot.node?.title ?? '…'}</div>
            <div className="tm-sub">{[dot.node?.year || null, dot.node ? (dot.node.kind === 'tv' ? 'Series' : 'Film') : null, galaxy?.regions[galaxy.region[dot.i]!]?.name].filter(Boolean).join(' · ')}</div>
            {!!dot.node?.links.length && <div className="tm-why">Near {dot.node.links.slice(0, 2).map((l) => l.title).join(' and ')}</div>}
          </div>
          <button type="button" className="tm-close" aria-label="Close" onClick={(e) => { e.stopPropagation(); setDot(null); }}>×</button>
        </div>
      )}
      {node && !dot && (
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
        {placed && <span><i className="tm-dot dim" />Every other title</span>}
      </div>
    </div>
  );
}
