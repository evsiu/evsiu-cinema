// Sports v2: the photo behind the league rows, in place of v1's ESPN clip (pages/sportsReel.tsx). One free-licensed photo per sport
// (shared/sports-legends.ts), served by the hive (/api/img/legend/:id). It changes after the lit row has stayed lit for DWELL_MS and
// cross-fades in once loaded. Each photo moves slowly around its subject: "in" pushes in on the subject while the scene around it dims,
// "out" starts close on the subject in the dark and pulls back as the scene comes up. Transform and opacity only (Fire TV); the shade
// around the subject is drawn once and only its opacity changes. No photo on phones (the rows take the width); still, without the
// movement, with reduced motion.
import { useEffect, useRef, useState } from 'react';
import { legendCredit, legendForRow, type Legend } from '../../../shared/sports-legends';
import { DWELL_MS } from './sportsReel';
import { artMode } from '../components/artMode';
import '../styles/sports-still.css';

const FADE_MS = 1200;
const onPhone = () => typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 700px)').matches;
/**
 * Where the browser loads a photo: from the hive on a real install. The demo (MockSource) has no /api/img routes and its builds must not touch
 * the network (tests), so it shows no photo, except on the Vite dev server (`npm run dev`), which loads the Commons thumbnail directly so the
 * look can be judged while working on it.
 */
export const legendSrc = (l: Legend): string | undefined =>
  !artMode.mock ? `/api/img/legend/${encodeURIComponent(l.id)}?w=1280` : import.meta.env.DEV ? l.src : undefined;

function Layer({ l, ready, shown, onReady, onFail }: { l: Legend; ready: boolean; shown: boolean; onReady: () => void; onFail: () => void }) {
  const style = { ['--fx' as string]: `${l.focus[0]}%`, ['--fy' as string]: `${l.focus[1]}%` };
  return (
    // `ready` starts the movement and keeps it running while the photo fades out (no snap back); `on` is its opacity
    <figure className={`ls-layer ls-${l.move}${ready ? ' ready' : ''}${shown ? ' on' : ''}`} style={style} data-testid="ls-layer" data-legend={l.id}>
      <img className="ls-img" src={legendSrc(l)} referrerPolicy="no-referrer" alt="" decoding="async" onLoad={onReady} onError={onFail} draggable={false} />
      <i className="ls-spot" />
    </figure>
  );
}

export function SportStill({ row }: { row: string | undefined }) {
  const [on] = useState(() => !onPhone());
  // the photo on top, and the one under it while the new one fades in
  const [layers, setLayers] = useState<{ l: Legend; ready: boolean }[]>([]);
  const want = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!on || !row) return;
    const l = legendForRow(row);
    const usable = l && legendSrc(l) ? l : undefined;
    want.current = usable?.id;
    const t = setTimeout(() => {
      setLayers((ls) => {
        const top = ls[ls.length - 1];
        if (!usable) return top ? [{ ...top, ready: false }] : []; // a sport without a photo: the last one fades away
        if (top?.l.id === usable.id) return top.ready ? ls : [...ls.slice(0, -1), { ...top, ready: true }]; // back to a photo that was fading out
        return [...ls.filter((x) => x.ready).slice(-1), { l: usable, ready: false }];
      });
    }, DWELL_MS);
    return () => clearTimeout(t);
  }, [row, on]);
  const top = layers[layers.length - 1];
  // once the newest photo shows, the one under it goes after the fade
  useEffect(() => {
    if (!top?.ready || layers.length < 2) return;
    const t = setTimeout(() => setLayers((ls) => ls.slice(-1)), FADE_MS + 50);
    return () => clearTimeout(t);
  }, [top?.ready, layers.length]);
  // a lone faded-out photo (a sport without one) is removed after its fade
  useEffect(() => {
    if (layers.length !== 1 || layers[0]!.ready || want.current === layers[0]!.l.id) return;
    const id = layers[0]!.l.id;
    const t = setTimeout(() => setLayers((ls) => (ls.length === 1 && ls[0]!.l.id === id && !ls[0]!.ready ? [] : ls)), FADE_MS + 200);
    return () => clearTimeout(t);
  }, [layers]);
  if (!on) return null;
  // the caption + credit of the photo on screen (over the vignette, so outside the faded layers)
  const cur = [...layers].reverse().find((x) => x.ready);
  return (
    <div className="lr-reel ls-panel" aria-hidden="true" data-testid="ls-panel">
      {layers.map((x, i) => (
        <Layer
          key={x.l.id}
          l={x.l}
          ready={x.ready}
          shown={x.ready && (i === layers.length - 1 || !layers[layers.length - 1]!.ready)}
          onReady={() => setLayers((ls) => ls.map((y) => (y.l.id === x.l.id ? { ...y, ready: want.current === y.l.id || y.ready } : y)))}
          onFail={() => setLayers((ls) => ls.filter((y) => y.l.id !== x.l.id))}
        />
      ))}
      <i className="lr-reel-shade" />
      {cur && (
        <p key={cur.l.id} className="ls-cap" data-testid="ls-cap">
          <b>{cur.l.caption}</b>
          <span>{legendCredit(cur.l)}</span>
        </p>
      )}
    </div>
  );
}
