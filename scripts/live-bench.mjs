#!/usr/bin/env node
// Live TV start-up bench: asks the running BFF for each channel exactly the way the player does and records how long every step took.
//
//   node scripts/live-bench.mjs --session <token> --ids jf-abc,jf-def          # these channels
//   node scripts/live-bench.mjs --session <token> --names "CNN,BBC News"       # channels by name (case-insensitive)
//   node scripts/live-bench.mjs --session <token> --all [--limit 200] [--sample 50]
//   node scripts/live-bench.mjs --profile <profileId> [--pin 1234] --all       # sign in instead of passing a session
//
// Options: --base http://127.0.0.1:8473  --concurrency 2  --gap-ms 2300  --window-s 10  --max-mb 40  --timeout-s 30  --out live-bench-<time>.json
//          --first-level best|lowest   (which rendition to request first; the player now starts on the best)
// The session token is the browser's localStorage "evsiu.cinema.live.session" (or --profile/--pin to sign in).
//
// Per channel (sequential, like hls.js): POST /api/play/<id> -> GET master -> GET start rendition playlist -> GET the segment hls.js starts
// on (liveSyncDurationCount behind the edge) -> keep fetching the following segments until --window-s seconds have passed since that first
// segment was requested. Records time-to-playlist, time-to-first-segment, bytes/s over the window, the rendition, which upstream stream
// the relay chose (decoded from the rewritten playlist link), and the failure reason. Ends the play with a stop report so no screen stays in use.
//
// Read-only: it changes nothing but what watching a channel changes (a play session, closed again at once). No favourites, library, settings.
// Rate limits: at most --concurrency channels at a time (default 2) and one new channel per --gap-ms (default 2300 ms = under the server's
// 30 plays/minute limit), so --all on ~1500 channels takes about an hour. A 429 waits for Retry-After. Ctrl-C writes what it has.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// ---------- pure parts (unit-tested in tests/unit/live-bench.test.ts) ----------

export function parseArgs(argv) {
  const o = { base: 'http://127.0.0.1:8473', concurrency: 2, gapMs: 2300, windowS: 10, maxMb: 40, timeoutS: 30, firstLevel: 'best', ids: [], names: [], all: false, limit: 0, sample: 0 };
  const val = (i) => argv[i + 1];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--base': o.base = val(i++).replace(/\/+$/, ''); break;
      case '--session': o.session = val(i++); break;
      case '--profile': o.profile = val(i++); break;
      case '--pin': o.pin = val(i++); break;
      case '--ids': o.ids = val(i++).split(',').map((x) => x.trim()).filter(Boolean); break;
      case '--names': o.names = val(i++).split(',').map((x) => x.trim()).filter(Boolean); break;
      case '--all': o.all = true; break;
      case '--limit': o.limit = Number(val(i++)); break;
      case '--sample': o.sample = Number(val(i++)); break;
      case '--concurrency': o.concurrency = Number(val(i++)); break;
      case '--gap-ms': o.gapMs = Number(val(i++)); break;
      case '--window-s': o.windowS = Number(val(i++)); break;
      case '--max-mb': o.maxMb = Number(val(i++)); break;
      case '--timeout-s': o.timeoutS = Number(val(i++)); break;
      case '--first-level': o.firstLevel = val(i++) === 'lowest' ? 'lowest' : 'best'; break;
      case '--out': o.out = val(i++); break;
      case '--help': case '-h': o.help = true; break;
      default: throw new Error(`unknown option ${a}`);
    }
  }
  o.concurrency = Math.max(1, Math.min(6, Math.floor(o.concurrency) || 2));
  o.gapMs = Math.max(0, o.gapMs);
  return o;
}

/** nearest-rank percentile of a numeric array (any order); null for an empty one */
export function percentile(xs, p) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1))];
}

/** deterministic shuffle (mulberry32) so --sample picks the same channels on a re-run */
export function sampleOf(xs, n, seed = 7) {
  const a = [...xs];
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return n > 0 ? a.slice(0, n) : a;
}

/** which channels to test, from the guide's channel list and the options */
export function selectChannels(channels, o) {
  let list = channels;
  if (o.ids.length || o.names.length) {
    const ids = new Set(o.ids);
    const names = new Set(o.names.map((n) => n.toLowerCase()));
    list = channels.filter((c) => ids.has(c.id) || names.has(String(c.name).toLowerCase()));
  } else if (!o.all) return [];
  if (o.sample > 0) list = sampleOf(list, o.sample);
  if (o.limit > 0) list = list.slice(0, o.limit);
  return list;
}

/** the renditions of a master playlist, absolute URLs; [] for a media playlist */
export function parseMaster(text, base) {
  const out = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const next = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
    if (!next) continue;
    out.push({
      url: new URL(next, base).toString(),
      bw: Number(/BANDWIDTH=(\d+)/.exec(lines[i])?.[1] ?? 0),
      res: /RESOLUTION=(\d+x\d+)/.exec(lines[i])?.[1] ?? '',
      hevc: /hvc1|hev1|dvh1/i.test(/CODECS="([^"]*)"/.exec(lines[i])?.[1] ?? ''),
    });
  }
  return out;
}

/** the rendition the player asks for first: the best H.264 up to ~19 Mbit/s (its 20 Mbit/s start estimate), or the lowest */
export function pickRendition(vs, which = 'best') {
  if (!vs.length) return undefined;
  if (which === 'lowest') return [...vs].sort((a, b) => a.bw - b.bw)[0];
  const fit = vs.filter((v) => v.bw <= 19_000_000);
  const h264 = fit.filter((v) => !v.hevc);
  const pool = h264.length ? h264 : fit.length ? fit : [...vs].sort((a, b) => a.bw - b.bw).slice(0, 1);
  return [...pool].sort((a, b) => b.bw - a.bw)[0];
}

/** the media segments of a playlist: absolute URL + duration; `ended` for a VOD/ENDLIST playlist */
export function parseMedia(text, base) {
  const segs = [];
  let dur = 0;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (l.startsWith('#EXTINF:')) dur = Number.parseFloat(l.slice(8)) || 0;
    else if (l && !l.startsWith('#')) { try { segs.push({ url: new URL(l, base).toString(), dur }); } catch { /* skip */ } dur = 0; }
  }
  const td = Number(/#EXT-X-TARGETDURATION:(\d+(?:\.\d+)?)/.exec(text)?.[1] ?? 0) || Math.max(1, ...segs.map((s) => s.dur));
  return { segs, td, ended: text.includes('#EXT-X-ENDLIST') };
}

/** index in `segs` where hls.js starts a live play: liveSyncDurationCount target durations behind the edge, never the newest entry */
export function startIndex(segs, td, syncCount = 5) {
  if (!segs.length) return -1;
  const total = segs.reduce((a, s) => a + (s.dur || td), 0);
  const pos = Math.max(0, total - syncCount * td);
  let acc = 0;
  let i = 0;
  for (; i < segs.length; i++) { acc += segs[i].dur || td; if (acc > pos) break; }
  return Math.min(i, segs.length > 3 ? segs.length - 2 : segs.length - 1);
}

const b64u = (s) => Buffer.from(s, 'base64url').toString('utf8');
/** the upstream URL behind a relay link (/api/livehls/<tok>/<base64url>.m3u8); undefined for the short ids of very long URLs */
export function upstreamOfRelayUrl(u) {
  const m = /\/api\/livehls\/[^/]+\/([^/.?]+)(?:\.[a-z0-9]{1,5})?(?:\?|$)/i.exec(u);
  if (!m || m[1].startsWith('~')) return undefined;
  try { return b64u(m[1]); } catch { return undefined; }
}
export function hostOf(u) { try { return new URL(u).host; } catch { return ''; } }

/** a failure, in words an operator can group by */
export function classifyFailure(stage, status, message = '') {
  if (/aborted|timeout|timed out/i.test(message)) return `${stage}: timeout`;
  if (status === 503 && /unavailable|on air/i.test(message)) return `${stage}: channel unavailable (all streams down)`;
  if (status === 429) return `${stage}: rate limited`;
  if (status === 401) return `${stage}: session expired`;
  if (status === 404 || status === 410) return `${stage}: gone (${status})`;
  if (status >= 500) return `${stage}: server error ${status}`;
  if (status >= 400) return `${stage}: HTTP ${status}`;
  return `${stage}: ${message || 'failed'}`;
}

export function summarize(rows) {
  const ok = rows.filter((r) => !r.failure);
  const col = (k) => ok.map((r) => r[k]).filter((x) => typeof x === 'number');
  const stat = (k) => ({ p50: percentile(col(k), 50), p90: percentile(col(k), 90), max: percentile(col(k), 100) });
  const reasons = {};
  for (const r of rows) if (r.failure) reasons[r.failure] = (reasons[r.failure] ?? 0) + 1;
  return { channels: rows.length, ok: ok.length, failed: rows.length - ok.length, tPlayMs: stat('tPlayMs'), tPlaylistMs: stat('tPlaylistMs'), tFirstSegMs: stat('tFirstSegMs'), ttfsMs: stat('ttfsMs'), bytesPerSec: { p50: percentile(col('bps'), 50), p10: percentile(col('bps'), 10) }, reasons };
}

export const slowest = (rows, n = 30) => rows.filter((r) => !r.failure && typeof r.ttfsMs === 'number').sort((a, b) => b.ttfsMs - a.ttfsMs).slice(0, n);

const pad = (s, n) => String(s).length >= n ? String(s).slice(0, n) : String(s) + ' '.repeat(n - String(s).length);
const ms = (x) => (typeof x === 'number' ? String(Math.round(x)) : '-');
const mbps = (bps) => (typeof bps === 'number' ? (bps * 8 / 1e6).toFixed(1) : '-');
export function formatRow(r) {
  return [pad(r.name, 26), pad(ms(r.tPlayMs), 6), pad(ms(r.tPlaylistMs), 6), pad(ms(r.tVariantMs), 6), pad(ms(r.tFirstSegMs), 6), pad(ms(r.ttfsMs), 7), pad(mbps(r.bps), 6), pad(r.rendition ?? '-', 18), pad(r.stream ?? '-', 28), r.failure ?? ''].join(' ');
}
export const HEADER = [pad('channel', 26), pad('play', 6), pad('list', 6), pad('rend', 6), pad('seg', 6), pad('TTFS', 7), pad('Mb/s', 6), pad('rendition', 18), pad('stream', 28), 'failure'].join(' ');

/** the readable report: p50/p90 per step, the slowest 30, every failure */
export function formatReport(rows, opts = {}) {
  const s = summarize(rows);
  const f = (x) => (x === null ? '-' : String(Math.round(x)));
  const L = [];
  L.push(`live-bench: ${s.channels} channels, ${s.ok} ok, ${s.failed} failed${opts.windowS ? `  (throughput window ${opts.windowS}s)` : ''}`);
  L.push('');
  L.push(pad('step (ms)', 26) + pad('p50', 8) + pad('p90', 8) + 'max');
  for (const [k, label] of [['tPlayMs', 'POST /api/play'], ['tPlaylistMs', 'master playlist'], ['tFirstSegMs', 'first segment'], ['ttfsMs', 'TTFS (tile->1st segment)']]) L.push(pad(label, 26) + pad(f(s[k].p50), 8) + pad(f(s[k].p90), 8) + f(s[k].max));
  L.push(`throughput first ${opts.windowS ?? 10}s: p50 ${mbps(s.bytesPerSec.p50)} Mb/s, p10 ${mbps(s.bytesPerSec.p10)} Mb/s`);
  L.push('');
  L.push(`slowest ${Math.min(30, s.ok)} by TTFS`);
  L.push(HEADER);
  for (const r of slowest(rows)) L.push(formatRow(r));
  const bad = rows.filter((r) => r.failure);
  L.push('');
  L.push(`failures (${bad.length})`);
  for (const [why, n] of Object.entries(s.reasons).sort((a, b) => b[1] - a[1])) L.push(`  ${pad(n, 5)} ${why}`);
  if (bad.length) { L.push(HEADER); for (const r of bad) L.push(formatRow(r)); }
  return L.join('\n');
}

/** run `worker` over `items` with at most `concurrency` in flight and at least `gapMs` between two starts */
export async function runPool(items, worker, { concurrency = 2, gapMs = 0, sleep = (t) => new Promise((r) => setTimeout(r, t)), now = Date.now, stop = () => false } = {}) {
  let next = 0;
  let lastStart = -Infinity;
  let gate = Promise.resolve();
  const results = new Array(items.length);
  const lane = async () => {
    for (;;) {
      if (stop()) return;
      // starts are serialised through `gate` so two lanes never start inside the same gap
      let mine;
      const prev = gate;
      gate = new Promise((r) => (mine = r));
      await prev;
      const i = next++;
      if (i >= items.length || stop()) { mine(); return; }
      const wait = lastStart + gapMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
      mine();
      results[i] = await worker(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, lane));
  return results.filter((r) => r !== undefined);
}

// ---------- the measurement ----------

async function timed(fn) { const t = performance.now(); const r = await fn(); return [r, performance.now() - t]; }

export async function benchChannel(ch, cfg, http) {
  const row = { id: ch.id, name: ch.name, number: ch.number };
  const fail = (stage, status, message) => { row.failure = classifyFailure(stage, status, message); return row; };
  let play;
  try {
    for (let attempt = 0; ; attempt++) {
      const [res, t] = await timed(() => http.json('POST', `/api/play/${encodeURIComponent(ch.id)}`, {}));
      row.tPlayMs = t;
      if (res.status === 429 && attempt < 2) { await http.sleep(Math.min(60_000, (Number(res.retryAfter) || 5) * 1000)); continue; }
      if (res.status >= 400) return fail('play', res.status, res.body?.error ?? '');
      play = res.body;
      break;
    }
  } catch (e) { return fail('play', 0, String(e?.message ?? e)); }
  const stop = () => http.json('POST', '/api/playback/report', { itemId: play.itemId, mediaSourceId: play.mediaSourceId, playSessionId: play.playSessionId, positionSec: 0, event: 'stop' }).catch(() => undefined);
  try {
    if (!play.url || play.protocol !== 'hls') return fail('play', 0, 'no HLS url in the session');
    row.path = /\/api\/livehls\//.test(play.url) ? 'relay' : 'jellyfin';
    const t0 = performance.now();
    // 1. master (or media) playlist
    const [m, tM] = await timed(() => http.text(play.url));
    row.tPlaylistMs = tM;
    if (m.status !== 200) return fail('playlist', m.status, m.text.slice(0, 120));
    if (!m.text.trimStart().startsWith('#EXTM3U')) return fail('playlist', 0, 'not a playlist');
    let mediaText = m.text;
    let mediaUrl = new URL(play.url, cfg.base).toString();
    const vs = parseMaster(m.text, mediaUrl);
    row.renditions = vs.length;
    const pick = pickRendition(vs, cfg.firstLevel);
    if (pick) {
      row.rendition = `${pick.res || '?'} ${(pick.bw / 1e6).toFixed(1)}M${pick.hevc ? ' hevc' : ''}`;
      const up = upstreamOfRelayUrl(pick.url);
      row.stream = up ? hostOf(up) + new URL(up).pathname.slice(0, 40) : undefined;
      const [v, tV] = await timed(() => http.text(pick.url));
      row.tVariantMs = tV;
      if (v.status !== 200) return fail('rendition playlist', v.status, v.text.slice(0, 120));
      if (!v.text.trimStart().startsWith('#EXTM3U')) return fail('rendition playlist', 0, 'not a playlist');
      mediaText = v.text;
      mediaUrl = new URL(pick.url, cfg.base).toString();
    } else {
      const up = upstreamOfRelayUrl(play.url);
      row.stream = up ? hostOf(up) + new URL(up).pathname.slice(0, 40) : undefined;
      row.rendition = 'media playlist';
    }
    // 2. the segment hls.js starts on, then the ones after it until the window is over
    const { segs, td } = parseMedia(mediaText, mediaUrl);
    if (!segs.length) return fail('rendition playlist', 0, 'no segments');
    let idx = startIndex(segs, td);
    const winMs = cfg.windowS * 1000;
    const capBytes = cfg.maxMb * 1024 * 1024;
    const tSeg0 = performance.now();
    let bytes = 0;
    let first = true;
    let list = segs;
    while (idx >= 0 && idx < list.length && performance.now() - tSeg0 < winMs && bytes < capBytes) {
      const url = list[idx].url;
      const [r, t] = await timed(() => http.bytes(url, Math.max(2000, winMs - (performance.now() - tSeg0) + (first ? 20_000 : 0))));
      if (first) {
        row.tFirstSegMs = t;
        row.ttfbSegMs = r.ttfb;
        if (r.status !== 200) return fail('first segment', r.status, r.error ?? '');
        if (!r.bytes) return fail('first segment', 0, 'empty segment');
        row.ttfsMs = row.tPlayMs + row.tPlaylistMs + (row.tVariantMs ?? 0) + t;
        row.firstSegBytes = r.bytes;
        first = false;
      } else if (r.status !== 200) break;
      bytes += r.bytes;
      idx++;
      if (idx >= list.length) {
        // out of listed segments: ask the playlist again for newer ones (what a live player does), once per round
        const next = pick ? await http.text(pick.url) : await http.text(play.url);
        const pm = parseMedia(next.text, mediaUrl);
        const lastUrl = list[list.length - 1].url;
        const at = pm.segs.findIndex((s) => s.url === lastUrl);
        if (at < 0 || at + 1 >= pm.segs.length) break;
        list = pm.segs;
        idx = at + 1;
      }
    }
    const elapsed = Math.max(0.001, Math.min(winMs, performance.now() - tSeg0) / 1000);
    row.bytesWindow = bytes;
    row.bps = bytes / elapsed;
    row.windowS = Number(elapsed.toFixed(2));
    row.totalMs = performance.now() - t0 + row.tPlayMs;
    return row;
  } catch (e) {
    return fail(row.tPlaylistMs === undefined ? 'playlist' : row.tFirstSegMs === undefined ? 'first segment' : 'segments', 0, String(e?.message ?? e));
  } finally {
    await stop();
  }
}

function makeHttp(cfg) {
  const headers = () => ({ 'x-evsiu-session': cfg.session, accept: '*/*' });
  const sig = (ms) => AbortSignal.timeout(Math.max(1, Math.round(ms ?? cfg.timeoutS * 1000)));
  const abs = (u) => (/^https?:/i.test(u) ? u : cfg.base + u);
  return {
    sleep: (t) => new Promise((r) => setTimeout(r, t)),
    async json(method, path, body) {
      const r = await fetch(abs(path), { method, headers: { ...headers(), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: sig() });
      const text = await r.text();
      let j; try { j = JSON.parse(text); } catch { j = { error: text.slice(0, 200) }; }
      return { status: r.status, body: j, retryAfter: r.headers.get('retry-after') };
    },
    async text(path) {
      const r = await fetch(abs(path), { headers: headers(), signal: sig() });
      return { status: r.status, text: await r.text() };
    },
    async bytes(path, ms) {
      const t = performance.now();
      try {
        const r = await fetch(abs(path), { headers: headers(), signal: sig(ms) });
        const ttfb = performance.now() - t;
        if (!r.ok) { await r.body?.cancel().catch(() => undefined); return { status: r.status, bytes: 0, ttfb }; }
        let n = 0;
        const rd = r.body.getReader();
        for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; }
        return { status: 200, bytes: n, ttfb };
      } catch (e) { return { status: 0, bytes: 0, ttfb: performance.now() - t, error: String(e?.message ?? e) }; }
    },
  };
}

const USAGE = `usage: node scripts/live-bench.mjs (--session <token> | --profile <id> [--pin <pin>]) (--ids a,b | --names "A,B" | --all) [--limit N] [--sample N]
       [--base http://127.0.0.1:8473] [--concurrency 2] [--gap-ms 2300] [--window-s 10] [--max-mb 40] [--timeout-s 30] [--first-level best|lowest] [--out file.json]`;

export async function main(argv) {
  const cfg = parseArgs(argv);
  if (cfg.help) { console.log(USAGE); return 0; }
  if (!cfg.session && process.env.EVSIU_SESSION) cfg.session = process.env.EVSIU_SESSION;
  const http0 = makeHttp(cfg);
  if (!cfg.session && cfg.profile) {
    const r = await fetch(`${cfg.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profileId: cfg.profile, pin: cfg.pin }) });
    if (!r.ok) { console.error(`sign-in failed: HTTP ${r.status}`); return 2; }
    cfg.session = (await r.json()).session;
  }
  if (!cfg.session) { console.error(USAGE); return 2; }
  const g = await http0.json('GET', '/api/live?hours=0');
  if (g.status !== 200 || !Array.isArray(g.body)) { console.error(`could not read the channel list: HTTP ${g.status}`); return 2; }
  const chans = selectChannels(g.body, cfg);
  if (!chans.length) { console.error(`no channels selected (${g.body.length} in the guide). Use --ids, --names or --all.\n${USAGE}`); return 2; }
  console.error(`live-bench: ${chans.length} channels, concurrency ${cfg.concurrency}, one start per ${cfg.gapMs} ms (about ${Math.round((chans.length * cfg.gapMs) / 60000)} min minimum)`);
  let stopped = false;
  process.on('SIGINT', () => { stopped = true; console.error('\nstopping after the running channels...'); });
  const rows = await runPool(chans, async (c, i) => { const r = await benchChannel(c, cfg, http0); console.error(`${pad(i + 1, 5)}${formatRow(r)}`); return r; }, { concurrency: cfg.concurrency, gapMs: cfg.gapMs, stop: () => stopped });
  const out = cfg.out ?? `live-bench-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), base: cfg.base, options: { concurrency: cfg.concurrency, gapMs: cfg.gapMs, windowS: cfg.windowS, firstLevel: cfg.firstLevel }, summary: summarize(rows), rows }, null, 2));
  console.log(formatReport(rows, { windowS: cfg.windowS }));
  console.log(`\nwrote ${out}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
