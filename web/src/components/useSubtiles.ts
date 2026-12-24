// A tile opts into the Hold-Select layer with one line:
//   const hold = useSubtiles('poster', { t });  ...  <Focusable extraProps={hold} .../>
// It returns the data-* props the key / pointer side looks for (nav/holdKeys.ts) and registers the function that builds the list.
import { toggleMyList } from '../data/myList';
import { hasFile, removedLine } from '../data/removed';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { buildSubtiles, type SubtileCtxMap, type SubtileEnv, type SubtileKind } from './subtileRegistry';
import { openLayer, registerHold } from './subtileStore';

let seq = 0;

export function useSubtileEnv(): SubtileEnv {
  const nav = useNavigate();
  const { source, toast, profile, settings, setSettings, bump } = useApp();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  return useMemo<SubtileEnv>(
    () => ({
      go: (p) => nav(p),
      toast,
      isKids: !!profile?.isKids,
      hideScores: !!settings.spoilerFree,
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
      setMyList: (t, on) => toggleMyList(source, t, on),
      markWatched: (t, w, ep) => source.markWatched(t, w, ep),
      removeFromContinue: (id) => source.removeFromContinue(id),
      removedLine: (t) => removedLine(source, !!profile?.isKids, `Removed ${t.title}`, hasFile(t)),
      restoreContinue: source.restoreUpNext ? (ids) => source.restoreUpNext!(ids) : undefined,
      setChannelFavorite: (id, on) => source.setChannelFavorite(id, on),
      record: (id, series) => source.record(id, series),
      cancelRecording: (id, series) => source.cancelRecording(id, series),
      favoriteTeams: settings.favoriteTeams ?? [],
      setFavoriteTeams: (next) => setSettings({ ...settingsRef.current, favoriteTeams: next }),
      changed: bump,
      addToMultiview: (id, name) => void import('../app/multiview').then((m) => m.addToMultiview(id, name, source.caps().cls, toast, (path) => nav(path)), () => toast('Couldn’t add it. Try again', 'err')), // (loaded when picked)
    }),
    [nav, toast, profile?.isKids, settings.spoilerFree, settings.favoriteTeams, setSettings, source, bump],
  );
}

/** `title`: what the layer calls the tile (aria-label of the menu) */
export function useSubtiles<K extends SubtileKind>(kind: K, ctx: SubtileCtxMap[K], title: string, opts?: { anchor?: string }): Record<string, string> {
  const env = useSubtileEnv();
  const id = useRef('');
  if (!id.current) id.current = `h${++seq}`;
  const live = useRef({ kind, ctx, title, env, anchor: opts?.anchor });
  live.current = { kind, ctx, title, env, anchor: opts?.anchor };
  const open = useCallback((how: 'hold' | 'menu' | 'pointer'): boolean => {
    const el = document.querySelector<HTMLElement>(`[data-hold="${id.current}"]`);
    if (!el) return false;
    const { kind: k, ctx: c, title: tt, env: e, anchor } = live.current;
    const items = buildSubtiles(k, c, e);
    if (!items.length) return false;
    // a host that holds many cells (the guide) points at the one the layer is about; focus goes back to the host
    const origin = (anchor ? el.querySelector<HTMLElement>(anchor) : null) ?? el;
    openLayer({ kind: k, origin, originKey: el.getAttribute('data-fk'), items, title: tt, how });
    return true;
  }, []);
  useEffect(() => registerHold(id.current, open), [open]);
  return { 'data-hold': id.current, 'aria-haspopup': 'menu' };
}
