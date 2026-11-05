// A tile opts into the Hold-Select layer with one line:
//   const hold = useSubtiles('poster', { t });  ...  <Focusable extraProps={hold} .../>
// It returns the data-* props the key / pointer side looks for (nav/holdKeys.ts) and registers the function that builds the list.
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { buildSubtiles, type SubtileCtxMap, type SubtileEnv, type SubtileKind } from './subtileRegistry';
import { openLayer, registerHold } from './subtileStore';

let seq = 0;

export function useSubtileEnv(): SubtileEnv {
  const nav = useNavigate();
  const { source, toast, profile, settings, bump } = useApp();
  return useMemo<SubtileEnv>(
    () => ({
      go: (p) => nav(p),
      toast,
      isKids: !!profile?.isKids,
      hideScores: !!settings.spoilerFree,
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      setMyList: (t, on) => source.setMyList(t, on),
      markWatched: (t, w, ep) => source.markWatched(t, w, ep),
      removeFromContinue: (id) => source.removeFromContinue(id),
      changed: bump,
    }),
    [nav, toast, profile?.isKids, settings.spoilerFree, source, bump],
  );
}

/** `title`: what the layer calls the tile (aria-label of the menu) */
export function useSubtiles<K extends SubtileKind>(kind: K, ctx: SubtileCtxMap[K], title: string): Record<string, string> {
  const env = useSubtileEnv();
  const id = useRef('');
  if (!id.current) id.current = `h${++seq}`;
  const live = useRef({ kind, ctx, title, env });
  live.current = { kind, ctx, title, env };
  const open = useCallback((how: 'hold' | 'menu' | 'pointer'): boolean => {
    const el = document.querySelector<HTMLElement>(`[data-hold="${id.current}"]`);
    if (!el) return false;
    const { kind: k, ctx: c, title: tt, env: e } = live.current;
    const items = buildSubtiles(k, c, e);
    if (!items.length) return false;
    openLayer({ kind: k, origin: el, originKey: el.getAttribute('data-fk'), items, title: tt, how });
    return true;
  }, []);
  useEffect(() => registerHold(id.current, open), [open]);
  return { 'data-hold': id.current, 'aria-haspopup': 'menu' };
}
