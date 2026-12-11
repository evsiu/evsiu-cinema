// Security review 2026-10 (docs/notes/SECURITY-REVIEW-2026-10.md): request hardening that sits in front of every route.
//   - log redaction: play tokens, SSE tokens and invite codes never reach the request log
//   - Host allowlist (DNS rebinding), Origin / Sec-Fetch-Site check on state-changing API calls (CSRF defence in depth)
//   - security headers on the SPA (CSP, frame-ancestors, nosniff, referrer policy, HSTS behind HTTPS)
//   - Cloudflare Access: the gate verifies the signed Cf-Access-Jwt-Assertion instead of trusting a header any client
//     can send
//   - the stream-proxy path check (no encoded dot segments, backslashes, query or fragment smuggled into the path)
import { createPublicKey, verify as verifySig, type JsonWebKey, type KeyObject } from 'node:crypto';
import { isIP } from 'node:net';

// ---------- log redaction ----------
/** bearer material that appears in URL paths / queries: replaced before anything is logged */
export function redactUrl(url: string): string {
  return url
    .replace(/(\/api\/(?:stream|livehls)\/)[^/?#]+/g, '$1[token]')
    .replace(/(\/api\/invite\/)[^/?#]+/g, '$1[code]')
    .replace(/(^|\/)invite\/[A-Za-z0-9-]{8,}/g, '$1invite/[code]')
    .replace(/([?&](?:t|token|sig|api_key|ApiKey)=)[^&#]*/gi, '$1[redacted]')
    // watch-party GIF searches and picks: what people search for / send in a party is never logged
    .replace(/(\/api\/party\/gifs?\?)[^#]*/g, '$1[redacted]');
}

/** Fastify logger options: request serializer without bearer material, and no auth / session headers */
export function loggerOptions(level: string) {
  return {
    level,
    serializers: {
      req(req: { method?: string; url?: string; hostname?: string; ip?: string; socket?: { remoteAddress?: string } }) {
        return { method: req.method, url: redactUrl(String(req.url ?? '')), hostname: req.hostname, remoteAddress: req.ip ?? req.socket?.remoteAddress };
      },
    },
    redact: { paths: ['req.headers.authorization', 'req.headers["x-evsiu-session"]', 'req.headers.cookie', 'req.headers["cf-access-jwt-assertion"]'], censor: '[redacted]' },
  };
}

// ---------- Host allowlist (DNS rebinding) ----------
/**
 * A browser page on an attacker's domain can re-point that domain at the NAS (DNS rebinding) and then read same-origin
 * API answers: the profile list, a sign-in to a profile without a PIN, invite lookups. The Host header still carries
 * the attacker's name, so the API only answers for names we know: IP literals, localhost, PUBLIC_URL / TUNNEL_HOSTS /
 * CORS origins, Tailscale MagicDNS (*.ts.net) and ALLOWED_HOSTS (comma list; "*.example.com" wildcards; "*" = off).
 */
export function hostAllowList(o: { publicUrl?: string; tunnelHosts?: string[]; corsOrigins?: string[]; extra?: string[] }): (host: string | undefined) => boolean {
  const names = new Set<string>(['localhost']);
  const wild: string[] = ['.ts.net'];
  const add = (h: string) => {
    const x = h.trim().toLowerCase();
    if (!x) return;
    if (x.startsWith('*.')) wild.push(x.slice(1));
    else names.add(x);
  };
  const fromUrl = (u: string) => {
    try {
      add(new URL(u).hostname);
    } catch {
      /* "null" / file:// origins */
    }
  };
  if (o.publicUrl) fromUrl(o.publicUrl);
  for (const h of o.tunnelHosts ?? []) add(h);
  for (const c of o.corsOrigins ?? []) if (c !== '*') fromUrl(c);
  const extra = o.extra ?? [];
  if (extra.includes('*')) return () => true;
  for (const h of extra) add(h);
  return (host) => {
    if (!host) return true; // HTTP/1.0 without Host: not a browser
    let h = host.trim().toLowerCase();
    if (h.startsWith('[')) h = h.slice(1, h.indexOf(']'));
    else h = h.replace(/:\d+$/, '');
    if (isIP(h)) return true;
    if (names.has(h) || h.endsWith('.localhost')) return true;
    return wild.some((w) => h.endsWith(w) && h.length > w.length);
  };
}

// ---------- Origin check (CSRF, defence in depth) ----------
/**
 * The API authenticates with a custom header (never a cookie), so a classic cross-site form post carries no
 * credentials. Unsafe methods are still refused when the browser says they come from another site: a foreign
 * Origin that isn't the request's own host or a configured CORS origin, or Sec-Fetch-Site: cross-site.
 */
export function crossSiteWrite(headers: Record<string, string | string[] | undefined>, method: string, allowedOrigins: string[]): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  const origin = typeof headers.origin === 'string' ? headers.origin : undefined;
  if (origin && origin !== 'null') {
    if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) return false;
    let oh = '';
    try {
      oh = new URL(origin).host.toLowerCase();
    } catch {
      return true;
    }
    const hosts = [headers['x-forwarded-host'], headers.host].filter((x): x is string => typeof x === 'string').map((x) => x.split(',')[0].trim().toLowerCase());
    return !hosts.includes(oh);
  }
  // "null": the packaged Tizen / webOS apps (file://) — they may run without CORS_ORIGINS=null (config.xml
  // <access origin="*">), so they are let through; a sandboxed attacker iframe gets the same origin, but it has no
  // session header to send (documented residual risk)
  if (origin === 'null') return false;
  return headers['sec-fetch-site'] === 'cross-site';
}

// ---------- security headers ----------
/** the SPA's Content-Security-Policy (CSP=off disables; CSP=<policy> replaces it) */
const DEFAULT_CSP = [
  "default-src 'self'",
  // YouTube IFrame API (trailers), the Google Cast sender SDK; wasm for libass subtitles
  "script-src 'self' 'wasm-unsafe-eval' https://www.youtube.com https://s.ytimg.com https://www.gstatic.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://image.tmdb.org https://i.ytimg.com https://a.espncdn.com https://img.mlbstatic.com https://assets.nhle.com",
  // ESPN's clip CDN: the silent footage behind Sports › Leagues (server/src/sports/clips.ts; hls.js fetches, Safari plays it natively)
  "media-src 'self' blob: data: https://cmp-espn.media.dssott.com",
  "font-src 'self' data:",
  "connect-src 'self' https://image.tmdb.org https://api.themoviedb.org https://cmp-espn.media.dssott.com",
  "worker-src 'self' blob:",
  'frame-src https://www.youtube-nocookie.com https://www.youtube.com',
  // only the packaged LG app (clients/webos, a file:// page on the TV) may frame the app shell: no web page can be served from file:, so
  // this opens nothing to clickjacking from the internet
  'frame-ancestors file:',
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ');

export function securityHeaders(o: { https: boolean; html: boolean; api: boolean; csp?: string; /** extra connect-src origins (the watch-party relay) */ connect?: string[] }): Record<string, string> {
  const h: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  };
  if (o.https) h['Strict-Transport-Security'] = 'max-age=15552000';
  if (o.html) {
    // no X-Frame-Options on the app shell: CSP frame-ancestors (above) decides, and DENY would also refuse the LG app's frame
    let csp = o.csp === undefined ? DEFAULT_CSP : o.csp;
    if (o.csp === undefined && o.connect?.length) csp = csp.replace("connect-src 'self'", `connect-src 'self' ${o.connect.join(' ')}`);
    if (csp && csp !== 'off') h['Content-Security-Policy'] = csp;
  }
  if (o.api) h['X-Frame-Options'] = 'DENY';
  return h;
}

// ---------- Cloudflare Access ----------
export interface AccessConfig {
  /** e.g. "evsiu" for evsiu.cloudflareaccess.com (CF_ACCESS_TEAM_DOMAIN; a full host or URL works too) */
  teamDomain?: string;
  /** the Access application's AUD tag(s) (CF_ACCESS_AUD, comma list) */
  aud?: string[];
  /** override of the certs URL (tests) */
  certsUrl?: string;
}

export function accessConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AccessConfig {
  const aud = (env.CF_ACCESS_AUD ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { teamDomain: env.CF_ACCESS_TEAM_DOMAIN || undefined, aud: aud.length ? aud : undefined, certsUrl: env.CF_ACCESS_CERTS_URL || undefined };
}

const b64url = (s: string) => Buffer.from(s, 'base64url');

/**
 * Verifies Cloudflare Access's signed assertion (RS256 JWT in Cf-Access-Jwt-Assertion) against the team's public
 * keys: signature, issuer, audience, expiry. Without CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD it is not configured and
 * the gate falls back to the presence of the email header (documented as a residual risk).
 */
export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private inflight: Promise<void> | null = null;
  readonly issuer: string | undefined;
  private certsUrl: string | undefined;
  constructor(private cfg: AccessConfig, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {
    const t = cfg.teamDomain?.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const host = t ? (t.includes('.') ? t : `${t}.cloudflareaccess.com`) : undefined;
    this.issuer = host ? `https://${host}` : undefined;
    this.certsUrl = cfg.certsUrl ?? (host ? `https://${host}/cdn-cgi/access/certs` : undefined);
  }
  get configured(): boolean {
    return !!this.issuer && !!this.cfg.aud?.length && !!this.certsUrl;
  }
  private async refresh(force = false): Promise<void> {
    if (!force && this.keys.size && this.now() - this.fetchedAt < 3600_000) return;
    // at most one fetch every 30 s, whatever the traffic (an unknown kid can't make us hammer Cloudflare)
    if (this.now() - this.fetchedAt < 30_000 && this.keys.size) return;
    this.inflight ??= (async () => {
      try {
        const r = await this.fetchImpl(this.certsUrl!, { signal: AbortSignal.timeout(5000) });
        if (!r.ok) return;
        const j = (await r.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
        const next = new Map<string, KeyObject>();
        for (const k of j.keys ?? []) if (k.kid && k.kty === 'RSA') next.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
        if (next.size) {
          this.keys = next;
          this.fetchedAt = this.now();
        }
      } catch {
        /* keep the old keys */
      } finally {
        this.inflight = null;
      }
    })();
    await this.inflight;
  }
  /** the verified email (or sub), else null */
  async verify(token: string | undefined): Promise<string | null> {
    if (!this.configured || !token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    let header: { alg?: string; kid?: string };
    let payload: { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string; sub?: string };
    try {
      header = JSON.parse(b64url(parts[0]).toString('utf8'));
      payload = JSON.parse(b64url(parts[1]).toString('utf8'));
    } catch {
      return null;
    }
    if (header.alg !== 'RS256' || !header.kid) return null;
    await this.refresh();
    let key = this.keys.get(header.kid);
    if (!key) {
      await this.refresh(true);
      key = this.keys.get(header.kid);
    }
    if (!key) return null;
    const ok = verifySig('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]));
    if (!ok) return null;
    const t = this.now() / 1000;
    if (payload.iss !== this.issuer) return null;
    const auds = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
    if (!auds.some((a) => this.cfg.aud!.includes(a))) return null;
    if (typeof payload.exp !== 'number' || payload.exp < t - 30) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > t + 30) return null;
    return payload.email ?? payload.sub ?? 'access';
  }
}

// ---------- stream proxy path ----------
/**
 * The part of /api/stream/<token>/<rest> that is forwarded to Jellyfin. Fastify has already percent-decoded it once,
 * and WHATWG URL parsing (fetch) treats "%2e%2e" as "..", so a double-encoded dot segment would otherwise climb out of
 * /Videos/<item>/ to any Jellyfin endpoint with the viewer's token. Only plain path characters are allowed, no dot
 * segments, and the normalized URL must still be under /Videos/<the token's item>/.
 */
export function streamUpstreamUrl(base: string, rest: string, qs: string, itemId: string): string | null {
  if (!/^[A-Za-z0-9._~,=+/-]+$/.test(rest)) return null;
  const segs = rest.split('/');
  if (segs.some((s) => s === '.' || s === '..' || s === '')) return null;
  const m = rest.match(/^(?:videos|Videos)\/([0-9a-fA-F-]{32,36})\//);
  const item = itemId.replace(/-/g, '').toLowerCase();
  if (!m || m[1].replace(/-/g, '').toLowerCase() !== item) return null;
  let u: URL;
  try {
    u = new URL(`${base}/${rest}${qs}`);
  } catch {
    return null;
  }
  const b = new URL(base);
  if (u.origin !== b.origin) return null;
  const prefix = `${b.pathname.replace(/\/$/, '')}/videos/`.toLowerCase();
  const p = u.pathname.toLowerCase();
  if (!p.startsWith(prefix) || p.slice(prefix.length).split('/')[0].replace(/-/g, '') !== item) return null;
  return u.href;
}
