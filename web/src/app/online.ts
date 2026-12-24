// Is this device on a network? (navigator.onLine: false means certainly not; true means there is one, not that the server answers.)
import { useSyncExternalStore } from 'react';

const subscribe = (fn: () => void): (() => void) => {
  window.addEventListener('online', fn);
  window.addEventListener('offline', fn);
  return () => (window.removeEventListener('online', fn), window.removeEventListener('offline', fn));
};
export const isOnline = (): boolean => typeof navigator === 'undefined' || navigator.onLine !== false;
export const useOnline = (): boolean => useSyncExternalStore(subscribe, isOnline, () => true);
