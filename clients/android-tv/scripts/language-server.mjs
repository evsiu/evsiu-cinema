// The film for emulator-languages.sh: a file with byte ranges, its subtitles in 30 s windows, and the whole-track subtitle address,
// which never answers (a server that first has to read the whole film: Ray Gunn on the Zidoo, 22 Dec 2026).
//   node language-server.mjs <film.mkv> <port>
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';

const [film, port] = process.argv.slice(2);
const size = statSync(film).size;
const clock = (s) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.000`;

createServer((req, res) => {
  console.log(req.url, req.headers.range ?? '');
  const w = /^\/cues\/(\d+)\.vtt$/.exec(req.url);
  if (w) {
    const from = Number(w[1]) * 30;
    const cues = Array.from({ length: 15 }, (_, i) => `${clock(from + i * 2)} --> ${clock(from + i * 2 + 2)}\nWINDOW LINE ${from + i * 2}\n`);
    res.writeHead(200, { 'content-type': 'text/vtt' });
    return res.end(`WEBVTT\n\n${cues.join('\n')}`);
  }
  if (req.url.startsWith('/whole/')) return; // never answers
  if (req.url !== '/film.mkv') return res.writeHead(404).end();
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const a = m ? Number(m[1]) : 0;
  const b = m && m[2] ? Number(m[2]) : size - 1;
  if (a >= size) return res.writeHead(416, { 'content-range': `bytes */${size}` }).end();
  res.writeHead(m ? 206 : 200, { 'content-type': 'video/x-matroska', 'accept-ranges': 'bytes', 'content-length': b - a + 1, ...(m ? { 'content-range': `bytes ${a}-${b}/${size}` } : {}) });
  createReadStream(film, { start: a, end: b }).pipe(res);
}).listen(Number(port), '127.0.0.1');
