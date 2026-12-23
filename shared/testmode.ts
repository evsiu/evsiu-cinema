// Test mode: a device the viewer switched on (Settings > Help, at most an hour, ends by itself) lets an admin open a
// screen or start a title on it, for checking a new box from afar (the Zidoo, whose firmware blocks debugging).
// The Android TV app also takes (21 Dec 2026, Edison: full control of the Zidoo, whose ADB is gone): a remote key pressed inside
// the app, and a command run on the box as the app (Android's app sandbox, what `adb shell` as our app would see), its output
// reported back as a "shell" diagnostics report (GET /api/diag?kind=shell). "bench" makes the page measure itself (web/src/app/bench.ts). Only while the viewer has test mode on, admins only.

export const TEST_MODE_MAX_MIN = 60;

export type TestCommand =
  | { kind: 'open'; path: string }
  | { kind: 'play'; titleId: string; episodeId?: string }
  | { kind: 'key'; key: string }
  | { kind: 'shell'; id: string; cmd: string }
  | { kind: 'bench' };

/** the remote's keys a test command can press (the TV app maps them; no Home / Power: those leave the app) */
export const TEST_KEYS = ['up', 'down', 'left', 'right', 'ok', 'back', 'menu', 'playpause', 'play', 'pause', 'stop', 'next', 'previous', 'rewind', 'forward', 'info'] as const;

/** only this app's own screens: "/settings", "/title/movie/m-123?x=1". No other site, no scheme, no "//host", no ".." */
export function safePath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length > 300) return null;
  if (!/^\/(?!\/)[A-Za-z0-9\-._~/?=&%+]*$/.test(p)) return null;
  if (p.includes('..') || p.includes('\\')) return null;
  return p;
}

const ID = /^[A-Za-z0-9._-]{1,80}$/;

export function parseTestCommand(c: unknown): TestCommand | null {
  const o = (c ?? {}) as Record<string, unknown>;
  if (o.kind === 'open') {
    const path = safePath(o.path);
    return path ? { kind: 'open', path } : null;
  }
  if (o.kind === 'play' && typeof o.titleId === 'string' && ID.test(o.titleId)) {
    if (o.episodeId !== undefined && !(typeof o.episodeId === 'string' && ID.test(o.episodeId))) return null;
    return { kind: 'play', titleId: o.titleId, ...(o.episodeId ? { episodeId: o.episodeId as string } : {}) };
  }
  if (o.kind === 'key' && typeof o.key === 'string' && (TEST_KEYS as readonly string[]).includes(o.key.toLowerCase())) return { kind: 'key', key: o.key.toLowerCase() };
  if (o.kind === 'bench') return { kind: 'bench' };
  if (o.kind === 'shell' && typeof o.cmd === 'string' && o.cmd.trim() && o.cmd.length <= 2000 && !o.cmd.includes('\u0000')) {
    const id = typeof o.id === 'string' && ID.test(o.id) ? o.id : `c${Date.now().toString(36)}`;
    return { kind: 'shell', id, cmd: o.cmd };
  }
  return null;
}

/** where the app goes for a command (null: a key, a command line or a measurement, handled on the box without moving) */
export function commandPath(c: TestCommand): string | null {
  if (c.kind === 'key' || c.kind === 'shell' || c.kind === 'bench') return null;
  return c.kind === 'open' ? c.path : `/play/${encodeURIComponent(c.titleId)}${c.episodeId ? `?episode=${encodeURIComponent(c.episodeId)}` : ''}`;
}
