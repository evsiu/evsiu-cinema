// Local micro-benchmark of the head store: read the "head" of a big file from tmpfs (/dev/shm — the RAM tier) vs from
// a file on disk with its pages dropped from the page cache (posix_fadvise DONTNEED via python3 — the cold NVMe/VFS
// tier stand-in), plus disk with a warm page cache. Calibrates the simulator's RAM / NVMe constants.
//   npx tsx scripts/headbench.ts [--mb 512] [--out bench-results/headbench.json]
import { execFileSync } from 'node:child_process';
import { mkdirSync, openSync, readSync, closeSync, rmSync, writeFileSync, writeSync, existsSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const MB = Number(arg('--mb', '512'));
const out = arg('--out', 'bench-results/headbench.json');
const shmDir = existsSync('/dev/shm') ? '/dev/shm' : null;
const diskDir = arg('--disk', join(process.cwd(), '.headbench'));

function writeFile(path: string, mb: number) {
  const fd = openSync(path, 'w');
  const chunk = randomBytes(4 * 1024 * 1024);
  for (let i = 0; i < mb / 4; i++) writeSync(fd, chunk);
  closeSync(fd);
}

function dropCache(path: string): boolean {
  try {
    execFileSync('python3', ['-c', `import os,sys\nfd=os.open(sys.argv[1],os.O_RDONLY)\nos.fsync(fd)\nos.posix_fadvise(fd,0,0,os.POSIX_FADV_DONTNEED)\nos.close(fd)`, path]);
    return true;
  } catch {
    return false;
  }
}

/** first-byte: one 64 KiB read at offset 0; throughput: the whole head in 4 MiB reads */
function readHead(path: string, bytes: number): { firstByteMs: number; gbps: number } {
  const fd = openSync(path, 'r');
  const small = Buffer.allocUnsafe(64 * 1024);
  const t0 = process.hrtime.bigint();
  readSync(fd, small, 0, small.length, 0);
  const t1 = process.hrtime.bigint();
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024);
  let off = 0;
  const t2 = process.hrtime.bigint();
  while (off < bytes) off += readSync(fd, buf, 0, Math.min(buf.length, bytes - off), off) || bytes;
  const t3 = process.hrtime.bigint();
  closeSync(fd);
  return { firstByteMs: Number(t1 - t0) / 1e6, gbps: bytes / (Number(t3 - t2) / 1e9) / 1e9 };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

function bench(path: string, cold: boolean, reps = 5) {
  const r: { firstByteMs: number; gbps: number }[] = [];
  let dropped = true;
  for (let i = 0; i < reps; i++) {
    if (cold) dropped = dropCache(path) && dropped;
    r.push(readHead(path, MB * 1024 * 1024));
  }
  return { firstByteMs: median(r.map((x) => x.firstByteMs)), gbps: median(r.map((x) => x.gbps)), dropped };
}

mkdirSync(diskDir, { recursive: true });
const diskFile = join(diskDir, 'head.bin');
writeFile(diskFile, MB);
let ram: ReturnType<typeof bench> | null = null;
if (shmDir) {
  const f = join(shmDir, 'evsiu-headbench.bin');
  writeFile(f, MB);
  ram = bench(f, false);
  rmSync(f);
}
const diskCold = bench(diskFile, true);
/** O_DIRECT reads (no page cache at all), aligned buffers via mmap — python3 */
function directRead(path: string, bytes: number): { firstByteMs: number; gbps: number } | null {
  const py = `import os,mmap,time,json,sys
p=sys.argv[1]; n=int(sys.argv[2])
fd=os.open(p,os.O_RDONLY|os.O_DIRECT)
small=mmap.mmap(-1,65536); big=mmap.mmap(-1,4*1024*1024)
t0=time.perf_counter(); os.preadv(fd,[small],0); t1=time.perf_counter()
off=0; t2=time.perf_counter()
while off<n:
  r=os.preadv(fd,[big],off)
  if r<=0: break
  off+=r
t3=time.perf_counter(); os.close(fd)
print(json.dumps({"firstByteMs":(t1-t0)*1000,"gbps":off/(t3-t2)/1e9}))`;
  try {
    const runs = [0, 1, 2, 3, 4].map(() => JSON.parse(execFileSync('python3', ['-c', py, path, String(bytes)]).toString()) as { firstByteMs: number; gbps: number });
    return { firstByteMs: median(runs.map((r) => r.firstByteMs)), gbps: median(runs.map((r) => r.gbps)) };
  } catch {
    return null;
  }
}
const diskDirect = directRead(diskFile, MB * 1024 * 1024);
const diskWarm = bench(diskFile, false);
rmSync(diskDir, { recursive: true, force: true });
const result = {
  at: new Date().toISOString(),
  host: { cpus: cpus().length, cpu: cpus()[0]?.model, memGB: Math.round(totalmem() / 2 ** 30), node: process.version },
  headMB: MB,
  ram: ram && { ...ram, where: shmDir },
  diskCold: { ...diskCold, where: diskDir, note: 'posix_fadvise(DONTNEED) after fsync; a virtio disk may still be served from the host cache' },
  diskDirect: diskDirect && { ...diskDirect, note: 'O_DIRECT, no page cache' },
  diskWarmPageCache: diskWarm,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
