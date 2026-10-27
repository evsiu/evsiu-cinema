// Egress through the VPN. Everything that talks to third-party streaming hosts (live relay, channel probes, logos,
// guide downloads) goes out through gluetun's HTTP proxy when EGRESS_PROXY is set (http://192.168.12.90:8899). It fails
// CLOSED: if the tunnel or the proxy is down, those fetches simply error: there is no direct fallback, so the NAS's
// real IP is never shown to a channel host. LAN calls (Jellyfin, the arrs) keep using the plain fetch.
import { ProxyAgent, fetch as ufetch } from 'undici';

export function egressFetch(proxyUrl: string | undefined, base: typeof fetch = fetch): typeof fetch {
  const p = (proxyUrl ?? '').trim();
  if (!p || p === 'off') return base;
  const dispatcher = new ProxyAgent({ uri: p, connectTimeout: 10_000 });
  return ((input: unknown, init?: unknown) => ufetch(input as never, { ...(init as object), dispatcher } as never) as unknown as Promise<Response>) as typeof fetch;
}
