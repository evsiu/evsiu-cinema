// The watch-party relay on Node (tests, and self-hosting for anyone who'd rather not use Cloudflare): the same room
// logic as relay/worker.ts. `npx tsx relay/node.ts` listens on PARTY_RELAY_PORT (default 8790); put it behind TLS (wss).
import { createServer, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { ROOM_ID, type RelayFrame } from '../shared/party';
import { admit, farewell, receive, welcome, type Peer, type RoomHost } from './room';
import { handleLink, isLandingPath, LANDING_CSP_HEADERS, linkCors, linkPath, type LinkEntry } from './links';
import { landingHtml } from './landing';

export interface NodeRelay {
  port: number;
  url: string;
  /** drop every connection (tests: a lost relay) */
  kick(): void;
  close(): Promise<void>;
}

export async function startRelay(port = 0, host = '127.0.0.1', now: () => number = Date.now): Promise<NodeRelay> {
  const rooms = new Map<string, { peers: Map<WebSocket, Peer>; seq: number }>();
  const links = new Map<string, LinkEntry>();
  const http: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    const id = linkPath(path);
    if (id) {
      if (req.method === 'OPTIONS') return void res.writeHead(204, linkCors).end();
      let body = '';
      req.on('data', (c: Buffer) => void (body.length < 8192 && (body += c.toString())));
      req.on('end', () => {
        for (const [k, e] of links) if (e.x < now()) links.delete(k);
        const store = { get: async () => links.get(id), put: async (e: LinkEntry) => void links.set(id, e) };
        void handleLink(req.method ?? 'GET', body, store, now()).then((r) => res.writeHead(r.status, { ...linkCors, 'content-type': r.type ?? 'text/plain', 'cache-control': 'no-store' }).end(r.body));
      });
      return;
    }
    if (req.method === 'GET' && isLandingPath(path)) return void res.writeHead(200, LANDING_CSP_HEADERS).end(landingHtml);
    res.writeHead(200, { 'content-type': 'text/plain' }).end('evsiu party relay');
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  http.on('upgrade', (req, sock, head) => {
    const m = /^\/room\/([^/?]+)$/.exec(req.url ?? '');
    if (!m || !ROOM_ID.test(m[1])) return sock.destroy();
    wss.handleUpgrade(req, sock, head, (ws) => {
      const id = m[1];
      let room = rooms.get(id);
      if (!room) rooms.set(id, (room = { peers: new Map(), seq: 0 }));
      const r = room;
      const h: RoomHost = { peers: () => [...r.peers.values()], now, nextSeq: () => ++r.seq };
      const a = admit(h, h.peers());
      if ('refuse' in a) {
        ws.send(JSON.stringify(a.refuse));
        ws.close(1013, 'room full');
        return;
      }
      const peer: Peer = {
        state: a.state,
        send: (f: RelayFrame) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(f)),
        close: (c, why) => ws.close(c, why),
        save: () => undefined,
      };
      r.peers.set(ws, peer);
      welcome(h, peer);
      ws.on('message', (data, isBinary) => receive(h, peer, isBinary ? new ArrayBuffer(0) : data.toString()));
      ws.on('close', () => {
        farewell(h, peer);
        r.peers.delete(ws);
        if (!r.peers.size) rooms.delete(id);
      });
    });
  });
  await new Promise<void>((res) => http.listen(port, host, res));
  const p = (http.address() as { port: number }).port;
  return {
    port: p,
    url: `ws://${host}:${p}`,
    kick: () => {
      for (const c of wss.clients) c.terminate();
    },
    close: () =>
      new Promise<void>((res) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        http.close(() => res());
      }),
  };
}

// run directly: a standalone relay
if (process.argv[1] && /relay[\\/]node\.ts$/.test(process.argv[1])) {
  void startRelay(Number(process.env.PARTY_RELAY_PORT ?? 8790), process.env.PARTY_RELAY_HOST ?? '0.0.0.0').then((r) => console.log(`evsiu party relay on :${r.port}`));
}
