// Sports v2: the photos behind the league rows, in place of v1's ESPN clip (pages/sportsReel.tsx). Every league row has its own set of
// free-licensed photos (shared/sports-legends.ts), served by the hive (/api/img/legend/:id). When a row has stayed lit for DWELL_MS one of its
// photos cross-fades in (at random, never the one just seen), and while the row stays lit the next one follows every ROTATE_MS. The next photo
// of the lit row and of the rows around it is loaded ahead, so moving to a neighbour switches at once. Each photo moves slowly around its subject: "in" pushes in on the subject while the scene around it dims, "out" starts close
// on the subject in the dark and pulls back as the scene comes up. The photo is shifted so its subject lands in the clear middle of the
// vignette (placeSubject). Transform and opacity only (Fire TV): the shade around the subject is drawn once and only its opacity changes. No
// photos on phones (the rows take the width); still, without the movement, with reduced motion.
import { useEffect, useRef, useState } from 'react';
import { commonsThumb, legendById, legendCredit, legendsForRow, placeSubject, shuffleDeck, type Legend } from '../../../shared/sports-legends';
import { artMode } from '../components/artMode';
import '../styles/sports-still.css';

/** a short wait before the photo follows the lit row (a remote held down skips the rows it passes; a photo is cheaper to switch than v1's clip, which waits 700 ms) */
export const DWELL_MS = 300;
/** the whole dissolve: the old photo holds 0.4 s, then fades out over 1.8 s (sports-still.css .ls-layer) */
const FADE_MS = 2200;
/** rows each side of the lit one whose next photo is loaded ahead */
const AHEAD = 2;
/** how long a photo stays while its row stays lit (its movement runs 20 s, so the next one comes while it is still moving) */
export const ROTATE_MS = 15_000;
const onPhone = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 700px)').matches;
/** the demo's stand-in for a photo: no network, a soft light where the subject would be (so the movement and the caption still show) */
const drawn = (l: Legend) => {
  const h = Math.round((1280 * l.h) / l.w);
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="${h}"><radialGradient id="g" cx="${l.focus[0]}%" cy="${l.focus[1]}%" r="55%"><stop offset="0" stop-color="#7d8ca3"/><stop offset="1" stop-color="#141a22"/></radialGradient><rect width="1280" height="${h}" fill="url(#g)"/></svg>`)}`;
};
/**
 * Where the browser loads a photo: from the hive on a real install. The demo (MockSource) has no /api/img routes and its builds must not touch
 * the network (tests), so it draws a stand-in, except on the Vite dev server (`npm run dev`), which loads the Commons thumbnail directly so the
 * look can be judged while working on it.
 */
// (1920 wide: the panel is ~1080 px tall on a TV and the photo zooms up to 1.26x, so a 3:2 photo is drawn ~2000 px wide at its closest)
export const legendSrc = (l: Legend): string =>
  !artMode.mock ? `/api/img/legend/${encodeURIComponent(l.id)}?w=1920` : import.meta.env.DEV ? commonsThumb(l) : drawn(l);

// each row's current round through its photos, kept for the session (coming back to a row goes on with its round, so it shows another photo)
const decks = new Map<string, string[]>();
function nextFor(row: string, onScreen: string | undefined): Legend | undefined {
  const set = legendsForRow(row);
  if (!set.length) return undefined;
  let d = decks.get(row);
  if (!d?.length) d = shuffleDeck(set.map((l) => l.id), onScreen);
  const id = d.shift()!;
  decks.set(row, d);
  return legendById(id);
}
/** the photo a row shows next (its round is dealt now if it has none, so what is loaded ahead is what it will show) */
function upcoming(row: string, onScreen?: string): Legend | undefined {
  let d = decks.get(row);
  if (!d?.length) {
    const set = legendsForRow(row);
    if (!set.length) return undefined;
    d = shuffleDeck(set.map((l) => l.id), onScreen);
    decks.set(row, d);
  }
  return legendById(d[0]!);
}
const preloaded = new Set<string>();
function preload(l: Legend | undefined) {
  if (!l || preloaded.has(l.id) || typeof Image === 'undefined') return;
  preloaded.add(l.id);
  new Image().src = legendSrc(l); // (the hive caches the file forever, so the <img> later comes from the browser's cache; it also warms the hive's own)
}
/** load ahead: the lit row's next photo and the next photo of the rows around it */
function preloadAround(row: string, rows: string[], onScreen: string | undefined) {
  const i = rows.indexOf(row);
  preload(upcoming(row, onScreen));
  for (let k = 1; k <= AHEAD; k++) for (const r of [rows[i - k], rows[i + k]]) if (i >= 0 && r) preload(upcoming(r));
}

/** run fn once the browser has drawn a frame: a photo loaded ahead (cached) loads before its layer was ever drawn at opacity 0, and a browser
 *  does not run a transition for an element it never drew, so it would cut in at full strength instead of fading */
const afterPaint = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn));

function Layer({ l, panel, loaded, shown, onLoad, onFail }: { l: Legend; panel: { w: number; h: number }; loaded: boolean; shown: boolean; onLoad: () => void; onFail: () => void }) {
  const { objectPosition: o, subject: s } = placeSubject(l.focus, l, panel);
  const style = { ['--ox' as string]: `${o[0].toFixed(1)}%`, ['--oy' as string]: `${o[1].toFixed(1)}%`, ['--fx' as string]: `${s[0].toFixed(1)}%`, ['--fy' as string]: `${s[1].toFixed(1)}%` };
  return (
    // `ready` (loaded) starts the movement and keeps it running while the photo fades out, so it never snaps back; `on` is its opacity
    <figure className={`ls-layer ls-${l.move}${loaded ? ' ready' : ''}${shown ? ' on' : ''}`} style={style} data-testid="ls-layer" data-legend={l.id} data-shown={shown || undefined}>
      <img className="ls-img" src={legendSrc(l)} alt="" decoding="async" referrerPolicy="no-referrer" onLoad={() => afterPaint(onLoad)} onError={onFail} draggable={false} />
      <i className="ls-spot" />
    </figure>
  );
}

export function SportStill({ row, rows = [] }: { row: string | undefined; rows?: string[] }) {
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const [on] = useState(() => !onPhone());
  // the photos mounted: the one on screen, the one fading out, the one loading (each id once)
  const [layers, setLayers] = useState<{ l: Legend; loaded: boolean }[]>([]);
  // the photo the lit row asks for (undefined: a row without photos)
  const [want, setWant] = useState<string | undefined>(undefined);
  const wantRef = useRef<string | undefined>(undefined);
  // the photo on screen: the wanted one once it has loaded; until then the one before stays
  const [shown, setShown] = useState<string | undefined>(undefined);
  // the panel's size (where a photo's subject lands depends on it)
  const panelRef = useRef<HTMLDivElement>(null);
  const [panel, setPanel] = useState(() => ({ w: typeof window === 'undefined' ? 1152 : Math.min(window.innerWidth * 0.6, 1200), h: typeof window === 'undefined' ? 1080 : window.innerHeight }));
  useEffect(() => {
    const measure = () => {
      const r = panelRef.current?.getBoundingClientRect();
      if (r?.width && r.height) setPanel((p) => (Math.abs(p.w - r.width) < 1 && Math.abs(p.h - r.height) < 1 ? p : { w: r.width, h: r.height }));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [on]);
  useEffect(() => {
    if (!on || !row) return;
    const show = () => {
      const l = nextFor(row, wantRef.current);
      wantRef.current = l?.id;
      setWant(l?.id);
      if (l) setLayers((ls) => (ls.some((x) => x.l.id === l.id) ? ls : [...ls, { l, loaded: false }]));
      preloadAround(row, rowsRef.current, wantRef.current);
    };
    let rotate: ReturnType<typeof setInterval> | undefined;
    const t = setTimeout(() => {
      // back on the row whose photo is on screen (a quick pass over another row): it stays, and the round goes on from there
      const cur = wantRef.current ? legendById(wantRef.current) : undefined;
      if (!cur?.rows.includes(row)) show();
      else preloadAround(row, rowsRef.current, wantRef.current);
      if (legendsForRow(row).length > 1) rotate = setInterval(show, ROTATE_MS);
    }, DWELL_MS);
    return () => {
      clearTimeout(t);
      if (rotate) clearInterval(rotate);
    };
  }, [row, on]);
  const wantReady = want === undefined || layers.some((x) => x.l.id === want && x.loaded);
  useEffect(() => {
    if (wantReady) setShown(want);
  }, [want, wantReady]);
  // photos that left the screen and are still fading out (each for FADE_MS; at most two, so moving down the rows does not pile up photos).
  // Noted while rendering the change (not in an effect), so the clean-up below never sees the new photo shown without the old one leaving.
  const [leaving, setLeaving] = useState<string[]>([]);
  const [lastShown, setLastShown] = useState(shown);
  if (lastShown !== shown) {
    setLastShown(shown);
    // (the photo back on screen is no longer leaving)
    setLeaving((ls) => [...ls.filter((i) => i !== lastShown && i !== shown), ...(lastShown ? [lastShown] : [])].slice(-2));
  }
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    for (const [id, t] of timers.current) {
      if (leaving.includes(id)) continue;
      clearTimeout(t);
      timers.current.delete(id);
    }
    for (const id of leaving) {
      if (timers.current.has(id)) continue;
      timers.current.set(id, setTimeout(() => {
        timers.current.delete(id);
        setLeaving((ls) => ls.filter((i) => i !== id));
      }, FADE_MS + 100));
    }
  }, [leaving]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  // the rest leave at once: a photo neither on screen, wanted nor fading out (coming back to it later starts its movement again)
  useEffect(() => {
    setLayers((ls) => {
      const keep = ls.filter((x) => x.l.id === shown || x.l.id === want || leaving.includes(x.l.id));
      return keep.length === ls.length ? ls : keep;
    });
  }, [shown, want, leaving]);
  if (!on) return null;
  const cur = layers.find((x) => x.l.id === shown)?.l;
  return (
    <div ref={panelRef} className="lr-reel ls-panel" aria-hidden="true" data-testid="ls-panel">
      {layers.map((x) => (
        <Layer
          key={x.l.id}
          l={x.l}
          panel={panel}
          loaded={x.loaded}
          shown={x.loaded && x.l.id === shown}
          onLoad={() => setLayers((ls) => ls.map((y) => (y.l.id === x.l.id ? { ...y, loaded: true } : y)))}
          onFail={() => {
            setLayers((ls) => ls.filter((y) => y.l.id !== x.l.id));
            // the lit row's photo did not come: the one on screen (maybe another league's) fades out rather than stay with its caption
            if (wantRef.current === x.l.id) {
              wantRef.current = undefined;
              setWant(undefined);
            }
          }}
        />
      ))}
      <i className="lr-reel-shade" />
      {/* the caption + credit of the photo on screen (over the vignette, so outside the faded layers) */}
      {cur && (
        <p key={cur.id} className="ls-cap" data-testid="ls-cap">
          <b>{cur.caption}</b>
          <span>{legendCredit(cur)}</span>
        </p>
      )}
    </div>
  );
}
