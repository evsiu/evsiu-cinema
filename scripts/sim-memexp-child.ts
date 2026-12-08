// The process inside the experiment's memory cgroup (scripts/sim-memexp.ts starts it there): a real HeadStore + a
// real MemController reading that cgroup's files, filling heads from the "remote" files and keeping them warm, while
// the parent pushes an anonymous-memory balloon into the same cgroup. Prints one JSON line per sample.
//   npx tsx scripts/sim-memexp-child.ts <cgroupDir> <headsDir> <durationSec> <psiFile|none> <file>...
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { HeadStore } from '../server/src/playback/headstore';
import { DEFAULT_MEM_PARAMS, MemController } from '../server/src/playback/memctl';

const [cg, dir, dur, psiArg, ...files] = process.argv.slice(2);
const MiB = 1024 * 1024;
const mem = new MemController(
  {
    enabled: true, intervalMs: 500, floorBytes: 1024 * MiB, floorAuto: true, cgroupFloorBytes: 96 * MiB, meminfo: '/proc/meminfo', cgroupDirs: [cg], psi: psiArg === 'none' ? undefined : psiArg,
    // the same rules at 1/4 the time scale (500 ms ticks instead of 2 s), MiB-sized steps for a 1 GiB cgroup
    params: { ...DEFAULT_MEM_PARAMS, maxBytes: 4096 * MiB, minStepBytes: 32 * MiB, holdMs: 7500, calmMs: 2500, ceilingMs: 150_000 },
  },
);
mem.start();
const heads = new HeadStore({ dir, maxBytes: 8e9, headSec: 45, tailBytes: 8 * MiB, concurrency: 2, advisor: 'auto' }, { localPath: async (p) => p, mem });
const stat = (n: string) => {
  try {
    return readFileSync(`${cg}/${n}`, 'utf8');
  } catch {
    return '';
  }
};
const kv = (s: string) => Object.fromEntries(s.split('\n').filter(Boolean).map((l) => l.split(/\s+/)).map(([k, v]) => [k, Number(v)]));
const t0 = Date.now();
const each = files.map((f) => ({ path: f, sizeBytes: Number(readFileSync(`${f}.size`, 'utf8')), durationSec: 600, avgMbps: 20, peakMbps: 32, reason: 'continue' as const, container: 'mkv' }));
void heads.consider(each);
const timer = setInterval(() => {
  const st = kv(stat('memory.stat'));
  const s = mem.snapshot();
  console.log(JSON.stringify({ t: (Date.now() - t0) / 1000, usage: Number(stat('memory.usage_in_bytes')), cache: st.cache ?? 0, rss: st.rss ?? 0, budget: s.budgetBytes, warm: heads.warmBytes, ready: heads.list().filter((e) => e.state === 'ready').length, mode: s.mode, prefetch: s.prefetch, psi: s.psiSome10, psiNow: s.psiNow ?? 0, dropped: heads.stats.droppedBytes, heapMB: process.memoryUsage().rss / MiB }));
}, 250);
setTimeout(async () => {
  clearInterval(timer);
  // the heads still serve byte-identical data after the pressure
  let ok = 0;
  for (const e of heads.list().filter((x) => x.state === 'ready')) {
    const s = heads.serve(e, { start: 0, end: 4 * MiB - 1 }, async () => null)!;
    const h = createHash('sha1');
    for await (const c of s.body) h.update(c as Buffer);
    const want = createHash('sha1').update(readFileSync(e.path).subarray(0, 4 * MiB)).digest('hex');
    if (h.digest('hex') === want) ok++;
  }
  console.log(JSON.stringify({ done: true, verified: ok, entries: heads.list().length }));
  mem.stop();
  process.exit(0);
}, Number(dur) * 1000);
