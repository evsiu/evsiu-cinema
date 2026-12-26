// Egress through the VPN. Everything that talks to third-party streaming hosts (live relay, channel probes, logos,
// guide downloads) goes out through gluetun's HTTP proxy when EGRESS_PROXY is set (http://192.168.1.20:8899). It fails
// CLOSED: if the tunnel or the proxy is down, those fetches simply error: there is no direct fallback, so the NAS's
// real IP is never shown to a channel host. LAN calls (Jellyfin, the arrs) keep using the plain fetch.
import { ProxyAgent, fetch as ufetch } from 'undici';
import { isPrivateHost } from './livehls';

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

/**
 * For what talks to both our own services and the indexers: ours stay on the home network, every other host goes through the VPN, with no
 * direct fallback. Prowlarr answers an NZB download with a redirect to the indexer itself (it refuses to turn that off for Usenet), so
 * following it from here showed the indexer the home address even with Prowlarr behind the VPN (26 Dec 2026). `own` = our services' addresses,
 * for one that is set up under a public name.
 */
export function outsideViaVpn(viaVpn: typeof fetch, direct: typeof fetch, own: (string | undefined)[] = []): typeof fetch {
  if (viaVpn === direct) return direct;
  const host = (u: string): string => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
  const ours = new Set(own.map((u) => host(u ?? '')).filter(Boolean));
  return ((input: unknown, init?: unknown) => {
    const h = host(input instanceof URL ? input.href : typeof input === 'string' ? input : (input as Request).url);
    return (h && (ours.has(h) || isPrivateHost(h)) ? direct : viaVpn)(input as never, init as never);
  }) as typeof fetch;
}

/**
 * Is a VPN really in front of the live requests? Some free channels are re-streams of paid ones (server/src/live/iptvorg.ts isRestream);
 * Edison (12 Dec 2026): those play only through a VPN, and the app checks for it before streaming. EGRESS_PROXY must be set, and the
 * address the world sees through it must differ from the server's own (a plain proxy with no tunnel shows the same address). gluetun's
 * proxy fails closed when the tunnel drops, so a request that fails through it also counts as no VPN.
 */
export class VpnCheck {
  private state: { up: boolean; at: number; why: string } = { up: false, at: 0, why: 'not checked yet' };
  private busy?: Promise<boolean>;
  private timer?: ReturnType<typeof setInterval>;
  version = 0;
  constructor(private o: { configured: boolean; viaVpn: typeof fetch; direct: typeof fetch; traceUrl?: string; now?: () => number; log?: (m: string) => void }) {}
  get configured(): boolean { return this.o.configured; }
  private now(): number { return (this.o.now ?? Date.now)(); }
  private async ip(f: typeof fetch): Promise<string> {
    let last: unknown;
    // two independent answers, in case one service refuses VPN exits
    for (const u of this.o.traceUrl ? [this.o.traceUrl] : ['https://www.cloudflare.com/cdn-cgi/trace', 'https://api.ipify.org']) {
      try {
        const r = await f(u, { signal: AbortSignal.timeout(8_000), headers: { 'user-agent': 'evsiu-cinema/vpn-check' } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const t = await r.text();
        const ip = (/^ip=(.+)$/m.exec(t)?.[1] ?? (/^[0-9a-f.:]+$/i.test(t.trim()) ? t.trim() : '')).trim();
        if (ip) return ip;
        throw new Error('no address in the answer');
      } catch (e) { last = e; }
    }
    throw last instanceof Error ? last : new Error('no answer');
  }
  private async run(): Promise<boolean> {
    let up = false;
    let why = '';
    if (!this.o.configured) why = 'no VPN is set up (EGRESS_PROXY)';
    else {
      try {
        const via = await this.ip(this.o.viaVpn);
        const own = await this.ip(this.o.direct).catch(() => '');
        up = via !== own;
        why = up ? 'ok' : 'the proxy shows the server\'s own address';
      } catch (e) { why = `the VPN does not answer (${(e as Error).message})`; }
    }
    if (up !== this.state.up || why !== this.state.why) { this.version++; this.o.log?.(`vpn check: ${up ? 'VPN up' : `no VPN: ${why}`}`); }
    this.state = { up, at: this.now(), why };
    return up;
  }
  /** the last answer (false until the first check) */
  up(): boolean { return this.state.up; }
  status(): { up: boolean; checkedAt: number; why: string } { return { up: this.state.up, checkedAt: this.state.at, why: this.state.why }; }
  /** a fresh answer: re-checked when the last one is older than maxAgeMs (a "no" is always re-checked, so a VPN that comes back counts at once) */
  ensure(maxAgeMs = 60_000): Promise<boolean> {
    if (this.state.at && this.now() - this.state.at < maxAgeMs && this.state.up) return Promise.resolve(true);
    return (this.busy ??= this.run().finally(() => { this.busy = undefined; }));
  }
  /** every 5 min while it is up; every 30 s while it is down, so the channels that need it are back soon after it is */
  start(everyMs = 5 * 60_000, downMs = 30_000): void {
    void this.ensure(0);
    this.timer = setInterval(() => {
      if (!this.o.configured && this.state.at) return;
      if (!this.state.up || this.now() - this.state.at >= everyMs) void this.ensure(0);
    }, downMs);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }
}

/**
 * Can the server reach the outside the way the channels are reached (through the VPN proxy when there is one)? A yes is kept `keepMs`, a no is
 * asked again every time. An outage of ours must not be taken for hundreds of dead channels.
 */
export function reachable(f: typeof fetch, keepMs = 60_000, now: () => number = Date.now): () => Promise<boolean> {
  let okAt = -Infinity;
  let busy: Promise<boolean> | undefined;
  const ask = async (): Promise<boolean> => {
    for (const u of ['https://www.cloudflare.com/cdn-cgi/trace', 'https://api.ipify.org', 'https://iptv-org.github.io/']) {
      try {
        const r = await f(u, { signal: AbortSignal.timeout(8_000), headers: { 'user-agent': 'evsiu-cinema/reach-check' } });
        void r.body?.cancel().catch(() => undefined);
        if (r.ok) { okAt = now(); return true; }
      } catch { /* the next one */ }
    }
    return false;
  };
  return () => (now() - okAt < keepMs ? Promise.resolve(true) : (busy ??= ask().finally(() => { busy = undefined; })));
}

/** refuses every request to a re-stream host while no VPN is up, so nothing (relay, probes, previews, the channel check) can fetch one
 * from the home address. `isRestream` is iptvorg.ts's test, passed in to keep this module free of lineup code. */
export function restreamGuard(base: typeof fetch, isRestream: (url: string) => boolean, vpnUp: () => boolean): typeof fetch {
  return ((input: unknown, init?: unknown) => {
    const raw = input instanceof URL ? input.toString() : typeof input === 'string' ? input : (input as Request | undefined)?.url ?? '';
    if (!vpnUp() && isRestream(raw)) return Promise.reject(Object.assign(new Error('this stream plays only through a VPN, and none is up'), { code: 'vpn_required' }));
    return base(input as never, init as never);
  }) as typeof fetch;
}
