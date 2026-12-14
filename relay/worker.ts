// Cloudflare Worker + Durable Object for the watch-party relay (free plan: SQLite-backed Durable Objects, WebSocket
// hibernation). One Durable Object per room id; it keeps no storage beyond each socket's small attachment and a frame
// counter, and that counter is deleted when the last member leaves: an ended party leaves nothing behind. Chat and
// controls pass through end-to-end encrypted and are never stored. Deploy: relay/README.md.
import { ROOM_ID, type RelayFrame } from '../shared/party';
import { admit, farewell, receive, welcome, type Peer, type PeerState, type RoomHost } from './room';
import { handleLink, isLandingPath, LANDING_CSP_HEADERS, linkCors, linkPath, type LinkEntry } from './links';
import { landingHtml } from './landing';

/* minimal ambient types, so this file type-checks without @cloudflare/workers-types */
interface CfWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(v: unknown): void;
  deserializeAttachment(): unknown;
}
interface DoState {
  acceptWebSocket(ws: CfWebSocket): void;
  getWebSockets(): CfWebSocket[];
  storage: { get<T>(k: string): Promise<T | undefined>; put(k: string, v: unknown): Promise<void>; deleteAll(): Promise<void>; setAlarm(at: number): Promise<void> };
  blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
}
interface DoNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(req: Request): Promise<Response> };
}
interface Env {
  ROOMS: DoNamespace;
  LINKS: DoNamespace;
}
declare const WebSocketPair: { new (): { 0: CfWebSocket; 1: CfWebSocket } };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = /^\/room\/([^/]+)$/.exec(url.pathname);
    if (url.pathname === '/' || url.pathname === '/healthz') return new Response('evsiu party relay', { status: 200 });
    // short party links: the sealed invite (one Durable Object per link, gone when it expires) and the page a link opens
    const link = linkPath(url.pathname);
    if (link) {
      if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: linkCors });
      const r = await env.LINKS.get(env.LINKS.idFromName(link)).fetch(req);
      return new Response(await r.text(), { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'text/plain', ...linkCors, 'cache-control': 'no-store' } });
    }
    if (req.method === 'GET' && isLandingPath(url.pathname)) return new Response(landingHtml, { status: 200, headers: LANDING_CSP_HEADERS });
    if (!m || !ROOM_ID.test(m[1])) return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('websocket only', { status: 426 });
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class PartyRoom {
  private seq = 0;
  constructor(private state: DoState) {
    void state.blockConcurrencyWhile(async () => {
      // only every 50th number is stored: after a wake-up, jump past any number that may already have been handed out,
      // because connected members ignore a number that does not move forward
      this.seq = ((await state.storage.get<number>('seq')) ?? 0) + 50;
      await state.storage.put('seq', this.seq);
    });
  }
  private peer(ws: CfWebSocket): Peer {
    const state = (ws.deserializeAttachment() as PeerState | null) ?? { id: 'unknown', joinedAt: 0, tokens: 0, refilledAt: 0, strikes: 0 };
    return {
      state,
      send: (f: RelayFrame) => {
        try {
          ws.send(JSON.stringify(f));
        } catch {
          /* gone */
        }
      },
      close: (c, r) => {
        try {
          ws.close(c, r);
        } catch {
          /* gone */
        }
      },
      save: () => ws.serializeAttachment(state),
    };
  }
  private host(): RoomHost {
    return {
      peers: () => this.state.getWebSockets().map((w) => this.peer(w)),
      now: () => Date.now(),
      nextSeq: () => {
        this.seq++;
        if (this.seq % 50 === 0) void this.state.storage.put('seq', this.seq);
        return this.seq;
      },
    };
  }
  async fetch(_req: Request): Promise<Response> {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const host = this.host();
    const a = admit(host, host.peers());
    this.state.acceptWebSocket(server);
    if ('refuse' in a) {
      server.send(JSON.stringify(a.refuse));
      server.close(1013, 'room full');
    } else {
      server.serializeAttachment(a.state);
      welcome(this.host(), this.peer(server));
    }
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: CfWebSocket });
  }
  async webSocketMessage(ws: CfWebSocket, msg: string | ArrayBuffer): Promise<void> {
    receive(this.host(), this.peer(ws), msg);
  }
  async webSocketClose(ws: CfWebSocket): Promise<void> {
    farewell(this.host(), this.peer(ws));
    await this.emptied(ws);
  }
  async webSocketError(ws: CfWebSocket): Promise<void> {
    farewell(this.host(), this.peer(ws));
    await this.emptied(ws);
  }
  /** the last member left: the room's counter goes too (a member who comes back starts a fresh count, which the
   *  engine accepts: a relay hello resets its frame order) */
  private async emptied(gone: CfWebSocket) {
    if (this.state.getWebSockets().some((w) => w !== gone)) return;
    this.seq = 0;
    await this.state.storage.deleteAll();
  }
}

/** one short link: its sealed invite, kept until the invite expires (an alarm then deletes it) */
export class PartyLink {
  constructor(private state: DoState) {}
  async fetch(req: Request): Promise<Response> {
    const store = {
      get: () => this.state.storage.get<LinkEntry>('e'),
      put: async (e: LinkEntry) => {
        await this.state.storage.put('e', e);
        await this.state.storage.setAlarm(e.x);
      },
    };
    const r = await handleLink(req.method, req.method === 'PUT' ? await req.text() : '', store);
    return new Response(r.body, { status: r.status, headers: { 'content-type': r.type ?? 'text/plain' } });
  }
  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}
