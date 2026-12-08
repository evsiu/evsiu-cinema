// SIMULATION of live start-up against a local fake HLS origin (tests/helpers/fake-hls-origin.ts). It is NOT a measurement of the real
// service: it replays the relay's start-up sequence (old: staggered playlist race, then the player's variant + segment requests to the
// origin; new: server-side one-pass resolve with fail-fast race, remembered winner, prewarm) with the same modules the BFF uses
// (server/src/live/livestart.ts), for a few origin behaviours, and prints time to first segment as the player would see it.
//   npx tsx scripts/live-sim.ts [--hop 25] [--runs 3]
// hop = browser <-> BFF round trip per request (3 requests are always needed: master, rendition playlist, first segment).
import { planRace, raceCandidates, resolveCandidate, type ResolveDeps, type Resolved } from '../server/src/live/livestart';
import { startFakeHlsOrigin, type FakeChannel } from '../tests/helpers/fake-hls-origin';

const arg = (n: string, d: number) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const HOP = arg('hop', 25);
const RUNS = arg('runs', 3);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const deps: ResolveDeps = {
  fetchText: async (u, ms, signal) => { try { const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) }); return r.ok ? { text: await r.text(), url: r.url } : null; } catch { return null; } },
  fetchSegment: async (u, ms, signal) => { try { const r = await fetch(u, { signal: AbortSignal.any([signal, AbortSignal.timeout(ms)]) }); return r.ok && (await r.arrayBuffer()).byteLength > 0; } catch { return false; } },
  now: () => Date.now(),
};

/** the relay as it was: staggered race on the playlist's HEADERS (2.5 s apart; 6 s, 10 s for the last, 15 s alone), then the player's chain to the origin */
async function oldStart(order: string[]): Promise<number | 'stuck'> {
  const t0 = Date.now();
  const win = await new Promise<string | undefined>((resolve) => {
    let pending = order.length; let won = false; const timers: ReturnType<typeof setTimeout>[] = [];
    const settle = (u?: string) => { if (won) return; if (u) { won = true; timers.forEach(clearTimeout); resolve(u); return; } if (--pending === 0) resolve(undefined); };
    order.forEach((u, k) => timers.push(setTimeout(() => {
      const ms = order.length > 1 ? (k === order.length - 1 ? 10_000 : 6_000) : 15_000;
      fetch(u, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? settle(u) : settle())).catch(() => settle());
    }, k * 2_500)));
  });
  if (!win) return Infinity;
  const m = await deps.fetchText(win, 15_000, new AbortController().signal);
  if (!m) return Infinity;
  await sleep(HOP);
  let media = m;
  if (m.text.includes('#EXT-X-STREAM-INF')) {
    const v = /STREAM-INF:BANDWIDTH=(\d+)[^\n]*\n(\S+)/g; let best = { bw: 0, u: '' }; for (let x; (x = v.exec(m.text));) if (Number(x[1]) > best.bw) best = { bw: Number(x[1]), u: new URL(x[2]!, m.url).toString() };
    const vr = await deps.fetchText(best.u, 15_000, new AbortController().signal);
    if (!vr) return Infinity;
    media = vr;
    await sleep(HOP);
  }
  // hls.js's first segment is 5 behind the edge: not in the relay's "newest three" read-ahead, so it goes to the origin
  const segs = [...media.text.matchAll(/^(seg\d+\.ts)$/gm)].map((x) => new URL(x[1]!, media.url).toString());
  const first = segs[Math.max(0, segs.length - 5)]!;
  const ok = await deps.fetchSegment(first, 25_000, new AbortController().signal);
  if (!ok) return 'stuck';
  await sleep(HOP);
  return Date.now() - t0;
}

const hist = new Map<string, { url: string; ms: number }>();
const failed = new Set<string>();
async function newStart(name: string, order: string[], primed?: Resolved): Promise<{ ms: number | 'stuck'; res?: Resolved; url?: string }> {
  const t0 = Date.now();
  let win: { url: string; value: Resolved; full: boolean; ms: number } | undefined;
  if (primed) win = { url: primed.candidate, value: primed, full: true, ms: 0 };
  else {
    const w = hist.get(name);
    const plan = planRace(order, { winner: w?.url, winnerMs: w?.ms, failedRecently: (u) => failed.has(u), timeouts: [8000, 10_000, 12_000] });
    win = await raceCandidates<Resolved>(plan, async (p, signal, partial) => {
      const s = Date.now();
      const r = await resolveCandidate(p.url, deps, { deep: true, playlistMs: p.timeoutMs, signal, onPlaylist: partial });
      return r ? { value: r, full: r.full, ms: Date.now() - s } : null;
    }, { deadlineMs: 12_000, onFail: (u) => failed.add(u), onAbandon: (u, ms) => { if (ms >= 2000) failed.add(u); } });
    if (win?.full) { hist.set(name, { url: win.url, ms: win.ms }); failed.delete(win.url); }
  }
  if (!win) return { ms: Infinity };
  await sleep(HOP * 3); // master, rendition playlist, first segment: all answered from RAM
  return { ms: win.full ? Date.now() - t0 : 'stuck', res: win.value, url: win.url };
}

interface Scenario { name: string; chans: FakeChannel[]; note: string }
const L = { ladder: [800_000, 2_500_000, 4_500_000], segDur: 4, windowSegs: 6, segBytes: 600_000 };
const scenarios: Scenario[] = [
  { name: 'healthy origin', chans: [{ ...L, latencyMs: 40 }, { ...L, latencyMs: 40 }], note: '40 ms per request' },
  { name: 'slow-but-alive best', chans: [{ ...L, latencyMs: 600, bandwidthBps: 1_500_000 }, { ...L, latencyMs: 40 }], note: '600 ms/request + 1.5 MB/s: best takes ~2.6 s' },
  { name: 'best hangs (blackhole)', chans: [{ ...L, mode: 'hang' }, { ...L, latencyMs: 40 }], note: 'best never answers' },
  { name: 'best 404 (gone)', chans: [{ ...L, mode: 'dead404' }, { ...L, latencyMs: 40 }], note: 'best answers 404 at once' },
  { name: 'best: playlists ok, segments hang', chans: [{ ...L, mode: 'segHang', latencyMs: 40 }, { ...L, latencyMs: 40 }], note: 'old relay hands this to the player' },
];

(async () => {
  const origin = await startFakeHlsOrigin({});
  const rows: string[][] = [];
  for (const [si, sc] of tabs(scenarios)) {
    const names = sc.chans.map((c, k) => { const n = `s${si}c${k}`; origin.set(n, c); return n; });
    const order = names.map((n) => `${origin.url}/${n}/master.m3u8`);
    const olds: (number | 'stuck')[] = []; const firsts: number[] = []; const seconds: number[] = []; const warmed: number[] = [];
    for (let r = 0; r < RUNS; r++) {
      hist.clear(); failed.clear();
      const o = await oldStart(order); olds.push(o);
      const a = await newStart(`ch${si}${r}`, order); firsts.push(a.ms === 'stuck' ? Infinity : a.ms);
      const b = await newStart(`ch${si}${r}`, order); seconds.push(b.ms === 'stuck' ? Infinity : b.ms);
      // prewarm: resolve ahead of the press (the press then costs only the 3 hops)
      const w = await newStart(`pw${si}${r}`, order); const c = await newStart(`pw${si}${r}`, order, w.res); warmed.push(c.ms === 'stuck' ? Infinity : c.ms);
    }
    const med = (xs: (number | 'stuck')[]) => { const v = xs.map((x) => (x === 'stuck' ? Infinity : x)).sort((p, q) => p - q); const m = v[Math.floor(v.length / 2)]!; return m === Infinity ? '>25000 (stuck: player waits fragLoadingTimeOut)' : String(Math.round(m)); };
    rows.push([sc.name, med(olds), med(firsts), med(seconds), med(warmed), sc.note]);
  }
  console.log(`SIMULATION (fake origin, hop=${HOP} ms, runs=${RUNS}); median ms from "tile pressed" to first segment in hand\n`);
  console.log(['scenario', 'old', 'new 1st tune-in', 'new 2nd tune-in (winner remembered)', 'new prewarmed', 'note'].join(' | '));
  for (const r of rows) console.log(r.join(' | '));
  await origin.close();
  process.exit(0);
})();

function tabs<T>(xs: T[]): [number, T][] { return xs.map((x, i) => [i, x]); }
