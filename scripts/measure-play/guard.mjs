// Read-only door to Jellyfin for a test copy of the server. Lets through reads, sign-in, "what can this device play", keep-alives and the end of the
// test's own conversions. Everything else (rescans, passwords, settings, play reports, resume points) is refused and written down.
import http from 'node:http';
const up = new URL(process.env.JF_REAL), port = Number(process.env.GUARD_PORT ?? 8199);
const refused = {}, plays = new Map();
const ok = (m, p, id) => m === 'GET' || m === 'HEAD' || (m === 'DELETE' && /^\/Videos\/ActiveEncodings$/i.test(p) && plays.has(id)) || (m === 'POST' && /^\/(Users\/AuthenticateByName|Items\/[^/]+\/PlaybackInfo|LiveTv\/Programs|Sessions\/Playing\/Ping)$/i.test(p));
http.createServer((q, s) => {
  const u = new URL(q.url, 'http://x');
  if (u.pathname === '/__end') {
    const all = [...plays].map(([id, dev]) => new Promise((r) => http.request({ host: up.hostname, port: up.port, method: 'DELETE', path: `/Videos/ActiveEncodings?deviceId=${encodeURIComponent(dev)}&playSessionId=${id}`, headers: { authorization: `MediaBrowser Token="${process.env.JELLYFIN_API_KEY}"` } }, (x) => { x.resume(); r(x.statusCode); }).on('error', () => r(0)).end()));
    return void Promise.all(all).then((c) => { plays.clear(); s.end(JSON.stringify({ ended: c, refused })); });
  }
  const id = u.searchParams.get('PlaySessionId') ?? u.searchParams.get('playSessionId'), dev = u.searchParams.get('DeviceId') ?? u.searchParams.get('deviceId');
  if (id && dev && /^\/videos\//i.test(u.pathname)) plays.set(id, dev);
  if (!ok(q.method, u.pathname, id)) { const k = `${q.method} ${u.pathname.replace(/[0-9a-f-]{32,36}/gi, '*')}`; refused[k] = (refused[k] ?? 0) + 1; q.resume(); s.writeHead(403); return void s.end('{}'); }
  const o = http.request({ host: up.hostname, port: up.port, method: q.method, path: q.url, headers: { ...q.headers, host: up.host } }, (x) => { s.writeHead(x.statusCode, x.headers); x.pipe(s); });
  o.on('error', () => { if (!s.headersSent) s.writeHead(502); s.end(); }); s.on('close', () => o.destroy()); q.pipe(o);
}).listen(port, '127.0.0.1');
