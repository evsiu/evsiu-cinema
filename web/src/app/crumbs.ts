// Client breadcrumbs for TVs that have no devtools: a small ring buffer of recent events (route, focus, playback state, errors) that is
// attached to every /api/client-log POST, so a Fire TV failure can be read from the BFF log together with what led up to it.
// No PII: routes keep only the path (no query, no hash params, no tokens), focus keeps a class/test id, text content is never read.
// Size-capped (entries, entry length, total bytes) and rate-limited (posts per launch, minimum gap per kind). Never throws.
const MAX_ENTRIES = 24;
const MAX_ATTACH = 14; // newest entries attached to a post
const MAX_ENTRY_LEN = 60;
const MAX_ATTACH_BYTES = 1000; // the BFF logs the first 3000 chars of a post
const MAX_POSTS = 20;
const MIN_GAP_MS = 1500; // same `what` posted again sooner than this is dropped

export type Crumb = { t: number; k: string; d?: string };

const ring: Crumb[] = [];
let posts = 0;
const lastPost = new Map<string, number>();
let installed = false;

const clip = (s: unknown, n = MAX_ENTRY_LEN): string => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, n);
/** a path only: drops query/hash and anything that looks like a token or long opaque id */
export function safePath(p: string): string {
  const path = p.split('?')[0]!.split('#')[0]!;
  return clip(path.split('/').map((seg) => (seg.length > 24 ? seg.slice(0, 8) + '~' : seg)).join('/'));
}

/** record an event; consecutive duplicates collapse into one entry */
export function crumb(kind: string, detail?: unknown): void {
  try {
    const d = detail === undefined ? undefined : clip(detail);
    const last = ring[ring.length - 1];
    if (last && last.k === kind && last.d === d) return;
    ring.push({ t: Math.round(performance.now() / 100) / 10, k: clip(kind, 20), ...(d ? { d } : {}) });
    if (ring.length > MAX_ENTRIES) ring.shift();
  } catch { /* ignore */ }
}

/** newest entries that fit the byte budget (oldest first) */
export function recentCrumbs(): Crumb[] {
  const out: Crumb[] = [];
  let bytes = 0;
  for (let i = ring.length - 1; i >= 0 && out.length < MAX_ATTACH; i--) {
    const c = ring[i]!;
    const n = (c.k.length + (c.d?.length ?? 0) + 14);
    if (bytes + n > MAX_ATTACH_BYTES) break;
    bytes += n;
    out.unshift(c);
  }
  return out;
}

/** the single sender for /api/client-log: attaches the breadcrumbs, caps volume. Returns false when dropped. */
export function sendClientLog(what: string, detail: Record<string, unknown> = {}): boolean {
  try {
    if (posts >= MAX_POSTS) return false;
    const now = Date.now();
    if (now - (lastPost.get(what) ?? 0) < MIN_GAP_MS) return false;
    lastPost.set(what, now);
    posts++;
    const body = JSON.stringify({ what, t: Math.round(performance.now()), ...detail, crumbs: recentCrumbs(), ua: navigator.userAgent.slice(0, 120) });
    void fetch('/api/client-log', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'include', keepalive: body.length < 60_000, body }).catch(() => undefined);
    return true;
  } catch { return false; }
}

/** called with the new path on every route change (nav/okAudit.ts) */
const routeHooks = new Set<(path: string) => void>();
export const onRoute = (f: (path: string) => void): (() => void) => (routeHooks.add(f), () => void routeHooks.delete(f));

const MEDIA = ['play', 'pause', 'waiting', 'stalled', 'playing', 'ended', 'error', 'seeking', 'emptied'] as const;

/** route changes, focus moves and <video> state changes; called once at boot */
export function installCrumbs(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  try {
    const route = () => {
      const p = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname;
      crumb('route', safePath(p));
      routeHooks.forEach((f) => { try { f(p); } catch { /* ignore */ } });
    };
    route();
    for (const m of ['pushState', 'replaceState'] as const) {
      const orig = history[m];
      history[m] = function (this: History, ...a: Parameters<History['pushState']>) { const r = orig.apply(this, a); route(); return r; };
    }
    window.addEventListener('popstate', route);
    window.addEventListener('hashchange', route);
    document.addEventListener('focusin', (e) => {
      const el = e.target as HTMLElement | null;
      if (!el || !el.getAttribute) return;
      crumb('focus', el.getAttribute('data-testid') || (typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '') || el.tagName.toLowerCase());
    }, true);
    for (const ev of MEDIA) {
      // media events do not bubble: capture on the document sees every <video>
      document.addEventListener(ev, (e) => {
        const v = e.target as HTMLVideoElement | null;
        if (!v || v.tagName !== 'VIDEO') return;
        crumb('v:' + ev, `t${Math.round(v.currentTime)} rs${v.readyState}${ev === 'error' && v.error ? ' c' + v.error.code : ''}`);
      }, true);
    }
    document.addEventListener('visibilitychange', () => crumb('visible', document.visibilityState));
    window.addEventListener('online', () => crumb('net', 'online'));
    window.addEventListener('offline', () => crumb('net', 'offline'));
  } catch { /* ignore */ }
}
