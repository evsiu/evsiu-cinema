// Test mode: a device the viewer switched on (Settings > Help, at most an hour, ends by itself) lets an admin open a
// screen or start a title on it, for checking a new box from afar (the Zidoo, whose firmware blocks debugging).
// Nothing else: no settings, no installs, no sign-in, no outside pages. Everything a command can do, a remote can.

export const TEST_MODE_MAX_MIN = 60;

export type TestCommand =
  | { kind: 'open'; path: string }
  | { kind: 'play'; titleId: string; episodeId?: string };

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
  return null;
}

/** where the app goes for a command */
export function commandPath(c: TestCommand): string {
  return c.kind === 'open' ? c.path : `/play/${encodeURIComponent(c.titleId)}${c.episodeId ? `?episode=${encodeURIComponent(c.episodeId)}` : ''}`;
}
