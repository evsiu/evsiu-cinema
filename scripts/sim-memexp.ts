// Real in-container experiment for the elastic head store (round 8): a memory cgroup with a 1 GiB limit runs a real
// HeadStore + MemController (scripts/sim-memexp-child.ts) that wants 1.4 GB of heads warm; after 10 s a balloon
// process in the SAME cgroup allocates 640 MiB of anonymous memory for 12 s. Then the same balloon against the
// round-5 design (heads as 640 MiB of tmpfs in that cgroup). Needs root and a writable cgroup memory controller
// (v1 /sys/fs/cgroup/memory or v2 with +memory); otherwise it records why it was skipped.
//   npx tsx scripts/sim-memexp.ts [--out sim-results/memexp.json]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MiB = 1024 * 1024;
const outIdx = process.argv.indexOf('--out');
const OUT = outIdx > 0 ? process.argv[outIdx + 1] : 'sim-results/memexp.json';
const LIMIT = 1024 * MiB;
const BALLOON = 640;

interface Result {
  at: string;
  ran: boolean;
  why?: string;
  kernel?: string;
  cgroup?: string;
  limitMiB?: number;
  psi?: string;
  pagecache?: { samples: unknown[]; oomKills: number; balloonOk: boolean; verified: number; entries: number; peakWarmMiB: number; minWarmDuringBalloonMiB: number; budgetReactSec: number | null; maxUsageMiB: number; droppedMiB: number; recoverSec: number | null };
  tmpfs?: { oomKills: number; balloonOk: boolean; note: string };
}

function v1(): string | null {
  const base = '/sys/fs/cgroup/memory';
  if (!existsSync(join(base, 'memory.limit_in_bytes'))) return null;
  const d = join(base, `evsiu-memexp-${process.pid}`);
  try {
    mkdirSync(d);
    writeFileSync(join(d, 'memory.limit_in_bytes'), String(LIMIT));
    return d;
  } catch {
    return null;
  }
}

const oomKills = (cg: string) => Number(/oom_kill (\d+)/.exec(readFileSync(join(cg, 'memory.oom_control'), 'utf8'))?.[1] ?? 0);

/** a process in the cgroup that allocates `mib` of anonymous memory in 64 MiB steps, holds, exits 0 if it survived */
function balloon(cg: string, mib: number, holdSec: number): Promise<boolean> {
  const py = `import time\nb=[]\nfor i in range(${Math.floor(mib / 64)}):\n  b.append(bytearray(${64 * MiB}))\n  time.sleep(0.25)\ntime.sleep(${holdSec})\n`;
  return new Promise((resolve) => {
    const p = spawn('sh', ['-c', `echo $$ > ${cg}/cgroup.procs && exec python3 -c "$0"`, py], { stdio: 'ignore' });
    p.on('exit', (code, sig) => resolve(code === 0 && !sig));
  });
}

async function main() {
  const res: Result = { at: new Date().toISOString(), ran: false };
  try {
    res.kernel = execFileSync('uname', ['-r']).toString().trim();
  } catch {
    /* */
  }
  if (process.getuid?.() !== 0) return finish({ ...res, why: 'not root: cannot create a memory cgroup' });
  const cg = v1();
  if (!cg) return finish({ ...res, why: 'no writable cgroup v1 memory controller (a cgroup v2 variant is not implemented here; see deploy/MEMORY.md)' });
  res.cgroup = cg;
  res.limitMiB = LIMIT / MiB;
  const work = mkdtempSync(join(tmpdir(), 'evsiu-memexp-'));
  try {
    // "remote" files: 7 × 320 MiB, created outside the cgroup (their page cache is not charged to it), then dropped
    const files: string[] = [];
    for (let i = 0; i < 7; i++) {
      const f = join(work, `film${i}.mkv`);
      execFileSync('dd', ['if=/dev/urandom', `of=${f}`, 'bs=1M', 'count=320', 'status=none']);
      execFileSync('dd', [`if=${f}`, 'iflag=nocache', 'count=0', 'status=none']);
      writeFileSync(`${f}.size`, String(320 * MiB));
      files.push(f);
    }
    const heads = join(work, 'heads');
    // cgroup v1 has no per-cgroup PSI and the host's /proc/pressure/memory in a shared sandbox measures everyone's
    // stalls: the experiment steers on the cgroup's headroom only (the LXC deployment reads its own memory.pressure)
    const psiArg = process.env.MEMEXP_PSI ?? 'none';
    res.psi = psiArg;
    const samples: Record<string, number | string | boolean>[] = [];
    let done: Record<string, number> = {};
    const before = oomKills(cg);
    const child = spawn('sh', ['-c', `echo $$ > ${cg}/cgroup.procs && exec npx tsx scripts/sim-memexp-child.ts "$@"`, 'sh', cg, heads, '34', psiArg, ...files], { stdio: ['ignore', 'pipe', 'inherit'] });
    let buf = '';
    child.stdout.on('data', (c: Buffer) => {
      buf += c.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const j = JSON.parse(line);
          if (j.done) done = j;
          else samples.push(j);
        } catch {
          /* npx noise */
        }
      }
    });
    await new Promise((r) => setTimeout(r, 14_000));
    const tB = samples.at(-1)?.t as number | undefined;
    const balloonOk = await balloon(cg, BALLOON, 12);
    const tEnd = samples.at(-1)?.t as number | undefined;
    await new Promise<void>((r) => child.on('exit', () => r()));
    const kills = oomKills(cg) - before;
    const during = samples.filter((s) => tB !== undefined && (s.t as number) >= tB + 3 && (s.t as number) <= tB + 14);
    const firstDrop = samples.find((s, k) => tB !== undefined && (s.t as number) >= tB && k > 0 && (s.budget as number) < (samples[k - 1].budget as number));
    res.pagecache = {
      samples, oomKills: kills, balloonOk, verified: done.verified ?? 0, entries: done.entries ?? 0,
      peakWarmMiB: Math.max(...samples.map((s) => s.warm as number)) / MiB,
      minWarmDuringBalloonMiB: during.length ? Math.min(...during.map((s) => s.warm as number)) / MiB : NaN,
      budgetReactSec: firstDrop && tB !== undefined ? (firstDrop.t as number) - tB : null,
      maxUsageMiB: Number(readFileSync(join(cg, 'memory.max_usage_in_bytes'), 'utf8')) / MiB,
      droppedMiB: Math.max(0, ...samples.map((s) => s.dropped as number)) / MiB,
      recoverSec: (() => {
        const peak = Math.max(...samples.map((s) => s.warm as number));
        const back = samples.find((s) => tEnd !== undefined && (s.t as number) >= tEnd && (s.warm as number) >= 0.9 * peak);
        return back && tEnd !== undefined ? (back.t as number) - tEnd : null;
      })(),
    };
    // the round-5 design: the same heads as tmpfs (shmem) in the cgroup, then the same balloon
    const before2 = oomKills(cg);
    const shm = mkdtempSync('/dev/shm/evsiu-memexp-');
    const writer = spawn('sh', ['-c', `echo $$ > ${cg}/cgroup.procs && exec dd if=/dev/zero of=${shm}/heads bs=1M count=640 status=none && sleep 20`], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 4000));
    const ok2 = await balloon(cg, BALLOON, 4);
    writer.kill('SIGKILL');
    rmSync(shm, { recursive: true, force: true });
    res.tmpfs = { oomKills: oomKills(cg) - before2, balloonOk: ok2, note: '640 MiB of heads in tmpfs + a 640 MiB balloon in a 1 GiB cgroup' };
    res.ran = true;
  } finally {
    rmSync(work, { recursive: true, force: true });
    try {
      // move anything left back to the root cgroup, then remove ours
      for (const pid of readFileSync(join(cg, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean)) writeFileSync('/sys/fs/cgroup/memory/cgroup.procs', pid);
      rmSync(cg, { recursive: false, force: true });
    } catch {
      try {
        execFileSync('rmdir', [cg]);
      } catch {
        /* */
      }
    }
  }
  finish(res);
}

function finish(r: Result) {
  mkdirSync('sim-results', { recursive: true });
  writeFileSync(OUT, JSON.stringify(r, null, 2));
  if (!r.ran) console.log(`memexp skipped: ${r.why}`);
  else console.log(`memexp: page cache — OOM kills ${r.pagecache!.oomKills}, balloon ${r.pagecache!.balloonOk ? 'ok' : 'KILLED'}, warm ${r.pagecache!.peakWarmMiB.toFixed(0)} → ${r.pagecache!.minWarmDuringBalloonMiB.toFixed(0)} MiB, budget reacted in ${r.pagecache!.budgetReactSec?.toFixed(2)} s, ${r.pagecache!.verified}/${r.pagecache!.entries} heads verified; tmpfs — OOM kills ${r.tmpfs!.oomKills}, balloon ${r.tmpfs!.balloonOk ? 'ok' : 'KILLED'}`);
}

void main();
