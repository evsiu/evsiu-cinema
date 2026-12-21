// The Hold-Select layer, "Spotlight Stack": the page dims around the pressed tile (a spotlight hole at the tile's drawn rectangle, so the
// real tile stays lit, in its focus look, exactly where it is) and a glass list of its options sits beside it. D-pad: Up / Down move through the list, OK runs the item, Back closes, and the arrow toward the lifted tile steps out
// (the "edge exit": immediate). Phones and Kids profiles get the same list as a bottom sheet. Rendered once in the shell; the tile opts in
// with useSubtiles. Everything that moves is transform / opacity (styles/subtile.css).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Focusable, FocusSection, doesFocusableExist, setFocus, useBackHandler } from '../nav/spatial';
import { Icon } from './Icon';
import { closeLayer, useLayer, type LayerState } from './subtileStore';
import { liftedRect, placeNear, placeStack, type Placement } from './subtilePlace';
import { useSubtileEnv } from './useSubtiles';
import { GooeyFan } from '../fx/Libs';
import type { SubtileItem } from './subtileRegistry';
import { isPhone } from '../app/layout';

const FOCUS_KEY = 'SUBTILE';


export default function SubtileLayer() {
  const layer = useLayer();
  return layer ? <Open key={layer.at} layer={layer} /> : null;
}

/** the union of the tile's box and every descendant's box (focus scaling and glow included) */
function visualRect(el: HTMLElement, own: DOMRect): { l: number; t: number; w: number; h: number } {
  let l = own.left;
  let t = own.top;
  let r = own.right;
  let b = own.bottom;
  const kids = el.querySelectorAll<HTMLElement>('*');
  const n = Math.min(kids.length, 80);
  for (let i = 0; i < n; i++) {
    const k = kids[i]!.getBoundingClientRect();
    if (k.width < 1 || k.height < 1) continue;
    if (k.left < l) l = k.left;
    if (k.top < t) t = k.top;
    if (k.right > r) r = k.right;
    if (k.bottom > b) b = k.bottom;
  }
  return { l, t, w: r - l, h: b - t };
}

function Open({ layer }: { layer: LayerState }) {
  const env = useSubtileEnv();
  const panel = useRef<HTMLDivElement>(null);
  const [pl, setPl] = useState<Placement | null>(null);
  // the tile as drawn (its box plus whatever its focus look scales or draws outside it): the spotlight hole and the placement anchor
  const [spot, setSpot] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const { origin, originKey, items } = layer;

  const close = useCallback(
    (refocus = true) => {
      closeLayer();
      if (refocus && originKey) {
        // back to the tile it belongs to (if it is still there and nothing else took focus meanwhile)
        setTimeout(() => {
          if (doesFocusableExist(originKey) && !document.querySelector('[data-focused="true"]')) setFocus(originKey);
        }, 30);
      }
    },
    [originKey],
  );
  useBackHandler(() => (close(true), true), true);

  // measure the tile and the panel, place the stack (or the sheet), clone the tile
  const place = () => {
    const vp = { w: window.innerWidth, h: window.innerHeight };
    const b = origin.getBoundingClientRect();
    const safeX = Math.max(24, Math.round(vp.w * 0.04));
    const safeY = Math.max(24, Math.round(vp.h * 0.05));
    // the tile as it is drawn: its own box plus anything its focus look scales or draws outside it (a genre tile's art grows well past its box)
    const vis = visualRect(origin, b);
    const sheet = isPhone() || env.isKids;
    const p = panel.current;
    const size = p ? { w: p.offsetWidth, h: p.offsetHeight } : { w: 0, h: 0 };
    setSpot(vis);
    // the stack is placed from the tile's rectangle brought inside the safe band (a tile half off screen on a rail)
    const anchor = sheet ? vis : liftedRect(vis, vp, safeX, safeY);
    // opened from the "..." button or a right-click: right next to that; a D-pad hold: beside the tile
    const near = layer.near;
    setPl(near && !sheet ? placeNear(near, size, vp, { safeX, safeY, tile: vis }) : placeStack(anchor, size, vp, { safeX, forceSheet: sheet }));
  };
  useLayoutEffect(() => {
    place();
    // opened while its row or page was still scrolling to it (a quick remote, a slow box): the hole and the list follow the tile until
    // it has stood still for a few frames, instead of staying where it was passing through
    const at = () => { const r = origin.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
    let last = at();
    let still = 0;
    const end = performance.now() + 900;
    const follow = () => {
      const now = at();
      if (now.some((v, i) => Math.abs(v - last[i]!) > 0.5)) { still = 0; last = now; if (origin.isConnected) place(); } else still++;
      if (still < 8 && performance.now() < end) raf = requestAnimationFrame(follow);
    };
    let raf = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the tile keeps its focus look while the focus is in the layer: React drops `is-focused` the moment focus moves on, so it is put back
  useLayoutEffect(() => {
    const was = origin.classList.contains('is-focused');
    if (!was) return;
    const mo = new MutationObserver(() => {
      if (!origin.classList.contains('is-focused')) origin.classList.add('is-focused');
    });
    mo.observe(origin, { attributes: true, attributeFilter: ['class'] });
    return () => {
      mo.disconnect();
      origin.classList.remove('is-focused'); // React's own state decides again (it re-adds it when the tile has focus)
    };
  }, [origin]);

  // first focus: the first item that is not destructive
  useEffect(() => {
    const first = items.find((i) => !i.danger) ?? items[0];
    const k = setTimeout(() => first && setFocus(`${FOCUS_KEY}-${first.id}`), 20);
    return () => clearTimeout(k);
  }, [items]);

  const pick = (it: SubtileItem) => {
    close(true);
    void Promise.resolve(it.run()).catch((e: unknown) => env.toast((e as Error)?.message || 'Something went wrong', 'err'));
  };

  // the arrow toward the lifted tile steps out; the other horizontal arrow stays put; Up / Down walk the list (and stop at its ends)
  const exitDir = pl?.side === 'left' ? 'right' : pl?.side === 'right' ? 'left' : null;
  const onArrow = (dir: string) => {
    if (dir === 'left' || dir === 'right') {
      if (dir === exitDir) close(true);
      return false;
    }
    return true;
  };

  const sheet = pl?.variant === 'sheet';
  const style = useMemo(() => (pl && !sheet ? { left: `${pl.x}px`, top: `${pl.y}px` } : undefined), [pl, sheet]);
  const PAD = 8;
  // the dimming is the whole screen with a hole cut at the tile (a clip path, not a huge box shadow: the Stick's raster tiles clip those)
  const spotStyle = spot ? { clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${spot.l - PAD}px ${spot.t - PAD}px, ${spot.l - PAD}px ${spot.t + spot.h + PAD}px, ${spot.l + spot.w + PAD}px ${spot.t + spot.h + PAD}px, ${spot.l + spot.w + PAD}px ${spot.t - PAD}px, ${spot.l - PAD}px ${spot.t - PAD}px)` } : undefined;

  return createPortal(
    <div className={`subtile-layer${sheet ? ' is-sheet' : ''}${pl ? ' placed' : ''}`} data-testid="subtile-layer" data-variant={pl?.variant ?? 'stack'} data-side={pl?.side ?? 'right'} data-kind={layer.kind}>
      <div className="subtile-scrim" onClick={() => performance.now() - layer.at > 350 && close(true)} />
      {!sheet && spot && <div className="subtile-spot" style={spotStyle} data-hole={`${Math.round(spot.l - PAD)},${Math.round(spot.t - PAD)},${Math.round(spot.w + PAD * 2)},${Math.round(spot.h + PAD * 2)}`} aria-hidden="true" data-testid="subtile-spot" />}
      <div ref={panel} className="subtile-panel" style={style} data-testid="subtile-panel">
        <FocusSection focusKey={FOCUS_KEY} boundary className="subtile-list" ariaLabel={layer.title}>
          <div role="menu" aria-label={layer.title} className="subtile-menu">
            <GooeyFan>
              {items.map((it, i) => (
                <Focusable
                  key={it.id}
                  focusKey={`${FOCUS_KEY}-${it.id}`}
                  className={`subtile-item${it.danger ? ' danger' : ''}`}
                  role="menuitem"
                  label={it.hint ? `${it.label}, ${it.hint}` : it.label}
                  testId={it.testId ?? `subtile-${it.id}`}
                  onEnter={() => pick(it)}
                  onArrow={onArrow as never}
                  extraProps={{ 'data-i': String(i) }}
                >
                  <Icon name={it.icon} size={26} className="si-ic" />
                  <span className="si-label">{it.label}</span>
                  {it.hint && <span className="si-hint">{it.hint}</span>}
                </Focusable>
              ))}
            </GooeyFan>
          </div>
        </FocusSection>
        {sheet && (
          <button type="button" className="subtile-x" aria-label="Close" onClick={() => close(true)}>
            <Icon name="close" size={18} />
          </button>
        )}
      </div>
      <span className="visually-hidden" role="status" aria-live="polite">{`${layer.title}: ${items.length} option${items.length === 1 ? '' : 's'}`}</span>
    </div>,
    document.body,
  );
}
