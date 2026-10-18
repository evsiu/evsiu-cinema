/// <reference types="vite/client" />
declare const __BUILD_TIME__: string;
interface ImportMetaEnv {
  readonly VITE_SOURCE?: 'mock' | 'live' | 'auto';
  readonly VITE_DEMO?: string;
  readonly VITE_ROUTER?: 'hash' | 'browser';
  readonly VITE_API_BASE?: string;
  readonly VITE_SERVER_SETUP?: '1';
}
declare module '@jellyfin/libass-wasm';
/** round 11: avatar art as data URLs (single-file demo) or null (served from avatars/fluent/) — web/vite.config.ts */
declare module 'virtual:evsiu-avatar-art' {
  const art: Record<string, string> | null;
  export default art;
}
