// `npm run sim` — the start-path simulation (shared/sim/startpath.ts) over every content class × cache state × line,
// calibrated with the local tmpfs-vs-disk microbenchmark (scripts/headbench.ts → bench-results/headbench.json).
// Writes sim-results/latest.json and SIMULATION.md (the tables; the prose sections are part of this script).
//   npx tsx scripts/sim.ts [--runs 200] [--lead-runs 40] [--bench] [--quick]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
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
  headBytesFor,
  leadForNoStalls,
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
const hb = JSON.parse(readFileSync(benchFile, 'utf8')) as HeadBench;
// RAM tier = the measured tmpfs read. NVMe tier: the measured O_DIRECT first-byte latency, but the throughput stays at
// the conservative default (1.6 GB/s through rclone's FUSE layer) because this container's virtio disk is backed by
// the host's cache and reads faster than a real Gen3 NVMe behind FUSE would.
const cal: Calibration = {
  ramGBps: hb.ram?.gbps ?? DEFAULT_CALIBRATION.ramGBps,
  ramFirstByteMs: hb.ram?.firstByteMs ?? DEFAULT_CALIBRATION.ramFirstByteMs,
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
  targets,
  seconds: (Date.now() - t0) / 1000,
};
writeFileSync('sim-results/latest.json', JSON.stringify(result, null, 2));

const md: string[] = [];
const P = (s = '') => md.push(s);
P('# Start-path simulation');
P();
P(`Generated by \`npm run sim\` (scripts/sim.ts) on ${result.at.slice(0, 10)} — ${RUNS} simulated plays per cell (whole film, for stalls), ${LEAD_RUNS} per step of the lead-time search. Raw numbers: \`sim-results/latest.json\`. Model: \`shared/sim/startpath.ts\` (unit-tested in \`tests/unit/round5.test.ts\`).`);
P();
P('## What is simulated');
P();
P('A discrete-event model of one play, from pressing Play to the first frame and then through the whole film:');
P();
P('1. **Control path** — UI → BFF `/api/play` → Jellyfin `PlaybackInfo` (log-normal, median 160 ms; 1.5 ms when the BFF has it cached, which it does for RAM-warm titles) → session back to the client.');
P('2. **Player reads** — the MKV header (1 MiB), the Cues at the end of the file (2 MiB; remuxes and most WEB-DLs keep them at the end), then the start buffer (2.5 s of content at the scene\'s bitrate), then decoder + audio init (TrueHD passthrough is slower than E-AC-3).');
P('3. **Where each byte comes from** — the RAM head store (tmpfs: the first ≈45 s at the class\'s peak bitrate + the last 32 MB), the rclone NVMe VFS cache, or Usenet through NzbDav: ~700 KB articles over N connections, each costing RTT (46 ms) + server time (log-normal, 1 % slow tail of 600 ms) + transfer, with the line\'s capacity shared between the transfers in flight (processor sharing, ≤ 60 Mbps per connection).');
P('4. **Playback** — a film-like VBR trace (scenes of 4–60 s, clipped at the class peak, exact average) is consumed second by second while the BFF\'s warmer reads ahead at the Usenet rate the line gives that second (AR(1) log-normal line). A **stall** is the play position catching up with what has been fetched; playback resumes after 2 s of content is buffered.');
P();
P('Lines: **median 223 Mbps** (σ 0.15) and the **evening p10 of 22 Mbps** (σ 0.30). Cache states: **cold** (nothing local — the play triggers the first Usenet reads), **NVMe-warm** (the head and tail were read before and sit in rclone\'s VFS cache, read through FUSE), **RAM-warm** (the BFF\'s head store holds head + tail in tmpfs and the PlaybackInfo is cached). In both warm states the rest of the film is still on Usenet.');
P();
P('Classes:');
P();
P('| Class | Average | Peak | Length | Audio | RAM head (45 s × peak) |');
P('|---|---:|---:|---:|---|---:|');
for (const c of CLASSES) P(`| ${c.label} | ${c.avgMbps.toFixed(1)} Mbps | ${c.peakMbps} Mbps | ${Math.round(c.durationSec / 60)} min | ${c.audio} | ${(headBytesFor(c.peakMbps) / 1e6).toFixed(0)} MB + 32 MB tail |`);
P();
P('## Calibration (local microbenchmark)');
P();
P(`\`scripts/headbench.ts\` reads a ${hb.headMB} MB "head" from tmpfs and from disk on this machine (${hb.host.cpu}, ${hb.host.cpus} vCPU):`);
P();
P('| Tier | First 64 KiB | Throughput | Used in the model |');
P('|---|---:|---:|---|');
if (hb.ram) P(`| tmpfs (${hb.ram.where}) | ${hb.ram.firstByteMs.toFixed(3)} ms | ${hb.ram.gbps.toFixed(2)} GB/s | RAM tier: ${cal.ramFirstByteMs.toFixed(3)} ms, ${cal.ramGBps.toFixed(2)} GB/s |`);
if (hb.diskDirect) P(`| disk, O_DIRECT (no page cache) | ${hb.diskDirect.firstByteMs.toFixed(3)} ms | ${hb.diskDirect.gbps.toFixed(2)} GB/s | NVMe tier: ${cal.nvmeFirstByteMs.toFixed(3)} ms + ${cal.fuseMs} ms FUSE, ${cal.nvmeGBps.toFixed(2)} GB/s (capped — see below) |`);
if (hb.diskCold) P(`| disk, fadvise(DONTNEED) | ${hb.diskCold.firstByteMs.toFixed(3)} ms | ${hb.diskCold.gbps.toFixed(2)} GB/s | — |`);
if (hb.diskWarmPageCache) P(`| disk, warm page cache | ${hb.diskWarmPageCache.firstByteMs.toFixed(3)} ms | ${hb.diskWarmPageCache.gbps.toFixed(2)} GB/s | — |`);
P();
P('The container\'s virtio disk is backed by the host\'s cache, so its "cold" throughput is optimistic; the NVMe tier keeps 1.6 GB/s (a Gen3 drive behind rclone\'s FUSE layer) and only takes the measured first-byte latency. Either way storage is **not** what decides the start time: even 100 MB at 1.6 GB/s is 60 ms. What matters is whether a byte has to come from Usenet.');
P();
P('## Headline: TTFF and stalls (20 Usenet connections)');
P();
for (const line of LINES) {
  P(`### ${line.label}`);
  P();
  P('| Class | Cold p50 / p95 | Cold stalls | NVMe-warm p50 / p95 | NVMe stalls | RAM-warm p50 / p95 | RAM stalls |');
  P('|---|---:|---:|---:|---:|---:|---:|');
  for (const c of CLASSES) {
    const [a, b, r] = (['cold', 'nvme', 'ram'] as const).map((s) => get(c.id, s, line.id));
    P(`| ${c.label} | ${fmtS(a.ttffP50)} / ${fmtS(a.ttffP95)} | ${pct(a.stallPct)} | ${fmtS(b.ttffP50)} / ${fmtS(b.ttffP95)} | ${pct(b.stallPct)} | ${fmtS(r.ttffP50)} / ${fmtS(r.ttffP95)} | ${pct(r.stallPct)} |`);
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
P('| Line | Class | Cold | NVMe-warm | RAM-warm |');
P('|---|---|---:|---:|---:|');
for (const line of LINES)
  for (const c of CLASSES) {
    const v = (['cold', 'nvme', 'ram'] as const).map((s) => fmtLead(leads.find((x) => x.cls === c.id && x.state === s && x.line === line.id)!.leadSec));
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
P('- **Smart start** (`shared/quality/smartstart.ts`) takes `localBytes` — what the RAM head store and NVMe cache already hold — so a RAM-warm play needs no wait even for a remux, and a cold one waits only for the deficit the VBR trace says the line cannot cover.');
P('- **Warmer prior** (`server/src/warm.ts`) uses `usenetIngestMbps(LINE_MBPS, USENET_CONNECTIONS)` as the ingest rate before the first measurement.');
P('- **Head store** (`server/src/headstore.ts`) sizes heads with the same `headBytesFor(peak, 45 s)` rule and keeps the 32 MB tail, so the Cues read never goes to Usenet for a candidate title.');
P();
P('## Caveats');
P();
P('- Constants (provider latency, per-connection ceiling, article size, PlaybackInfo time, decoder init) are estimates, not measurements on the real NAS; the calibration covers only the storage tiers. Re-run with `npm run sim -- --bench` on the real box.');
P('- The line model is per-second log-normal; real evening congestion is burstier. Stall percentages on the evening line are therefore a lower bound.');
P('- NzbDav\'s own read-ahead and yEnc decoding cost are folded into the per-article server time.');
P();
P(`_Run time ${result.seconds.toFixed(0)} s._`);
writeFileSync('SIMULATION.md', md.join('\n') + '\n');

// console headline
console.log('\nTTFF p50/p95 · stall % (20 conns)');
for (const line of LINES) {
  console.log(`\n${line.label}`);
  for (const c of CLASSES) console.log(`  ${c.label.padEnd(15)} ${(['cold', 'nvme', 'ram'] as const).map((s) => { const x = get(c.id, s, line.id); return `${s}: ${fmtS(x.ttffP50)}/${fmtS(x.ttffP95)} · ${pct(x.stallPct)}`; }).join('   ')}`);
}
console.log('\ntargets:', targets.map((t) => `${t.pass ? 'ok ' : 'NO '} ${t.what} (${fmtS(t.value)})`).join('\n         '));
console.log(`\nwrote SIMULATION.md and sim-results/latest.json in ${result.seconds.toFixed(0)} s`);
