import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { MediaRelay } from '../../server/src/live/mediarelay';

describe('MediaRelay', () => {
  const body = Buffer.from('0123456789abcdef');
  const seen: Record<string, string | undefined>[] = [];
  const up = createServer((req, res) => {
    seen.push({ range: req.headers.range, ua: req.headers['user-agent'] as string });
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
    if (m) {
      const a = +m[1]!, b = m[2] ? +m[2] : body.length - 1;
      res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${body.length}`, 'content-length': b - a + 1 });
      return void res.end(body.subarray(a, b + 1));
    }
    res.writeHead(200, { 'content-length': body.length, 'accept-ranges': 'bytes' }).end(body);
  });
  const relay = new MediaRelay(fetch);
  afterAll(() => { up.close(); relay.stop(); });
  it('serves a registered URL, passes Range and the headers, and refuses anything else', async () => {
    await new Promise<void>((r) => up.listen(0, '127.0.0.1', r));
    await relay.start();
    expect(relay.port).toBeGreaterThan(0);
    const u = relay.local(`http://127.0.0.1:${(up.address() as AddressInfo).port}/x`, { 'User-Agent': 'UA1' })!;
    const full = await fetch(u);
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer()).toString()).toBe('0123456789abcdef');
    const part = await fetch(u, { headers: { Range: 'bytes=4-7' } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('4567');
    expect(seen.at(-1)).toMatchObject({ range: 'bytes=4-7', ua: 'UA1' });
    expect((await fetch(`http://127.0.0.1:${relay.port}/r/deadbeef`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${relay.port}/etc/passwd`)).status).toBe(404);
  });
});
