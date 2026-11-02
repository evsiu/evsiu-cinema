// Egress through the VPN. Everything that talks to third-party streaming hosts (live relay, channel probes, logos,
// guide downloads) goes out through gluetun's HTTP proxy when EGRESS_PROXY is set (http://192.168.12.90:8899). It fails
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
