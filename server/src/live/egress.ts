// Egress through the VPN. Everything that talks to third-party streaming hosts (live relay, channel probes, logos,
// guide downloads) goes out through gluetun's HTTP proxy when EGRESS_PROXY is set (http://192.168.1.20:8899). It fails
// CLOSED: if the tunnel or the proxy is down, those fetches simply error: there is no direct fallback, so the NAS's
// real IP is never shown to a channel host. LAN calls (Jellyfin, the arrs) keep using the plain fetch.
import { ProxyAgent, fetch as ufetch } from 'undici';

export function egressFetch(proxyUrl: string | undefined, base: typeof fetch = fetch): typeof fetch {
  const p = (proxyUrl ?? '').trim();
  if (!p || p === 'off') return base;
  const dispatcher = new ProxyAgent({
    uri: p,
    connectTimeout: 10_000,
    // undici closes an idle connection after 4 s; a live playlist is polled every 6-10 s, so every poll paid a new CONNECT tunnel + TLS handshake
    // through the VPN proxy. 30 s keeps the tunnel to a channel's host open between polls (up to 2 min when the server says so).
    keepAliveTimeout: 30_000,
    keepAliveMaxTimeout: 120_000,
  });
  return ((input: unknown, init?: unknown) => ufetch(input as never, { ...(init as object), dispatcher } as never) as unknown as Promise<Response>) as typeof fetch;
}

/** hosts (and their subdomains) that skip the VPN: public sports-data APIs that refuse VPN exit addresses. ESPN answers 403 to the
 * gluetun exit since 6 Dec 2026, which hid every score, standing and game page. They are plain JSON / image APIs, not streaming hosts,
 * so the fail-closed rule above does not apply to them. `EGRESS_DIRECT_HOSTS` overrides the list ("off" = everything through the VPN). */
export const DEFAULT_DIRECT_HOSTS = ['espn.com', 'espncdn.com'];
export function directHosts(env: string | undefined): string[] {
  const v = (env ?? '').trim();
  if (v.toLowerCase() === 'off') return [];
  return v ? v.split(/[\s,]+/).map((h) => h.toLowerCase().replace(/^\./, '')).filter(Boolean) : DEFAULT_DIRECT_HOSTS;
}
export function splitFetch(viaVpn: typeof fetch, direct: typeof fetch, hosts: string[]): typeof fetch {
  if (!hosts.length || viaVpn === direct) return viaVpn;
  const isDirect = (input: unknown): boolean => {
    try {
      const u = input instanceof URL ? input : new URL(typeof input === 'string' ? input : (input as Request).url);
      const h = u.hostname.toLowerCase();
      return hosts.some((d) => h === d || h.endsWith(`.${d}`));
    } catch { return false; }
  };
  return ((input: unknown, init?: unknown) => (isDirect(input) ? direct : viaVpn)(input as never, init as never)) as typeof fetch;
}
