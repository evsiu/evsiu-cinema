// A loopback HTTP relay for ffmpeg. ffmpeg 8's HTTPS-through-proxy handshake fails against gluetun's HTTP proxy
// (curl / yt-dlp / undici are fine), so the preview muxer reads plain http://127.0.0.1:<port>/r/<id> and this relay
// fetches the real (googlevideo) URL through the VPN proxy, range requests included (ffmpeg seeks with them).
// It listens on loopback only and only serves URLs registered by the muxer; fails closed like the rest of the egress.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';

type Target = { url: string; headers: Record<string, string>; at: number };

export class MediaRelay {
  private server: Server | null = null;
  private targets = new Map<string, Target>();
  port = 0;
  constructor(private f: typeof fetch) {}

  start(): Promise<void> {
    if (this.server) return Promise.resolve();
    const s = createServer((req, res) => {
      const id = /^\/r\/([a-f0-9]+)/.exec(req.url ?? '')?.[1];
      const t = id ? this.targets.get(id) : undefined;
      if (!t) return void res.writeHead(404).end();
      const headers: Record<string, string> = { ...t.headers };
      if (typeof req.headers.range === 'string') headers.Range = req.headers.range;
      const ac = new AbortController();
      res.on('close', () => ac.abort());
      this.f(t.url, { headers, signal: ac.signal, redirect: 'follow' })
        .then(async (up) => {
          const out: Record<string, string> = {};
          for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
            const v = up.headers.get(k);
            if (v) out[k] = v;
          }
          res.writeHead(up.status, out);
          if (req.method === 'HEAD' || !up.body) return void res.end();
          const rd = up.body.getReader();
          for (;;) {
            const { done, value } = await rd.read();
            if (done) break;
            if (!res.write(value)) await new Promise((r) => res.once('drain', r));
          }
          res.end();
        })
        .catch(() => {
          if (!res.headersSent) res.writeHead(502);
          res.end();
        });
    });
    this.server = s;
    return new Promise((ok) => s.listen(0, '127.0.0.1', () => ((this.port = (s.address() as AddressInfo).port), s.unref(), ok())));
  }

  /** a local URL for `url` (fetched with these headers through the egress fetch); undefined until the relay is listening */
  local(url: string, headers: Record<string, string> = {}): string | undefined {
    if (!this.port) return undefined;
    const now = Date.now();
    for (const [k, v] of this.targets) if (now - v.at > 15 * 60_000) this.targets.delete(k);
    const id = randomBytes(8).toString('hex');
    this.targets.set(id, { url, headers, at: now });
    return `http://127.0.0.1:${this.port}/r/${id}`;
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    this.port = 0;
  }
}
