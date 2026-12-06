// types for scripts/buildinfo.mjs (imported by web/vite.config.ts and its tests)
export function buildInfo(env?: Record<string, string | undefined>): { version: string; sha: string; time: string };
