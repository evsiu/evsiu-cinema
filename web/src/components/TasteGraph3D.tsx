// The Map's 3D engine: 3d-force-graph (three.js, MIT, github.com/vasturiano/3d-force-graph), loaded only when the Map opens on a
// device with WebGL2. It brings the real 3D scene, orbit controls (drag to turn, wheel / pinch to zoom), hover and click picking and
// smooth camera flights. The layout is the server's (fixed positions, no simulation on the device: cooldownTicks 0), and every
// bubble is the loader's own bubble drawn once into a texture (TasteMap.tsx bubbleSprite).
import { useEffect, useRef } from 'react';
import ForceGraph3D from '3d-force-graph';
import { AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Points, Raycaster, SRGBColorSpace, ShaderMaterial, Sprite, SpriteMaterial, Vector2 } from 'three';
import type { Backdrop } from './galaxyOverlay';
import type { TasteMapData } from '../../../shared/types';
import { bubbleSprite, glowSprite, loadBubbleFx, posterSprite } from './tasteBubbles';
import { bubblesOn, FLOW_MS, flowsFor, formationEnd, formationPlan, formed, involved, popScale } from './tasteFlow';

/** world units: the server's unit sphere scaled up so three.js's default camera distances fit */
const R = 120;

export interface Graph3DHandle {
  /** screen positions of every node (CSS px inside the stage), for the D-pad's nearest-in-direction */
  screen(): { x: number; y: number; z: number; r: number; i: number }[];
}

interface GNode { id: number; fx: number; fy: number; fz: number; x?: number; y?: number; z?: number; __threeObj?: Sprite }
interface GLink { source: number | GNode; target: number | GNode; w: number; why: string }

export default function TasteGraph3D({ data, colors, posters, sel, onSelect, onOpen, still, handle, onLabels, bg, onPickDot }: {
  data: TasteMapData;
  colors: string[];
  /** each node's poster (sized for the focused node, which turns into its poster) */
  posters: (string | undefined)[];
  sel: number;
  onSelect: (i: number) => void;
  onOpen: (i: number) => void;
  /** TV / reduced motion: no idle turn, and the render loop sleeps between moves */
  still: boolean;
  handle: React.MutableRefObject<Graph3DHandle | null>;
  /** where the selected node's reasons go on screen, every frame they move */
  onLabels: (labels: { x: number; y: number; text: string }[]) => void;
  /** every other title in the galaxy: dim dots and the regions' glow */
  bg?: Backdrop;
  /** a click on one of those dots (its index in bg) */
  onPickDot?: (k: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const graph = useRef<ReturnType<typeof makeGraph> | null>(null);
  const selRef = useRef(sel);
  selRef.current = sel;
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const cb = useRef({ onSelect, onOpen, onLabels, onPickDot });
  cb.current = { onSelect, onOpen, onLabels, onPickDot };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let lastNodeClick = 0;
    const G = makeGraph(el, data, posters, still, (i) => {
      lastNodeClick = performance.now();
      if (i === selRef.current) cb.current.onOpen(i);
      else cb.current.onSelect(i);
    });
    // a click on one of your bubbles is never also a click on the dot behind it
    const dots = bg ? addBackdrop(G.fg, el, bg, (k) => performance.now() - lastNodeClick > 150 && cb.current.onPickDot?.(k)) : null;
    graph.current = G;
    G.paint(colorsRef.current, -1);
    handle.current = {
      screen: () => {
        const cam = G.fg.camera();
        return G.nodes.map((n, i) => {
          const p = G.fg.graph2ScreenCoords(n.fx, n.fy, n.fz);
          const d = cam.position.distanceTo({ x: n.fx, y: n.fy, z: n.fz } as never);
          return { x: p.x, y: p.y, z: -d, r: 14, i };
        });
      },
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => G.fg.width(el.clientWidth).height(el.clientHeight)) : null;
    ro?.observe(el);
    // the reasons on the selected node's lines follow the camera (a few HTML labels, placed each frame while anything moves)
    let raf = 0;
    let first = true;
    let last = '';
    const place = () => {
      raf = requestAnimationFrame(place);
      const s = selRef.current;
      const me = G.nodes[s];
      if (!me) return;
      // the first selection lands once the sprites exist (they are built on the graph's first tick)
      if (first && me.__threeObj) {
        first = false;
        G.select(s, colorsRef.current, true);
      }
      // nothing moved: leave the labels where they are (a TV between moves spends nothing here)
      const cp = G.fg.camera().position;
      const key = `${s}|${cp.x.toFixed(2)}|${cp.y.toFixed(2)}|${cp.z.toFixed(2)}|${el.clientWidth}|${el.clientHeight}`;
      if (key === last) return;
      last = key;
      const a = G.fg.graph2ScreenCoords(me.fx, me.fy, me.fz);
      const out: { x: number; y: number; text: string }[] = [];
      for (const e of [...data.edges].filter((e) => e.a === s || e.b === s).sort((x, y) => y.w - x.w).slice(0, 6)) {
        const o = G.nodes[e.a === s ? e.b : e.a]!;
        const b = G.fg.graph2ScreenCoords(o.fx, o.fy, o.fz);
        out.push({ x: a.x + (b.x - a.x) * 0.62, y: a.y + (b.y - a.y) * 0.62, text: e.why });
      }
      cb.current.onLabels(out);
    };
    raf = requestAnimationFrame(place);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      dots?.dispose();
      G.dispose();
      graph.current = null;
      handle.current = null;
    };
  }, [data, bg]); // eslint-disable-line react-hooks/exhaustive-deps

  // colours arrive as the posters are sampled: swap the textures, nothing else
  useEffect(() => graph.current?.paint(colors, selRef.current), [colors]);
  // the loader's fx shader is its own chunk: repaint with the real bubbles once it is in
  useEffect(() => void loadBubbleFx().then(() => graph.current?.paint(colors, selRef.current)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => graph.current?.select(sel, colors), [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  return <div ref={box} className="tm-3d" />;
}

function makeGraph(el: HTMLElement, data: TasteMapData, posters: (string | undefined)[], still: boolean, click: (i: number) => void) {
  const tex = new Map<string, CanvasTexture>();
  const texOf = (c: HTMLCanvasElement, key: string) => {
    let t = tex.get(key);
    if (!t) {
      t = new CanvasTexture(c);
      t.colorSpace = SRGBColorSpace;
      tex.set(key, t);
    }
    return t;
  };
  const nodes: GNode[] = data.nodes.map((n, i) => ({ id: i, fx: n.pos[0] * R, fy: -n.pos[1] * R, fz: n.pos[2] * R }));
  const links: GLink[] = data.edges.map((e) => ({ source: e.a, target: e.b, w: e.w, why: e.why }));
  // every title is the same size (Edison, 12 Dec): yours and picks differ by how see-through they are, nothing else
  const size = (_i: number) => 13;
  let sel = -1;
  const touches = (L: GLink) => {
    const a = typeof L.source === 'object' ? L.source.id : L.source, b = typeof L.target === 'object' ? L.target.id : L.target;
    return a === sel || b === sel;
  };
  // the latest colours: a sprite made later (3d-force-graph builds objects on its first tick) starts with its bubble, never blank
  let cur: string[] = [];
  const bubbleOf = (i: number) => {
    const c = cur[i] ?? '#7aa7ff';
    const solid = data.nodes[i]!.role === 'seed';
    const cv = bubbleSprite(c, solid);
    return texOf(cv, `${c}|${solid}|${cv.dataset.look ?? ''}`);
  };
  const fg = new ForceGraph3D(el, { controlType: 'orbit', rendererConfig: { antialias: !still, alpha: true, powerPreference: 'low-power' } })
    .width(el.clientWidth)
    .height(el.clientHeight)
    .backgroundColor('rgba(0,0,0,0)')
    .showNavInfo(false)
    .enableNodeDrag(false)
    .cooldownTicks(0)
    .warmupTicks(0)
    .nodeLabel(() => '')
    .nodeThreeObject((n: object) => {
      const i = (n as GNode).id;
      const sp = new Sprite(new SpriteMaterial({ map: bubbleOf(i), transparent: true, depthWrite: false }));
      sp.scale.set(size(i), size(i), 1);
      return sp;
    })
    // every link is drawn (a real node graph, Edison 12 Dec); the selected title's own links stand out
    .linkVisibility(true)
    .linkColor((l: object) => (touches(l as GLink) ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.2)'))
    .linkWidth((l: object) => (touches(l as GLink) ? 0.5 + 0.8 * (l as GLink).w : 0.25 + 0.35 * (l as GLink).w))
    .linkResolution(4)
    .onNodeClick((n: object) => click((n as GNode).id))
    .onNodeHover((n: object | null) => void (el.style.cursor = n ? 'pointer' : 'grab'))
    .graphData({ nodes, links });
  fg.renderer().setPixelRatio(Math.min(window.devicePixelRatio || 1, still ? 1.5 : 2));
  const controls = fg.controls() as { autoRotate?: boolean; autoRotateSpeed?: number; enableDamping?: boolean; addEventListener?: (t: string, f: () => void) => void };
  if (!still) {
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.35;
  }
  controls.enableDamping = true;
  // a still device renders only while something moves (a camera flight, a drag), then sleeps
  let sleep: ReturnType<typeof setTimeout> | undefined;
  const wake = (ms = 900) => {
    if (!still) return;
    fg.resumeAnimation();
    clearTimeout(sleep);
    sleep = setTimeout(() => fg.pauseAnimation(), ms);
  };
  controls.addEventListener?.('change', () => wake(400));
  const objOf = (i: number) => nodes[i]?.__threeObj;
  const posterTex = new Map<string, CanvasTexture>();
  const glowObj = new Sprite(new SpriteMaterial({ transparent: true, depthWrite: false }));
  const paint = (colors: string[], s: number) => {
    cur = colors;
    // while a title's story is told (its flows), the titles outside it step back
    const story = involved(data, s);
    const telling = !still && flowsFor(data, s).length > 0;
    nodes.forEach((_n, i) => {
      const o = objOf(i);
      if (!o) return;
      const m = o.material as SpriteMaterial;
      m.map = bubbleOf(i);
      m.opacity = telling && !story.has(i) ? 0.45 : 1;
      m.needsUpdate = true;
      const k = size(i) * (i === s ? 1.45 : 1);
      o.scale.set(k, k, 1);
    });
    const so = objOf(s);
    if (so) {
      const c = colors[s] ?? '#7aa7ff';
      (glowObj.material as SpriteMaterial).map = texOf(glowSprite(c), `${c}|glow`);
      (glowObj.material as SpriteMaterial).needsUpdate = true;
      glowObj.scale.set(2.6, 2.6, 1);
      so.add(glowObj);
      // the focused node turns into its poster (2:3, a little larger), with its glow behind it
      const url = posters[s];
      const pk = `${url}|${c}`;
      const poster = url ? posterTex.get(pk) : undefined;
      if (poster) {
        const m = so.material as SpriteMaterial;
        m.map = poster;
        m.needsUpdate = true;
        const h = size(s) * 2.1;
        so.scale.set(h * (2 / 3), h, 1);
        glowObj.scale.set(2.6 * 1.5 * 0.85, 2.6 * 0.85, 1);
      } else if (url) {
        void posterSprite(url, c).then((cv) => {
          if (!cv || posterTex.has(pk)) return;
          const t = new CanvasTexture(cv);
          t.colorSpace = SRGBColorSpace;
          posterTex.set(pk, t);
          if (sel === s) paint(cur, s);
        });
      }
    }
    wake();
  };
  const select = (s: number, colors: string[], instant = false) => {
    sel = s;
    selAt = performance.now();
    // re-read colour and width for the new selection
    fg.linkColor(fg.linkColor()).linkWidth(fg.linkWidth());
    paint(colors, s);
    // fly so the selected title sits in front, a little way off, looking at it
    const n = nodes[s];
    if (n) {
      const len = Math.hypot(n.fx, n.fy, n.fz) || 1;
      const k = (len + R * 1.6) / len;
      fg.cameraPosition({ x: n.fx * k, y: n.fy * k + 8, z: n.fz * k }, { x: n.fx * 0.35, y: n.fy * 0.35, z: n.fz * 0.35 }, instant ? 0 : still ? 450 : 800);
      wake(still ? 700 : 1000);
    }
  };
  // how picks form: bubbles in a source title's colour travel each link into the title it formed (tasteFlow.ts); when the Map opens
  // the picks pop into being one after another, each fed by its titles' bubbles. A pool of sprites, moved once a frame.
  const plan = still ? new Map<number, number>() : formationPlan(data);
  const openAt = performance.now();
  const endForm = formationEnd(plan);
  let selAt = performance.now();
  const pool: Sprite[] = [];
  const bubble = (k: number) => {
    let sp = pool[k];
    if (!sp) {
      sp = new Sprite(new SpriteMaterial({ transparent: true, depthWrite: false, opacity: 0.95 }));
      pool[k] = sp;
      fg.scene().add(sp);
    }
    return sp;
  };
  const place = (k: number, from: number, to: number, p: number, r: number) => {
    const a = nodes[from], b = nodes[to];
    if (!a || !b) return k;
    const sp = bubble(k);
    const m = sp.material as SpriteMaterial;
    const tx = texOf(bubbleSprite(cur[from] ?? '#7aa7ff', true), `${cur[from] ?? '#7aa7ff'}|true|${bubbleSprite(cur[from] ?? '#7aa7ff', true).dataset.look ?? ''}`);
    if (m.map !== tx) {
      m.map = tx;
      m.needsUpdate = true;
    }
    sp.position.set(a.fx + (b.fx - a.fx) * p, a.fy + (b.fy - a.fy) * p, a.fz + (b.fz - a.fz) * p);
    sp.scale.set(r, r, 1);
    sp.visible = r > 0.2;
    return k + 1;
  };
  let raf = 0;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    if (still) return;
    const now = performance.now();
    const t = now - openAt;
    if (t < endForm + 100) {
      nodes.forEach((_n, i) => {
        const o = objOf(i);
        if (!o || !plan.has(i)) return;
        const k = size(i) * (i === sel ? 1.45 : 1) * popScale(formed(plan, i, t));
        if (!(i === sel && o.scale.y !== o.scale.x)) o.scale.set(k, k, 1);
      });
    }
    let used = 0;
    flowsFor(data, sel).forEach((f, k) => {
      for (const q of bubblesOn(now - selAt, k, 3)) used = place(used, f.from, f.to, q.p, (3.2 + 2.8 * f.w) * q.s);
    });
    if (t < endForm) {
      const D = FLOW_MS * 0.6;
      for (const [i, at] of plan) {
        if (t < at - D || t > at + 60) continue;
        const q = Math.max(0, Math.min(1, (t - (at - D)) / D));
        const p = q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2;
        const s = Math.sin(Math.PI * Math.min(1, q * 1.1)) ** 0.7;
        for (const e of data.edges.filter((x) => x.b === i).sort((x, y) => y.w - x.w).slice(0, 3)) used = place(used, e.a, i, p, (2 + 2 * e.w) * s);
      }
    }
    for (let k = used; k < pool.length; k++) pool[k]!.visible = false;
  };
  raf = requestAnimationFrame(tick);
  return {
    fg, nodes, paint, select,
    dispose: () => {
      cancelAnimationFrame(raf);
      for (const sp of pool) (sp.material as SpriteMaterial).dispose();
      clearTimeout(sleep);
      fg.pauseAnimation();
      fg._destructor();
      for (const t of tex.values()) t.dispose();
      for (const t of posterTex.values()) t.dispose();
      el.innerHTML = '';
    },
  };
}

/**
 * The galaxy around your titles: every other title as a dim, soft dot in its taste region's colour (one Points draw call for
 * ~128k dots, sized by how well known it is), and each region's faint glow behind them. A click on a dot (not on one of your
 * bubbles) picks it.
 */
function addBackdrop(fg: InstanceType<typeof ForceGraph3D>, el: HTMLElement, bg: Backdrop, pick: (k: number) => void) {
  const n = bg.idx.length;
  const geo = new BufferGeometry();
  const pos = new Float32Array(3 * n);
  for (let k = 0; k < n; k++) {
    pos[3 * k] = bg.pos[3 * k]! * R;
    pos[3 * k + 1] = -bg.pos[3 * k + 1]! * R;
    pos[3 * k + 2] = bg.pos[3 * k + 2]! * R;
  }
  geo.setAttribute('position', new BufferAttribute(pos, 3));
  geo.setAttribute('color', new BufferAttribute(bg.rgb, 3));
  geo.setAttribute('size', new BufferAttribute(bg.size, 1));
  const mat = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms: { scale: { value: window.devicePixelRatio || 1 } },
    vertexShader: `attribute float size; attribute vec3 color; varying vec3 vC; varying float vA; uniform float scale;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); float d = -mv.z;
        gl_PointSize = clamp(size * scale * 420.0 / max(d, 1.0), 1.6 * scale, 10.0 * scale);
        vA = clamp(1.5 - d / 1400.0, 0.3, 0.85); vC = color; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main() { vec2 p = gl_PointCoord - 0.5; float r = dot(p, p); if (r > 0.25) discard;
        gl_FragColor = vec4(vC, vA * smoothstep(0.25, 0.0, r)); }`,
  });
  const pts = new Points(geo, mat);
  pts.renderOrder = -2;
  const scene = fg.scene();
  scene.add(pts);
  // region glows: a big soft sprite per region, far behind in draw order
  const glows: Sprite[] = [];
  const glowTex = new Map<string, CanvasTexture>();
  for (const r of bg.regions) {
    let t = glowTex.get(r.color);
    if (!t) {
      const cv = document.createElement('canvas');
      cv.width = cv.height = 64;
      const x = cv.getContext('2d')!;
      const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, r.color);
      gr.addColorStop(1, 'rgba(0,0,0,0)');
      x.fillStyle = gr;
      x.fillRect(0, 0, 64, 64);
      t = new CanvasTexture(cv);
      t.colorSpace = SRGBColorSpace;
      glowTex.set(r.color, t);
    }
    const sp = new Sprite(new SpriteMaterial({ map: t, transparent: true, depthWrite: false, opacity: 0.06, blending: AdditiveBlending }));
    sp.position.set(r.x * R, -r.y * R, r.z * R);
    const k = Math.max(20, r.r * R * 2.4);
    sp.scale.set(k, k, 1);
    sp.renderOrder = -3;
    scene.add(sp);
    glows.push(sp);
  }
  // picking a dot: a click that didn't drag, on no bubble of yours
  const ray = new Raycaster();
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => void (down = { x: e.clientX, y: e.clientY });
  const onUp = (e: PointerEvent) => {
    const d = down;
    down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    const rect = el.getBoundingClientRect();
    const v = new Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const cam = fg.camera();
    ray.setFromCamera(v, cam);
    // about 6 px at the dot's distance
    ray.params.Points = { threshold: Math.max(0.6, cam.position.length() * 0.008) };
    const hit = ray.intersectObject(pts)[0];
    if (hit?.index === undefined) return;
    const k = hit.index;
    setTimeout(() => {
      pick(k);
      // fly to it, the same way a bubble is focused
      const x = pos[3 * k]!, y = pos[3 * k + 1]!, z = pos[3 * k + 2]!;
      const len = Math.hypot(x, y, z) || 1;
      const f = (len + R * 1.2) / len;
      fg.cameraPosition({ x: x * f, y: y * f + 6, z: z * f }, { x, y, z }, 800);
    }, 40);
  };
  el.addEventListener('pointerdown', onDown);
  el.addEventListener('pointerup', onUp);
  return {
    dispose: () => {
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointerup', onUp);
      scene.remove(pts);
      for (const g of glows) (scene.remove(g), g.material.dispose());
      geo.dispose();
      mat.dispose();
      for (const t of glowTex.values()) t.dispose();
    },
  };
}
