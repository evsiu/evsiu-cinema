// The server out of reach. Chromium can pretend to be offline; Safari's and Firefox's test builds can't once a service worker is involved
// (WebKit answers a reload with "internal error"). There the page talks to the server through this relay, and "gone" hangs up and refuses
// every new connection: what a phone meets away from home with its Wi-Fi still on.
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import type { BrowserContext } from '@playwright/test';

export type Reach = { base: string; gone: () => Promise<void>; back: () => Promise<void>; close: () => Promise<void> };

export async function reach(ctx: BrowserContext, baseURL: string, relay = ctx.browser()?.browserType().name() !== 'chromium'): Promise<Reach> {
  if (!relay) return { base: '', gone: () => ctx.setOffline(true), back: () => ctx.setOffline(false), close: async () => undefined };
  const to = Number(new URL(baseURL).port);
  const open = new Set<Socket>();
  let server: Server;
  const listen = (port: number) => new Promise<number>((res) => {
    server = createServer((a) => {
      const b = connect(to, '127.0.0.1');
      for (const [x, y] of [[a, b], [b, a]] as const) {
        open.add(x);
        x.on('error', () => y.destroy()).on('close', () => (open.delete(x), y.destroy())).pipe(y);
      }
    }).listen(port, '127.0.0.1', () => res((server.address() as AddressInfo).port));
  });
  const stop = () => new Promise<void>((res) => {
    server.close(() => res());
    for (const s of open) s.destroy();
  });
  const port = await listen(0);
  return { base: `http://127.0.0.1:${port}`, gone: stop, back: async () => void (await listen(port)), close: stop };
}
