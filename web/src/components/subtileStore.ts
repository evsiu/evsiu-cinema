// The single open Hold-Select layer: one at a time, app-wide. The key / pointer side (nav/holdKeys.ts) and the tiles (useSubtiles) open it
// through here; <SubtileLayer/> (mounted once in the shell) renders it. Kept free of React so the key handlers can use it.
import { useSyncExternalStore } from 'react';
import type { SubtileItem, SubtileKind } from './subtileRegistry';

export interface LayerState {
  kind: SubtileKind;
  /** the tile the layer belongs to (its rectangle places the layer; it is cloned as the lifted tile) */
  origin: HTMLElement;
  originKey: string | null;
  items: SubtileItem[];
  title: string;
  how: 'hold' | 'menu' | 'pointer';
  at: number;
}

let state: LayerState | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const layerState = (): LayerState | null => state;
export const layerOpen = (): boolean => state !== null;

export function openLayer(s: Omit<LayerState, 'at'>): void {
  state = { ...s, at: typeof performance !== 'undefined' ? performance.now() : 0 };
  emit();
}
export function closeLayer(): void {
  if (!state) return;
  state = null;
  emit();
  closeListeners.forEach((f) => f());
}

const closeListeners = new Set<() => void>();
/** the key side wants to know when the layer has gone (its hold machine returns to idle) */
export function onLayerClosed(f: () => void): () => void {
  closeListeners.add(f);
  return () => closeListeners.delete(f);
}

export function useLayer(): LayerState | null {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    layerState,
    layerState,
  );
}

/** what a tile hands the key side: build the list and open the layer (false: nothing to offer, the tile shakes) */
const handlers = new Map<string, (how: LayerState['how']) => boolean>();
export function registerHold(id: string, fn: (how: LayerState['how']) => boolean): () => void {
  handlers.set(id, fn);
  return () => {
    if (handlers.get(id) === fn) handlers.delete(id);
  };
}
export function openFor(el: HTMLElement, how: LayerState['how']): boolean {
  const id = el.getAttribute('data-hold');
  const fn = id ? handlers.get(id) : undefined;
  return fn ? fn(how) : false;
}

/** "No options": the tile shakes sideways (a class for 360 ms) and says so (a caption; reduced motion: an outline pulse and the caption) */
export function shakeTile(el: HTMLElement): void {
  el.classList.remove('subtile-shake');
  void el.offsetWidth; // restart the animation
  el.classList.add('subtile-shake');
  const cap = document.createElement('span');
  cap.className = 'subtile-nocap';
  cap.setAttribute('role', 'status');
  cap.textContent = 'No options';
  el.appendChild(cap);
  setTimeout(() => {
    el.classList.remove('subtile-shake');
    cap.remove();
  }, 1100);
}
