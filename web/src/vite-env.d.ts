/// <reference types="vite/client" />
declare const __BUILD_TIME__: string;
declare const __BUILD_SHA__: string;
declare const __APP_VERSION__: string;
interface ImportMetaEnv {
  readonly VITE_SOURCE?: 'mock' | 'live' | 'auto';
  readonly VITE_DEMO?: string;
  readonly VITE_ROUTER?: 'hash' | 'browser';
  readonly VITE_API_BASE?: string;
  readonly VITE_SERVER_SETUP?: '1';
  /** the Samsung app (web/vite.tizen.config.ts) */
  readonly VITE_TIZEN?: '1';
}
declare module '@jellyfin/libass-wasm';
