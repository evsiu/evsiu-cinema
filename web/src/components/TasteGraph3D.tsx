// The Map's 3D engine: 3d-force-graph (three.js, MIT, github.com/vasturiano/3d-force-graph), loaded only when the Map opens on a
// device with WebGL2. It brings the real 3D scene, orbit controls (drag to turn, wheel / pinch to zoom), hover and click picking and
// smooth camera flights. The layout is the server's (fixed positions, no simulation on the device: cooldownTicks 0), and every
// bubble is the loader's own bubble drawn once into a texture (TasteMap.tsx bubbleSprite).
import { useEffect, useRef } from 'react';
import ForceGraph3D from '3d-force-graph';
import { CanvasTexture, SRGBColorSpace, Sprite, SpriteMaterial } from 'three';
import type { TasteMapData } from '../../../shared/types';
import { bubbleSprite, glowSprite, loadBubbleFx, posterSprite } from './tasteBubbles';

/** world units: the server's unit sphere scaled up so three.js's default camera distances fit */
const R = 120;

export interface Graph3DHandle {
  /** screen positions of every node (CSS px inside the stage), for the D-pad's nearest-in-direction */
  screen(): { x: number; y: number; z: number; r: number; i: number }[];
}

interface GNode { id: number; fx: number; fy: number; fz: number; x?: number; y?: number; z?: number; __threeObj?: Sprite }
interface GLink { source: number | GNode; target: number | GNode; w: number; why: string }

export default function TasteGraph3D({ data, colors, posters, sel, onSelect, onOpen, still, handle, onLabels }: {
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
}) {
  const box = useRef<HTMLDivElement>(null);
  const graph = useRef<ReturnType<typeof makeGraph> | null>(null);
  const selRef = useRef(sel);
  selRef.current = sel;
  const colorsRef = useRef(colors);
  colorsRef.current = colors;
  const cb = useRef({ onSelect, onOpen, onLabels });
  cb.current = { onSelect, onOpen, onLabels };

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const G = makeGraph(el, data, posters, still, (i) => (i === selRef.current ? cb.current.onOpen(i) : cb.current.onSelect(i)));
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
      G.dispose();
      graph.current = null;
      handle.current = null;
    };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const size = (i: number) => 9 + 7 * (data.nodes[i]?.score ?? 0.5);
  let sel = -1;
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
    .linkVisibility((l: object) => {
      const L = l as GLink;
      const a = typeof L.source === 'object' ? L.source.id : L.source, b = typeof L.target === 'object' ? L.target.id : L.target;
      return a === sel || b === sel;
    })
    .linkColor(() => 'rgba(255,255,255,0.55)')
    .linkWidth((l: object) => 0.25 + 0.6 * (l as GLink).w)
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
    nodes.forEach((_n, i) => {
      const o = objOf(i);
      if (!o) return;
      const m = o.material as SpriteMaterial;
      m.map = bubbleOf(i);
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
    fg.linkVisibility(fg.linkVisibility());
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
  return {
    fg, nodes, paint, select,
    dispose: () => {
      clearTimeout(sleep);
      fg.pauseAnimation();
      fg._destructor();
      for (const t of tex.values()) t.dispose();
      for (const t of posterTex.values()) t.dispose();
      el.innerHTML = '';
    },
  };
}
