// `npm run sim` — the start-path simulation (shared/sim/startpath.ts) over every content class × cache state × line,
// calibrated with the local page-cache / tmpfs / disk microbenchmark (scripts/headbench.ts → bench-results/headbench.json),
// plus (round 8) the cold-start Cues read before/after, the head store's fill order, the pressure simulation of the
// 96 GB host (shared/sim/memory.ts) and — when run as root with a writable memory cgroup — the real cgroup experiment
// (scripts/sim-memexp.ts). Writes sim-results/latest.json, SIMULATION.md and ESTIMATES.md.
//   npx tsx scripts/sim.ts [--runs 200] [--lead-runs 40] [--bench] [--quick] [--no-memexp]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { fuse, type Candidate, type SourceList } from '../shared/catalog/merge';
import { ASSUMPTIONS, avgHeadBytes, capacity, libraryScale, requestToPlayable } from '../shared/sim/estimates';
import { DEFAULT_HOST, SCENARIOS, simulateMemory, type MemRunResult, type Policy } from '../shared/sim/memory';
import { DEFAULT_MEM_PARAMS } from '../shared/sim/memctl';
import {
  CACHE_STATES,
  CLASSES,
  CLASSES_8K,
  CLIENT_LINKS,
  DEFAULT_CALIBRATION,
  DEFAULT_CONTROL,
  DEFAULT_PLAYER,
  DEFAULT_USENET,
  HEAD_SEC,
  LINES,
  TAIL_BYTES,
  fillTime,
  headBytesFor,
  leadForNoStalls,
  quantile,
  runCell,
  startConns,
  usenetIngestMbps,
  type Calibration,
  type CellStats,
} from '../shared/sim/startpath';

const has = (k: string) => process.argv.includes(k);
const arg = (k: string, d: number) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? Number(process.argv[i + 1]) : d;
};
const QUICK = has('--quick');
const RUNS = arg('--runs', QUICK ? 12 : 200);
const LEAD_RUNS = arg('--lead-runs', QUICK ? 6 : 40);
const t0 = Date.now();

// ---------- calibration ----------
const benchFile = 'bench-results/headbench.json';
if (has('--bench') || !existsSync(benchFile)) {
  console.log('running the tmpfs vs disk microbenchmark …');
  execFileSync('npx', ['tsx', 'scripts/headbench.ts', '--out', benchFile], { stdio: 'inherit' });
}
interface HeadBench {
  at: string;
  host: { cpus: number; cpu: string; memGB: number; node: string };
  headMB: number;
  ram?: { firstByteMs: number; gbps: number; where: string };
  diskCold?: { firstByteMs: number; gbps: number; note?: string };
  diskDirect?: { firstByteMs: number; gbps: number };
  diskWarmPageCache?: { firstByteMs: number; gbps: number };
}
const MEMEXP = !has('--no-memexp');
const hb = JSON.parse(readFileSync(benchFile, 'utf8')) as HeadBench;
// RAM tier (round 8) = the measured warm page-cache read of a file on disk (the head store's files), the slower of it
// and tmpfs (the pinned tier) so neither tier is flattered. NVMe tier: the measured O_DIRECT first-byte latency, but the
// throughput stays at the conservative default (1.6 GB/s through rclone's FUSE layer) because this container's virtio
// disk is backed by the host's cache and reads faster than a real Gen3 NVMe behind FUSE would.
const ramTier = [hb.diskWarmPageCache, hb.ram].filter((x): x is { firstByteMs: number; gbps: number } => !!x);
const cal: Calibration = {
  ramGBps: ramTier.length ? Math.min(...ramTier.map((x) => x.gbps)) : DEFAULT_CALIBRATION.ramGBps,
  ramFirstByteMs: ramTier.length ? Math.max(...ramTier.map((x) => x.firstByteMs)) : DEFAULT_CALIBRATION.ramFirstByteMs,
  nvmeGBps: Math.min(DEFAULT_CALIBRATION.nvmeGBps, hb.diskDirect?.gbps ?? Infinity),
  nvmeFirstByteMs: Math.max(DEFAULT_CALIBRATION.nvmeFirstByteMs, hb.diskDirect?.firstByteMs ?? 0),
  fuseMs: DEFAULT_CALIBRATION.fuseMs,
  source: `${benchFile} (${hb.at}, ${hb.host.cpu})`,
};

// ---------- grids ----------
const cells: CellStats[] = [];
const fmtS = (ms: number) => (ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
const pct = (x: number) => `${x.toFixed(0)} %`;
const label = (id: string) => CLASSES.find((c) => c.id === id)!.label;

console.log(`headline grid: ${CLASSES.length} classes × ${CACHE_STATES.length} states × ${LINES.length} lines, ${RUNS} runs each (whole film)`);
for (const line of LINES)
  for (const cls of CLASSES)
    for (const st of CACHE_STATES) {
      const c = runCell({ cls, state: st.id, line, conns: DEFAULT_USENET.conns, runs: RUNS, full: true, cal });
      cells.push(c);
      process.stdout.write('.');
    }
console.log();

console.log('connection sensitivity (cold) …');
const connCells: CellStats[] = [];
const fixedCells: CellStats[] = [];
for (const line of LINES)
  for (const cls of CLASSES)
    for (const conns of [10, 20, 50]) {
      connCells.push(runCell({ cls, state: 'cold', line, conns, runs: RUNS, full: true, cal, seed0: 9000 }));
      fixedCells.push(runCell({ cls, state: 'cold', line, conns, runs: RUNS, full: false, cal, seed0: 9000, usenet: { adaptiveStart: false } }));
      process.stdout.write('.');
    }
console.log();

console.log('pre-warm lead for ≤ 1 % stalled plays …');
const leads: { cls: string; state: string; line: string; leadSec: number }[] = [];
for (const line of LINES)
  for (const cls of CLASSES)
    for (const st of CACHE_STATES) {
      leads.push({ cls: cls.id, state: st.id, line: line.id, leadSec: leadForNoStalls({ cls, state: st.id, line, conns: DEFAULT_USENET.conns, runs: LEAD_RUNS, cal, targetPct: 1 }) });
      process.stdout.write('.');
    }
console.log();

console.log('client link sensitivity (RAM-warm, 94 Mbps TV Ethernet) …');
const tvCells = CLASSES.map((cls) => runCell({ cls, state: 'ram', line: LINES[0], conns: DEFAULT_USENET.conns, runs: RUNS, full: false, cal, player: { clientMbps: 94 } }));

console.log('8K classes × lines × client links …');
const k8: (CellStats & { link: string; leadSec?: number })[] = [];
for (const cls of CLASSES_8K)
  for (const line of LINES)
    for (const link of CLIENT_LINKS)
      for (const st of ['cold', 'ram'] as const) {
        const c = runCell({ cls, state: st, line, conns: DEFAULT_USENET.conns, runs: Math.max(20, Math.round(RUNS / 4)), full: true, cal, player: { clientMbps: link.mbps } });
        const leadSec = st === 'ram' ? leadForNoStalls({ cls, state: st, line, conns: DEFAULT_USENET.conns, runs: Math.max(6, Math.round(LEAD_RUNS / 4)), cal, targetPct: 1, player: { clientMbps: link.mbps } }) : undefined;
        k8.push({ ...c, link: link.id, leadSec });
        process.stdout.write('.');
      }
console.log();

console.log('round 8: cold-start Cues read, before / after …');
const tailCells: { cls: string; line: string; before: CellStats; after: CellStats }[] = [];
for (const line of LINES)
  for (const cls of CLASSES)
    tailCells.push({
      cls: cls.id,
      line: line.id,
      before: runCell({ cls, state: 'cold', line, conns: DEFAULT_USENET.conns, runs: RUNS, full: false, cal, seed0: 7000, tailWarm: false }),
      after: runCell({ cls, state: 'cold', line, conns: DEFAULT_USENET.conns, runs: RUNS, full: false, cal, seed0: 7000, tailWarm: true }),
    });

console.log('round 8: head store fill order …');
const fillRuns = QUICK ? 5 : 30;
const fills = LINES.flatMap((line) =>
  CLASSES.map((cls) => {
    const med = (parallel: boolean, perStream?: number) => {
      const xs = Array.from({ length: fillRuns }, (_, k) => fillTime({ cls, line, parallel, seed: 100 + k, usenet: perStream ? { perStream } : {} }));
      return { ready: quantile(xs.map((x) => x.readySec), 0.5), tail: quantile(xs.map((x) => x.tailSec), 0.5) };
    };
    return { cls: cls.id, line: line.id, serial: med(false), parallel: med(true), serialCap: med(false, 4), parallelCap: med(true, 4) };
  }),
);

console.log('round 8: memory pressure simulation …');
const POLICIES: Policy[] = ['tmpfs', 'pagecache', 'controlled'];
const memRuns: MemRunResult[] = SCENARIOS.flatMap((sc) => POLICIES.map((p) => simulateMemory(sc, p)));
const memGet = (sc: string, p: Policy) => memRuns.find((r) => r.scenario === sc && r.policy === p)!;

let memexp: Record<string, any> | null = null;
if (MEMEXP && process.getuid?.() === 0 && existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
  console.log('round 8: real cgroup experiment (≈ 60 s) …');
  try {
    execFileSync('npx', ['tsx', 'scripts/sim-memexp.ts', '--out', 'sim-results/memexp.json'], { stdio: 'inherit', timeout: 240_000 });
  } catch (e) {
    console.log(`memexp failed: ${(e as Error).message}`);
  }
}
if (existsSync('sim-results/memexp.json')) memexp = JSON.parse(readFileSync('sim-results/memexp.json', 'utf8'));

console.log('round 8: estimates …');
// the merge engine's cost at each library size (12 ranked lists of ≤ min(titles, 400) candidates, as the home page fuses)
const mergeMs: Record<number, number> = {};
for (const titles of [50, 500, 5000]) {
  const n = Math.min(titles, 400);
  const lists: SourceList[] = Array.from({ length: 12 }, (_, l) => ({
    source: `s${l}`, weight: 1, items: Array.from({ length: n }, (_, i): Candidate => ({ key: `movie:${(i * 7 + l * 13) % titles}`, kind: 'movie', tmdbId: (i * 7 + l * 13) % titles, title: `T${i}`, date: '2025-01-01', popularity: 100 - i, voteCount: 500, voteAverage: 7, language: 'en', hasPoster: true })),
  }));
  const reps = 30;
  for (let r = 0; r < 10; r++) fuse(lists, { now: new Date('2026-10-17'), limit: 40 }); // JIT warm-up
  const t1 = performance.now();
  for (let r = 0; r < reps; r++) fuse(lists, { now: new Date('2026-10-17'), limit: 40 });
  mergeMs[titles] = (performance.now() - t1) / reps;
}
const req = requestToPlayable();
const cap = capacity();
const scale = libraryScale({ mergeMs });

const ingest = LINES.map((l) => ({ line: l.id, mbps: l.mbps, byConns: Object.fromEntries([10, 20, 50].map((n) => [n, usenetIngestMbps(l.mbps, { conns: n })])) }));
const get = (cls: string, state: string, line: string) => cells.find((c) => c.cls === cls && c.state === state && c.line === line)!;

// ---------- targets ----------
const targets = [
  ...CLASSES.map((c) => {
    const x = get(c.id, 'ram', 'median');
    return { what: `RAM-warm ${c.label} TTFF p95 ≤ 1 s (LAN)`, value: x.ttffP95, pass: x.ttffP95 <= 1000 };
  }),
  ...['webdl1080', 'webdl4k'].map((id) => {
    const x = get(id, 'cold', 'median');
    return { what: `Cold ${label(id)} TTFF p95 ≤ 3 s (median line)`, value: x.ttffP95, pass: x.ttffP95 <= 3000 };
  }),
  ...['webdl1080', 'webdl4k'].map((id) => {
    const x = get(id, 'cold', 'evening');
    return { what: `Cold ${label(id)} TTFF p95 ≤ 3 s (evening p10 line)`, value: x.ttffP95, pass: x.ttffP95 <= 3000 };
  }),
];

// ---------- outputs ----------
mkdirSync('sim-results', { recursive: true });
const result = {
  at: new Date().toISOString(),
  runs: RUNS,
  leadRuns: LEAD_RUNS,
  host: { cpus: cpus().length, cpu: cpus()[0]?.model },
  calibration: cal,
  headbench: hb,
  params: { usenet: DEFAULT_USENET, player: DEFAULT_PLAYER, control: DEFAULT_CONTROL, headSec: HEAD_SEC, tailBytes: TAIL_BYTES, classes: CLASSES, lines: LINES },
  ingest,
  cells,
  connCells,
  fixedCells,
  leads,
  tvCells,
  k8,
  tailCells,
  fills,
  memory: { host: DEFAULT_HOST, params: DEFAULT_MEM_PARAMS, runs: memRuns.map(({ trace, ...r }) => ({ ...r, trace: trace.filter((_, k) => k % 5 === 0) })) },
  memexp: memexp ? { ...memexp, pagecache: memexp.pagecache ? { ...memexp.pagecache, samples: undefined } : undefined } : null,
  estimates: { requestToPlayable: req, capacity: cap, scale, mergeMs },
  targets,
  seconds: (Date.now() - t0) / 1000,
};
writeFileSync('sim-results/latest.json', JSON.stringify(result, null, 2));

const md: string[] = [];
const P = (s = '') => md.push(s);
P('# Start-path simulation');
P();
P(`Generated by \`npm run sim\` (scripts/sim.ts) on ${result.at.slice(0, 10)} — ${RUNS} simulated plays per cell (whole film, for stalls), ${LEAD_RUNS} per step of the lead-time search. Raw numbers: \`sim-results/latest.json\`. Model: \`shared/sim/startpath.ts\` (unit-tested in \`tests/unit/round5.test.ts\` and \`tests/unit/mem-sim.test.ts\`). Round 8 adds the page-cache head store, the cold-start Cues read, the head store's fill order, the 96 GB host's [memory-pressure simulation](#memory-pressure-the-96-gb-host-round-8) and a [real cgroup experiment](#real-cgroup-experiment-round-8). Time and scale estimates built on these numbers: [ESTIMATES.md](ESTIMATES.md).`);
P();
P('## What is simulated');
P();
P('A discrete-event model of one play, from pressing Play to the first frame and then through the whole film:');
P();
P('1. **Control path** — UI → BFF `/api/play` → Jellyfin `PlaybackInfo` (log-normal, median 160 ms; 1.5 ms when the BFF has it cached, which it does for RAM-warm titles) → session back to the client.');
P('2. **Player reads** — the MKV header (1 MiB), the Cues at the end of the file (2 MiB; remuxes and most WEB-DLs keep them at the end), then the start buffer (2.5 s of content at the scene\'s bitrate), then decoder + audio init (TrueHD passthrough is slower than E-AC-3).');
P('3. **Where each byte comes from** — the head store (files on the NVMe cache volume holding the first ≈45 s at the class\'s peak bitrate + the last 32 MB, kept warm in the page cache — or, after the kernel reclaimed them, read from NVMe), the rclone NVMe VFS cache, or Usenet through NzbDav: ~700 KB articles over N connections, each costing RTT (46 ms) + server time (log-normal, 1 % slow tail of 600 ms) + transfer, with the line\'s capacity shared between the transfers in flight (processor sharing, ≤ 60 Mbps per connection).');
P('4. **Playback** — a film-like VBR trace (scenes of 4–60 s, clipped at the class peak, exact average) is consumed second by second while the BFF\'s warmer reads ahead at the Usenet rate the line gives that second (AR(1) log-normal line). A **stall** is the play position catching up with what has been fetched; playback resumes after 2 s of content is buffered.');
P();
P('Lines: **median 223 Mbps** (σ 0.15) and the **evening p10 of 22 Mbps** (σ 0.30). Cache states: **cold** (nothing local — the play triggers the first Usenet reads; since round 8 the BFF reads the Cues at the end of the file in parallel with the header), **NVMe-warm (rclone)** (the head and tail were read before and sit in rclone\'s VFS cache, read through FUSE), **head store, evicted** (the BFF\'s head/tail files exist on the NVMe cache volume but memory pressure made the kernel drop their pages: a plain NVMe read, no FUSE, PlaybackInfo cached), **RAM-warm (page cache)** (the head store\'s files are in the page cache — or in the 2 GB pinned tmpfs tier for now-playing + next — and the PlaybackInfo is cached). In every warm state the rest of the film is still on Usenet.');
P();
P('Classes:');
P();
P('| Class | Average | Peak | Length | Audio | Head store entry (45 s × peak + tail) |');
P('|---|---:|---:|---:|---|---:|');
for (const c of CLASSES) P(`| ${c.label} | ${c.avgMbps.toFixed(1)} Mbps | ${c.peakMbps} Mbps | ${Math.round(c.durationSec / 60)} min | ${c.audio} | ${(headBytesFor(c.peakMbps) / 1e6).toFixed(0)} MB + 32 MB tail |`);
P();
P('## Calibration (local microbenchmark)');
P();
P(`\`scripts/headbench.ts\` reads a ${hb.headMB} MB "head" from tmpfs, from a disk file whose pages are in the page cache, and from disk with the cache bypassed, on this machine (${hb.host.cpu}, ${hb.host.cpus} vCPU):`);
P();
P('| Tier | First 64 KiB | Throughput | Used in the model |');
P('|---|---:|---:|---|');
if (hb.diskWarmPageCache) P(`| disk file, warm page cache (the head store) | ${hb.diskWarmPageCache.firstByteMs.toFixed(3)} ms | ${hb.diskWarmPageCache.gbps.toFixed(2)} GB/s | RAM tier (the slower of this and tmpfs): ${cal.ramFirstByteMs.toFixed(3)} ms, ${cal.ramGBps.toFixed(2)} GB/s |`);
if (hb.ram) P(`| tmpfs (${hb.ram.where}) — the pinned tier | ${hb.ram.firstByteMs.toFixed(3)} ms | ${hb.ram.gbps.toFixed(2)} GB/s | ↑ |`);
if (hb.diskDirect) P(`| disk, O_DIRECT (no page cache) | ${hb.diskDirect.firstByteMs.toFixed(3)} ms | ${hb.diskDirect.gbps.toFixed(2)} GB/s | NVMe tier: ${cal.nvmeFirstByteMs.toFixed(3)} ms (+ ${cal.fuseMs} ms FUSE for rclone), ${cal.nvmeGBps.toFixed(2)} GB/s (capped — see below); also the evicted head store |`);
if (hb.diskCold) P(`| disk, fadvise(DONTNEED) | ${hb.diskCold.firstByteMs.toFixed(3)} ms | ${hb.diskCold.gbps.toFixed(2)} GB/s | — |`);

P();
P('A warm page-cache read of a file is as fast as tmpfs (both are the same kernel pages; the difference is only that the kernel may reclaim the former). The container\'s virtio disk is backed by the host\'s cache, so its "cold" throughput is optimistic; the NVMe tier keeps 1.6 GB/s (a Gen3 drive behind rclone\'s FUSE layer) and only takes the measured first-byte latency. Either way storage is **not** what decides the start time: even 100 MB at 1.6 GB/s is 60 ms. What matters is whether a byte has to come from Usenet.');
P();
P('## Headline: TTFF and stalls (20 Usenet connections)');
P();
for (const line of LINES) {
  P(`### ${line.label}`);
  P();
  P('| Class | Cold p50 / p95 · stalls | NVMe-warm (rclone) | Head store, evicted | RAM-warm (page cache) |');
  P('|---|---:|---:|---:|---:|');
  for (const c of CLASSES) {
    const xs = (['cold', 'nvme', 'evicted', 'ram'] as const).map((s) => get(c.id, s, line.id)).map((x) => `${fmtS(x.ttffP50)} / ${fmtS(x.ttffP95)} · ${pct(x.stallPct)}`);
    P(`| ${c.label} | ${xs.join(' | ')} |`);
  }
  P();
}
P('"Stalls" = share of plays that stall at least once during the film, with no pre-warm before Play.');
P();
P('### Where the time goes (mean, ms, median line)');
P();
P('| Class | State | Control | Header | Cues (tail) | Start buffer | Decode + audio |');
P('|---|---|---:|---:|---:|---:|---:|');
for (const c of CLASSES)
  for (const s of ['cold', 'ram'] as const) {
    const x = get(c.id, s, 'median').parts;
    P(`| ${c.label} | ${s} | ${x.control.toFixed(0)} | ${x.header.toFixed(0)} | ${x.tail.toFixed(0)} | ${x.startBuffer.toFixed(0)} | ${x.decode.toFixed(0)} |`);
  }
P();
P('## Targets');
P();
P('| Target | Simulated | |');
P('|---|---:|---|');
for (const t of targets) P(`| ${t.what} | ${fmtS(t.value)} | ${t.pass ? 'met' : '**not met**'} |`);
P();
P('## Usenet connections (cold starts)');
P();
P('Steady-state ingest the warmer can sustain (Mbps):');
P();
P('| Line | 10 conns | 20 conns | 50 conns |');
P('|---|---:|---:|---:|');
for (const i of ingest) P(`| ${i.mbps} Mbps | ${i.byConns[10].toFixed(0)} | ${i.byConns[20].toFixed(0)} | ${i.byConns[50].toFixed(0)} |`);
P();
P('| Line | Class | 10 conns p50 / p95 · stalls | 20 conns | 50 conns |');
P('|---|---|---|---|---|');
for (const line of LINES)
  for (const c of CLASSES) {
    const row = [10, 20, 50].map((n) => connCells.find((x) => x.cls === c.id && x.line === line.id && x.conns === n)!).map((x) => `${fmtS(x.ttffP50)} / ${fmtS(x.ttffP95)} · ${pct(x.stallPct)}`);
    P(`| ${line.mbps} Mbps | ${c.label} | ${row.join(' | ')} |`);
  }
P();
P('Cold TTFF p50 / p95 **without** the adaptive start (every connection reading ahead from the first request):');
P();
P('| Line | Class | 10 conns | 20 conns | 50 conns |');
P('|---|---|---:|---:|---:|');
for (const line of LINES)
  for (const c of CLASSES) {
    const row = [10, 20, 50].map((n) => fixedCells.find((x) => x.cls === c.id && x.line === line.id && x.conns === n)!).map((x) => `${fmtS(x.ttffP50)} / ${fmtS(x.ttffP95)}`);
    P(`| ${line.mbps} Mbps | ${c.label} | ${row.join(' | ')} |`);
  }
P();
P(`**Adaptive start** (the default in the model and the recommendation for NzbDav / the warmer): until the first frame keep only as many articles in flight as the line can carry — ${LINES.map((l) => `${startConns(l.mbps)} on ${l.mbps} Mbps`).join(', ')} — so the 1–3 articles the player is blocked on get the whole line, then open the full pool for read-ahead.`);
P();
P('With the adaptive start the pool size no longer changes the start time (the pool only opens after the first frame); it decides how fast the read-ahead runs, i.e. the stalls. Without it, more connections make cold starts slower on both lines: 50 connections split the line fifty ways, so the first articles — the ones the player is blocked on — arrive last. 20 connections saturate the median line (each provider connection tops out around 35 Mbps once latency is counted); on the evening line anything above ~3 only adds overhead.');
P();
P('## Pre-warm lead time that removes stalls');
P();
P('The smallest head start (warmer reading before Play — title page opened, Up Next focused, the nightly pre-warm) for which ≤ 1 % of plays stall, 20 connections:');
P();
const fmtLead = (s: number) => (!Number.isFinite(s) ? '> 12 h' : s === 0 ? 'none needed' : s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`);
P('| Line | Class | Cold | NVMe-warm | Head store, evicted | RAM-warm |');
P('|---|---|---:|---:|---:|---:|');
for (const line of LINES)
  for (const c of CLASSES) {
    const v = (['cold', 'nvme', 'evicted', 'ram'] as const).map((s) => fmtLead(leads.find((x) => x.cls === c.id && x.state === s && x.line === line.id)!.leadSec));
    P(`| ${line.mbps} Mbps | ${c.label} | ${v.join(' | ')} |`);
  }
P();
const imaxLead = leads.find((x) => x.cls === 'imax4k' && x.state === 'ram' && x.line === 'evening')!.leadSec;
const evIngest = ingest.find((i) => i.line === 'evening')!.byConns[20];
const imax = CLASSES.find((c) => c.id === 'imax4k')!;
P(`On the evening line the warmer sustains ≈ ${evIngest.toFixed(0)} Mbps, below the average bitrate of a remux (${CLASSES[2].avgMbps} Mbps) or the IMAX remux (${imax.avgMbps.toFixed(1)} Mbps): no start-time trick avoids stalls there — the film has to be mostly on the NVMe cache before Play (${fmtLead(imaxLead)} of lead for the IMAX remux ≈ the deficit (${imax.avgMbps.toFixed(1)} − ${evIngest.toFixed(0)}) Mbps × ${Math.round(imax.durationSec / 60)} min ÷ ${evIngest.toFixed(0)} Mbps). That is what the "Best quality" lane's byte-counted head start and the nightly pre-warm of Up Next are for.`);
P();
P('## 4K IMAX remux from cold — what is achievable');
P();
P('| Line | TTFF p50 / p95 | Plays that stall | Mean stall time per play | Lead to remove stalls |');
P('|---|---:|---:|---:|---:|');
for (const line of LINES) {
  const x = get('imax4k', 'cold', line.id);
  P(`| ${line.label} | ${fmtS(x.ttffP50)} / ${fmtS(x.ttffP95)} | ${pct(x.stallPct)} | ${x.meanStallSec >= 60 ? `${(x.meanStallSec / 60).toFixed(0)} min` : `${x.meanStallSec.toFixed(0)} s`} | ${fmtLead(leads.find((l) => l.cls === 'imax4k' && l.state === 'cold' && l.line === line.id)!.leadSec)} |`);
}
P();
P('## Client link');
P();
P('Samsung TVs\' Ethernet is 100 Mbit (≈ 94 Mbps usable). RAM-warm TTFF on the median line with a 94 Mbps client:');
P();
P('| Class | p50 / p95 (940 Mbps LAN) | p50 / p95 (94 Mbps TV) |');
P('|---|---:|---:|');
for (const [i, c] of CLASSES.entries()) {
  const lan = get(c.id, 'ram', 'median');
  P(`| ${c.label} | ${fmtS(lan.ttffP50)} / ${fmtS(lan.ttffP95)} | ${fmtS(tvCells[i].ttffP50)} / ${fmtS(tvCells[i].ttffP95)} |`);
}
P();
P('Remuxes peak at 85–100 Mbps, so on a 100 Mbit TV port they are at the edge regardless of caching (the start buffer alone takes ~1.5–2 s to cross the link) — on such TVs remuxes belong on the Shield (gigabit), or on the TV\'s Wi-Fi 5 where it measures faster than the port.');
P();
P('## 8K (round 6)');
P();
P('Radarr and Sonarr have no 8K quality tier (their top is 2160p), so 8K releases are custom-format targets (see `config/recyclarr.yml`). Classes: **8K HEVC WEB** ≈ 62 Mbps average / 80 Mbps peaks, **8K remux** ≈ 128 / 150 Mbps. Client links: gigabit LAN (Shield / PC, 940 Mbps), the TV\'s Wi-Fi 6 (assumed 350 Mbps goodput) and its 100 Mb Ethernet (94 Mbps). Plays with a link slower than the film stall even with the file entirely on the NAS.');
P();
P('| Class | Line | Client link | Cold p50 / p95 · stalls | RAM-warm p50 / p95 · stalls | Lead for no stalls (RAM-warm) |');
P('|---|---|---|---|---|---:|');
for (const cls of CLASSES_8K)
  for (const line of LINES)
    for (const link of CLIENT_LINKS) {
      const c = k8.find((x) => x.cls === cls.id && x.line === line.id && x.link === link.id && x.state === 'cold')!;
      const r = k8.find((x) => x.cls === cls.id && x.line === line.id && x.link === link.id && x.state === 'ram')!;
      P(`| ${cls.label} | ${line.mbps} Mbps | ${link.label} | ${fmtS(c.ttffP50)} / ${fmtS(c.ttffP95)} · ${pct(c.stallPct)} | ${fmtS(r.ttffP50)} / ${fmtS(r.ttffP95)} · ${pct(r.stallPct)} | ${link.mbps < cls.peakMbps * 1.05 && r.stallPct > 1 ? 'never — the link is slower than the film' : fmtLead(r.leadSec ?? NaN)} |`);
    }
P();
const k8lan = (id: string, line: string, st: string) => k8.find((x) => x.cls === id && x.line === line && x.link === 'lan' && x.state === st)!;
P('What is feasible, plainly:');
P();
P(`- **8K needs an 8K display.** The S95 is a 4K panel: Samsung UHD models decode up to 4096×2160 and cannot decode 7680×4320 at all, so an 8K file there means the NAS scales 8K → 4K in real time (with HDR tone mapping on the i5-1235U's iGPU — unverified to keep up) for no visible gain. The app never does that silently: it picks a 4K version when one exists, and otherwise says so and offers the 4K version.`);
P(`- **On the 223 Mbps median line, 8K WEB plays from cold** (p95 ${fmtS(k8lan('webdl8k', 'median', 'cold').ttffP95)}, ${pct(k8lan('webdl8k', 'median', 'cold').stallPct)} stalled on the LAN) and the **8K remux** too (p95 ${fmtS(k8lan('remux8k', 'median', 'cold').ttffP95)}, ${pct(k8lan('remux8k', 'median', 'cold').stallPct)} stalled) — the warmer sustains ≈ ${ingest[0].byConns[20].toFixed(0)} Mbps, above 150 Mbps peaks.`);
P(`- **On the 22 Mbps evening line, neither 8K class can stream**: it takes hours of pre-warm (the table's last column), i.e. download first, watch later.`);
P(`- **A TV's 100 Mb Ethernet carries 8K WEB (≤ 80 Mbps peaks) but not the 8K remux** (128 Mbps average, 150 peaks): that stalls whatever is cached. Wi-Fi 6 at ~350 Mbps carries both — if the TV really gets that throughput. Gigabit Ethernet on an 8K-capable player is the clean path for 8K remuxes (note the NVIDIA Shield is a 4K player).`);
P();
P('## How the model feeds the app');
P();
P('- **Smart start** (`shared/quality/smartstart.ts`) takes `localBytes` — what the head store (page cache or NVMe) and rclone\'s NVMe cache already hold — so a RAM-warm play needs no wait even for a remux, and a cold one waits only for the deficit the VBR trace says the line cannot cover.');
P('- **Warmer prior** (`server/src/playback/warm.ts`) uses `usenetIngestMbps(LINE_MBPS, USENET_CONNECTIONS)` as the ingest rate before the first measurement.');
P('- **Head store** (`server/src/playback/headstore.ts`) sizes heads with the same `headBytesFor(peak, 45 s)` rule and keeps the 32 MB tail, so the Cues read never goes to Usenet for a candidate title. Round 8: the files live on the NVMe cache volume and are kept warm in the page cache as far as the memory controller (`server/src/playback/memctl.ts`) allows; head and tail are filled in parallel.');
P('- **Cold-start Cues read** (`server/src/playback/warm.ts`, `WARM_TAIL_MB` = 2): `/api/play` starts reading the last 2 MiB of a cold file in parallel with the start, so the player\'s Cues request finds them local.');
P();
// ---------- round 8 sections ----------
P('## Round 8: the cold-start Cues read');
P();
P('Most MKVs keep their seek index (Cues) at the end. A player reads the header, finds the Cues position, and only then asks for the end of the file — one more Usenet round trip in series on a cold play. Since round 8 the BFF\'s warmer reads the last 2 MiB at once when `/api/play` is handled, in parallel with the header (header first, then Cues, then the read-ahead). Same seeds, 20 connections, TTFF only:');
P();
P('| Line | Class | Before p50 / p95 | After p50 / p95 | Saved at p50 / p95 | Cues wait before → after (mean) |');
P('|---|---|---:|---:|---:|---:|');
for (const x of tailCells) {
  const d50 = x.before.ttffP50 - x.after.ttffP50;
  const d95 = x.before.ttffP95 - x.after.ttffP95;
  P(`| ${LINES.find((l) => l.id === x.line)!.mbps} Mbps | ${label(x.cls)} | ${fmtS(x.before.ttffP50)} / ${fmtS(x.before.ttffP95)} | ${fmtS(x.after.ttffP50)} / ${fmtS(x.after.ttffP95)} | ${d50 >= 0 ? '−' : '+'}${fmtS(Math.abs(d50))} / ${d95 >= 0 ? '−' : '+'}${fmtS(Math.abs(d95))} | ${Math.round(x.before.parts.tail)} → ${Math.round(x.after.parts.tail)} ms |`);
}
P();
P('Where the Cues wait was a round trip on a fast line (WEB-DL on 223 Mbps) it disappears; where the line itself is the limit (remuxes, the evening line) the bytes before the first frame are the same and the start time barely moves — the Cues simply arrive earlier and the start buffer later. It never makes a start slower beyond noise (unit-tested).');
P();
P('## Round 8: head store fill order (dwell → ready)');
P();
P('Time to fill one head-store entry (45 s × peak + 32 MB tail) from Usenet after a 300 ms dwell, median of ' + fillRuns + ' runs: round 7 read the tail, then the head; round 8 reads both at once. "Per-reader cap 4" models a mount/NzbDav that gives one sequential reader at most 4 articles in flight (whether NzbDav does is unverified).');
P();
P('| Line | Class | Tail → head | Parallel | Tail → head, per-reader cap 4 | Parallel, cap 4 |');
P('|---|---|---:|---:|---:|---:|');
for (const f of fills) P(`| ${LINES.find((l) => l.id === f.line)!.mbps} Mbps | ${label(f.cls)} | ${fmtS(f.serial.ready * 1000)} | ${fmtS(f.parallel.ready * 1000)} | ${fmtS(f.serialCap.ready * 1000)} | ${fmtS(f.parallelCap.ready * 1000)} |`);
P();
P('With one shared pool and no per-reader limit, the order hardly matters (the line is the limit); with a per-reader limit the parallel fill is up to twice as fast. A cold play\'s own file is no longer filled at Play (it waited for the line with the player): the store fills it `HEADSTORE_PLAYING_DELAY_SEC` (20 s) later, from rclone\'s cache.');
P();
P('## Memory pressure: the 96 GB host (round 8)');
P();
P('`shared/sim/memory.ts`: a 100 ms fluid model of the host — pinned VMs, the media LXC\'s anonymous memory, its page cache (the head store\'s warm files and everything else it reads), kswapd and direct reclaim, the LXC\'s `memory.high`/`memory.max`, zram, OOM — with PSI "some" modelled from the time allocations wait for reclaim or swap and averaged like the kernel\'s avg10. The BFF\'s controller runs the same `step` function as the server every 2 s on the MemAvailable / cgroup / PSI it would read.');
P();
P(`Host: ${DEFAULT_HOST.totalGB} GB; Proxmox ${DEFAULT_HOST.hostGB} + ARC ${DEFAULT_HOST.arcGB}; TrueNAS VM ${DEFAULT_HOST.truenasGB} (pinned); AI VM ${DEFAULT_HOST.aiVmGB} (pinned, when on); media LXC memory.high/max ${DEFAULT_HOST.lxcHighGB}/${DEFAULT_HOST.lxcMaxGB} GB (${DEFAULT_HOST.lxcHighAiGB}/${DEFAULT_HOST.lxcMaxAiGB} with the AI VM), its anonymous use ${DEFAULT_HOST.lxcAnonGB} GB, other page cache growing to ${DEFAULT_HOST.otherCacheMaxGB} GB; zram ${DEFAULT_HOST.zramGB} GB (LXC swap ${DEFAULT_HOST.lxcSwapGB}); floor ${DEFAULT_HOST.floorGB} GB host-wide; the store wants ${DEFAULT_HOST.wantGB} GB of heads warm. Controller: shrink ×${DEFAULT_MEM_PARAMS.shrinkFactor} at PSI ≥ ${DEFAULT_MEM_PARAMS.psiShrink} %, prefetch off at ≥ ${DEFAULT_MEM_PARAMS.psiStop} %, grow only after ${DEFAULT_MEM_PARAMS.calmMs / 1000} s under ${DEFAULT_MEM_PARAMS.psiCalm} % and ${DEFAULT_MEM_PARAMS.holdMs / 1000} s without pressure.`);
P();
P('Policies: **tmpfs** = the round-5 plan (24 GB of heads in /dev/shm); **page cache** = round-8 files without the controller (warm everything, re-read every 10 min, the kernel reclaims); **controlled** = round 8 as shipped.');
P();
P('| Scenario | On the real host? | Policy | OOM kills | Peak PSI avg10 | Yield | Min host MemAvailable | Heads warm (avg / end) | Kernel reclaim |');
P('|---|---|---|---:|---:|---:|---:|---:|---:|');
const polLabel: Record<Policy, string> = { tmpfs: 'tmpfs (round 5)', pagecache: 'page cache', controlled: '**controlled**' };
for (const sc of SCENARIOS)
  for (const p of POLICIES) {
    const r = memGet(sc.id, p);
    const y = p === 'tmpfs' ? 'never (not reclaimable)' : sc.events.length === 0 ? '—' : r.yieldSec === null ? 'did not' : r.yieldSec < 0.15 ? 'not in the way' : `${r.yieldSec.toFixed(1)} s`;
    P(`| ${p === 'tmpfs' ? sc.label : ''} | ${p === 'tmpfs' ? sc.asDeployed : ''} | ${polLabel[p]} | ${r.ooms ? `**${r.ooms}**` : 0} | ${r.peakPsi10.toFixed(2)} % | ${y} | ${r.minHostAvailGB.toFixed(1)} GB | ${r.avgWarmGB.toFixed(1)} / ${r.endWarmGB.toFixed(1)} GB | ${r.churnGB.toFixed(0)} GB |`);
  }
P();
const allT = memGet('all', 'tmpfs');
const noHook = memGet('ai-nohook', 'controlled');
const noHookPc = memGet('ai-nohook', 'pagecache');
P('What it shows:');
P();
P(`- **Nothing is OOM-killed with the page-cache head store**, with or without the controller, in any scenario. The round-5 tmpfs store is OOM-killed territory as soon as several things happen at once (${allT.oomLog[0] ?? 'see the table'}): tmpfs is shared memory and can only be swapped, not dropped.`);
P(`- **The controller yields at once** — the cache is already within what fits above the floor when a burst lands, or is advised out within one 2 s tick. Without the AI-VM hook, the uncontrolled store keeps re-warming into the space the AI VM took (yield ${noHookPc.yieldSec?.toFixed(0) ?? '—'} s); the controller stops after ${noHook.yieldSec?.toFixed(1) ?? '—'} s.`);
P('- **It costs the kernel less work**: the controller roughly halves the GB the kernel has to reclaim (no re-warm fights), at the price of fewer warm heads on average than an uncontrolled store on an idle box.');
P('- **The AI-VM hook should step memory.high down** (≈ 2 GB/s, waiting for `memory.current` to follow) instead of one write: one 52 → 34 GB write makes the kernel reclaim ~20 GB inside the LXC at once and throttles every task in it (PSI avg10 ≈ 20 % for any policy — playback would stutter); stepped, PSI stays under 0.5 %. (`deploy/proxmox/ai-vm-hook.sh` is outside this module — reported to the deploy owner.)');
P('- Immich, Nextcloud and the TrueNAS ARC live **inside the pinned TrueNAS VM** in the deployed layout, so on the real host they cannot touch the media LXC at all; their rows are stress tests "as if they ran in the LXC".');
P();
P('## Real cgroup experiment (round 8)');
P();
if (memexp?.ran && memexp.pagecache) {
  const pc = memexp.pagecache;
  P(`\`scripts/sim-memexp.ts\` (${memexp.at.slice(0, 10)}, kernel ${memexp.kernel}, cgroup v1 memory controller, limit ${memexp.limitMiB} MiB): a real \`HeadStore\` + \`MemController\` (500 ms ticks — the same rules at ¼ time scale) inside the cgroup fill 7 heads of ≈ 188 MB from "remote" files and keep as many warm as the cgroup\'s headroom allows (cgroup v1 has no per-cgroup PSI and the sandbox\'s host PSI measures every other process on it, so this run steers on headroom only — PSI: \`${memexp.psi}\`). After ~14 s a second process in the same cgroup allocates ${640} MiB of anonymous memory for 12 s.`);
  P();
  P('| | Round 8 (page-cache files + controller) | Round 5 (the same heads in tmpfs) |');
  P('|---|---|---|');
  P(`| OOM kills | **${pc.oomKills}** | **${memexp.tmpfs?.oomKills ?? '—'}** |`);
  P(`| the 640 MiB balloon | ${pc.balloonOk ? 'ran to completion' : 'killed'} | ${memexp.tmpfs?.balloonOk ? 'ran to completion' : 'OOM-killed'} |`);
  P(`| heads warm before → during the balloon | ${pc.peakWarmMiB.toFixed(0)} → ${pc.minWarmDuringBalloonMiB.toFixed(0)} MiB | 640 MiB, not reclaimable |`);
  P(`| controller reaction (balloon start → first budget cut) | ${pc.budgetReactSec?.toFixed(2) ?? '—'} s (one tick) | — |`);
  P(`| heads still byte-identical afterwards | ${pc.verified}/${pc.entries} | — |`);
  P(`| peak cgroup usage | ${pc.maxUsageMiB.toFixed(0)} MiB of ${memexp.limitMiB} | — |`);
  P();
  P(`${pc.recoverSec != null ? `After the balloon exits the store bursts back to ≥ 90 % of its warm set in ${pc.recoverSec.toFixed(1)} s.` : 'The store had not re-warmed by the end of the run.'} The controller advised ${pc.droppedMiB.toFixed(0)} MiB out of the page cache over the run. Advisor: GNU \`dd iflag=nocache count=0\` (posix_fadvise DONTNEED) — verified separately to drop 511 of 512 MiB of a file's cached pages on this kernel.`);
} else P(`Not run here (${memexp?.why ?? 'no sim-results/memexp.json; run as root: `npx tsx scripts/sim-memexp.ts`'}).`);
P();
P();
P('## Caveats');
P();
P('- Constants (provider latency, per-connection ceiling, article size, PlaybackInfo time, decoder init) are estimates, not measurements on the real NAS; the calibration covers only the storage tiers. Re-run with `npm run sim -- --bench` on the real box.');
P('- The line model is per-second log-normal; real evening congestion is burstier. Stall percentages on the evening line are therefore a lower bound.');
P('- NzbDav\'s own read-ahead and yEnc decoding cost are folded into the per-article server time.');
P();
P(`_Run time ${result.seconds.toFixed(0)} s._`);
writeFileSync('SIMULATION.md', md.join('\n') + '\n');
// ---------- ESTIMATES.md ----------
{
  const e: string[] = [];
  const E = (x = '') => e.push(x);
  const fmtD = (sec: number) => (sec >= 3600 ? `${(sec / 3600).toFixed(1)} h` : sec >= 90 ? `${Math.round(sec / 60)} min` : `${Math.round(sec)} s`);
  E('# Time and scale estimates');
  E();
  E(`Generated by \`npm run sim\` (scripts/sim.ts) on ${result.at.slice(0, 10)} from the start-path simulation ([SIMULATION.md](SIMULATION.md)), the pressure simulation and the models in \`shared/sim/estimates.ts\`. Everything here is an **estimate from a model**; the inputs are listed at the end. Nothing was measured on the NAS (the sandbox cannot reach it): re-run \`npm run sim -- --bench\` there to recalibrate the storage tiers.`);
  E();
  E('Setup (hands-on time per runbook phase, by starting point): [deploy/ESTIMATES-SETUP.md](deploy/ESTIMATES-SETUP.md).');
  E();
  E('## Per play: time to first frame');
  E();
  E(`p50 / p95 on the LAN (gigabit client), 20 Usenet connections, ${RUNS} simulated plays per cell. **Cold** = first play of a file that only exists on Usenet; **NVMe** = its head was read before (rclone\'s VFS cache); **evicted** = the head store has it on NVMe but memory pressure dropped it from RAM; **RAM** = the head store has it warm (the normal case for anything on Up Next / Continue / My List / a 300 ms dwell).`);
  E();
  for (const line of LINES) {
    E(`### ${line.label}`);
    E();
    E('| Class | Cold | NVMe-warm | Head store, evicted | RAM-warm | Plays that stall (cold / RAM) |');
    E('|---|---:|---:|---:|---:|---:|');
    for (const c of CLASSES) {
      const xs = (['cold', 'nvme', 'evicted', 'ram'] as const).map((st) => get(c.id, st, line.id));
      E(`| ${c.label} | ${xs.map((x) => `${fmtS(x.ttffP50)} / ${fmtS(x.ttffP95)}`).join(' | ')} | ${pct(xs[0].stallPct)} / ${pct(xs[3].stallPct)} |`);
    }
    for (const c of CLASSES_8K) {
      const cold = k8.find((x) => x.cls === c.id && x.line === line.id && x.link === 'lan' && x.state === 'cold')!;
      const ram = k8.find((x) => x.cls === c.id && x.line === line.id && x.link === 'lan' && x.state === 'ram')!;
      E(`| ${c.label} (8K display needed) | ${fmtS(cold.ttffP50)} / ${fmtS(cold.ttffP95)} | — | — | ${fmtS(ram.ttffP50)} / ${fmtS(ram.ttffP95)} | ${pct(cold.stallPct)} / ${pct(ram.stallPct)} |`);
    }
    E();
  }
  E('A TV on 100 Mb Ethernet adds the start buffer\'s transfer time (remuxes ≈ +1–2 s, see SIMULATION.md "Client link"); 8K remuxes do not fit a 100 Mb port at all.');
  E();
  E('## Request → playable');
  E();
  E('From pressing Request to the title playing in the app, Monte Carlo over the stages in the assumptions (4 000 runs):');
  E();
  E('| Path | ' + [CLASSES[0], CLASSES[1], CLASSES[2]].map((c) => `${c.label} p50 / p95`).join(' | ') + ' |');
  E('|---|---:|---:|---:|');
  for (const path of ['usenet', 'torrent-large', 'torrent-medium', 'torrent-small'] as const) {
    const xs = [CLASSES[0], CLASSES[1], CLASSES[2]].map((c) => req.find((r) => r.path === path && r.cls === c.id)!);
    E(`| ${xs[0].label} | ${xs.map((x) => `${fmtD(x.p50Sec)} / ${fmtD(x.p95Sec)}`).join(' | ')} |`);
  }
  E();
  E('Usenet through NzbDav does not download first: the file becomes playable as soon as Radarr/Sonarr import it and Jellyfin sees it, and the start path above applies (cold). A torrent must finish downloading before import.');
  E();
  E('**"Best quality" pre-warm lead** (warmer reading before Play, so a cold remux plays without stalls, ≤ 1 % of plays — from SIMULATION.md):');
  E();
  E('| Class | Median line | Evening p10 line |');
  E('|---|---:|---:|');
  for (const c of CLASSES) {
    const v = LINES.map((l) => fmtLead(leads.find((x) => x.cls === c.id && x.state === 'cold' && x.line === l.id)!.leadSec));
    E(`| ${c.label} | ${v.join(' | ')} |`);
  }
  E();
  E('## Capacity');
  E();
  E('Simultaneous streams of distinct titles (each extra stream of the same title is free):');
  E();
  E('| Class | Avg / peak Mbps | From Usenet (cold, median line) | From NVMe / kept library (LAN) |');
  E('|---|---:|---:|---:|');
  for (const x of cap.lan) E(`| ${x.label} | ${x.avgMbps} / ${x.peakMbps} | ${x.coldStreams} | ${x.localStreams} |`);
  E();
  E(`Limits: ${cap.lan[0].limit}. On the evening p10 line (22 Mbps) Usenet carries ${Math.floor(usenetIngestMbps(22) / (CLASSES[0].avgMbps * 1.25))} cold 1080p stream(s) and no remux; pre-warmed titles are not limited by the line.`);
  E();
  E(`**Remote** (Tailscale, home upload ${cap.remote.uploadMbps} Mbps): **${cap.remote.streams} streams at ${cap.remote.perStreamMbps} Mbps** (the per-profile remote cap); a third remote viewer must wait or take a lower bitrate.`);
  E();
  E('**Transcoding (Intel QSV, i5-1235U) — an ESTIMATE**, method: aggregate encoder throughput (community numbers for Alder Lake low-power encoders, not measured here) ÷ 24 fps × 0.8 safety. Direct play needs none of it; the app prefers direct play everywhere.');
  E();
  E('| Job | Aggregate fps (est.) | Simultaneous streams |');
  E('|---|---:|---:|');
  for (const t of cap.transcode) E(`| ${t.job} | ${t.aggregateFps} | ${t.streams} |`);
  E();
  E('API budgets per day:');
  E();
  E('| What | Calls |');
  E('|---|---|');
  for (const a of cap.apiPerDay) E(`| ${a.what} | ${a.calls} |`);
  E();
  E('## Library scale');
  E();
  E(`Head store entry (45 s × peak + 32 MB tail) averages ${(avgHeadBytes / 1e6).toFixed(0)} MB for the assumed library mix. "RAM warm" is how much of the head store the memory controller can keep in RAM at most: ≈ 42 GB with the AI VM off, ≈ 24 GB with it on (deploy/MEMORY.md budget); beyond that the rest are NVMe-speed starts ("evicted" above), never Usenet.`);
  E();
  E('| Titles | Profiles | Ledger rows | Ledger size | Head-store entries | Head store on NVMe | RAM warm (AI off / on) | Jellyfin scan | Row merge (measured) |');
  E('|---:|---:|---:|---:|---:|---:|---:|---|---:|');
  for (const x of scale) E(`| ${x.titles} | ${x.profiles} | ${x.ledgerRows.toLocaleString('en-US')} | ${x.ledgerMB < 0.1 ? '< 0.1' : x.ledgerMB.toFixed(1)} MB | ${x.headCandidates} | ${x.headStoreGB} GB | ${x.ramWarmGB} / ${x.ramWarmAiOnGB} GB | ${x.jellyfinScanMin} | ${x.rowsMergeMs} |`);
  E();
  E('- The pre-warm ledger (`prewarm-ledger.json`) is bounded by the daily budget × the 48 h window (≤ 40 keys, a few KB) at any scale.');
  E('- Every head-store entry the controller cannot keep warm still starts from NVMe (SIMULATION.md "Head store, evicted" — within ~10 % of RAM-warm); the RAM budget changes how many starts are 0.2 s faster, not whether anything waits for Usenet.');
  E(`- The merge engine fuses ~12 ranked lists per page row; its cost depends on list length (≤ 400 here), not on library size beyond that — measured on this machine (${hb.host.cpu}).`);
  E();
  E('## Assumptions');
  E();
  E('| Input | Value | Basis |');
  E('|---|---|---|');
  for (const a of ASSUMPTIONS) E(`| ${a.what} | ${a.value} | ${a.basis} |`);
  E(`| Start path | see SIMULATION.md | calibrated storage tiers (${cal.source}); network constants are estimates |`);
  E();
  writeFileSync('ESTIMATES.md', e.join('\n') + '\n');
}


// console headline
console.log('\nTTFF p50/p95 · stall % (20 conns)');
for (const line of LINES) {
  console.log(`\n${line.label}`);
  for (const c of CLASSES) console.log(`  ${c.label.padEnd(15)} ${(['cold', 'nvme', 'ram'] as const).map((s) => { const x = get(c.id, s, line.id); return `${s}: ${fmtS(x.ttffP50)}/${fmtS(x.ttffP95)} · ${pct(x.stallPct)}`; }).join('   ')}`);
}
console.log('\ntargets:', targets.map((t) => `${t.pass ? 'ok ' : 'NO '} ${t.what} (${fmtS(t.value)})`).join('\n         '));
console.log(`\nwrote SIMULATION.md, ESTIMATES.md and sim-results/latest.json in ${result.seconds.toFixed(0)} s`);
