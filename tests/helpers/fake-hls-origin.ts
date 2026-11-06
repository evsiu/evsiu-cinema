// A small configurable fake HLS origin (Node http) for live start-up tests and the simulation in scripts/live-sim.ts.
// One origin serves any number of "channels", each under /<name>/master.m3u8 (or /<name>/index.m3u8 for a media-only stream):
//   latencyMs     added before every response header (a slow origin's first byte)
//   bandwidthBps  cap on segment body speed (bytes/s); 0 = unthrottled
//   mode          'ok' | 'dead404' (every URL 404) | 'hang' (never answers) | 'segHang' (playlists answer, segments never do) | 'badBody' (200 with HTML)
//                 | 'seg404' (playlists answer, every segment is 404: a window that rolled / a dead feed)
// The live window slides with the clock: `windowSegs` segments of `segDur` seconds, the newest one is the one being written.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeChannel {
  latencyMs?: number;
  bandwidthBps?: number;
  mode?: 'ok' | 'dead404' | 'hang' | 'segHang' | 'badBody' | 'seg404';
  /** master playlist with these renditions (bits/s, best last); omitted = a media playlist at index.m3u8 only */
  ladder?: number[];
  segDur?: number;
  windowSegs?: number;
  segBytes?: number;
}
export interface FakeOrigin {
  url: string;
  port: number;
  set(name: string, c: FakeChannel): void;
  hits: { path: string; at: number }[];
  close(): Promise<void>;
}

const path0 = (req: IncomingMessage) => (req.url ?? '/').split('?')[0];

export async function startFakeHlsOrigin(channels: Record<string, FakeChannel> = {}): Promise<FakeOrigin> {
  const conf = new Map(Object.entries(channels));
  const t0 = Date.now();
  const hits: { path: string; at: number }[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-expose-headers', '*');
    if (path0(req) === '/hint/master.m3u8') res.setHeader('x-evsiu-start', 'safe');
    const path = (req.url ?? '/').split('?')[0]!;
    hits.push({ path, at: Date.now() });
    const [, name, ...rest] = path.split('/');
    const c = conf.get(name ?? '');
    if (!c) return void res.writeHead(404).end();
    const file = rest.join('/');
    const isSeg = /\.ts$/.test(file);
    const mode = c.mode ?? 'ok';
    if (mode === 'hang' || (mode === 'segHang' && isSeg)) return; // never answers (the socket is closed with the origin)
    const send = () => {
      if (mode === 'dead404' || (mode === 'seg404' && isSeg)) return void res.writeHead(404).end();
      if (mode === 'badBody') return void res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end('<html>error</html>');
      const segDur = c.segDur ?? 4;
      const win = c.windowSegs ?? 6;
      const seq = Math.floor((Date.now() - t0) / 1000 / segDur) + 100;
      const media = (_rendition: string) => {
        const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.ceil(segDur)}`, `#EXT-X-MEDIA-SEQUENCE:${seq - win + 1}`];
        for (let n = seq - win + 1; n <= seq; n++) lines.push(`#EXTINF:${segDur.toFixed(3)},`, `seg${n}.ts`);
        return lines.join('\n') + '\n';
      };
      if (file === 'master.m3u8' && c.ladder) {
        const body = ['#EXTM3U', ...c.ladder.flatMap((bw, i) => [`#EXT-X-STREAM-INF:BANDWIDTH=${bw},RESOLUTION=${Math.round((bw / 1e6) * 200)}x${Math.round((bw / 1e6) * 112)},CODECS="avc1.64001f,mp4a.40.2"`, `v${i}/index.m3u8`])].join('\n') + '\n';
        return void res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end(body);
      }
      if (file === 'index.m3u8') return void res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end(media(''));
      const v = /^v(\d+)\/index\.m3u8$/.exec(file);
      if (v && c.ladder) return void res.writeHead(200, { 'content-type': 'application/vnd.apple.mpegurl' }).end(media(''));
      if (isSeg) {
        const total = c.segBytes ?? 200_000;
        res.writeHead(200, { 'content-type': 'video/mp2t', 'content-length': String(total) });
        const bps = c.bandwidthBps ?? 0;
        if (!bps) return void res.end(Buffer.alloc(total, 1));
        // throttle: 20 ms ticks
        let sent = 0;
        const per = Math.max(1, Math.round(bps / 50));
        const tick = setInterval(() => {
          const n = Math.min(per, total - sent);
          sent += n;
          if (res.destroyed) return clearInterval(tick);
          res.write(Buffer.alloc(n, 1));
          if (sent >= total) { clearInterval(tick); res.end(); }
        }, 20);
        res.on('close', () => clearInterval(tick));
        return;
      }
      res.writeHead(404).end();
    };
    if (c.latencyMs) setTimeout(send, c.latencyMs).unref();
    else send();
  };
  const server: Server = createServer(handle);
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    set: (name, c) => void conf.set(name, c),
    hits,
    close: () => new Promise<void>((ok) => { sockets.forEach((s) => s.destroy()); server.close(() => ok()); }),
  };
}
