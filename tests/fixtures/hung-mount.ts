// Run by tests/unit/hung-mount.test.ts in a process of its own (a stuck call never comes back, so the process has to be killed).
// The mount is stood in for by named pipes nobody writes to: opening one blocks in the kernel, as a read from a hung mount does.
import '../../server/src/env-first';
import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { MountGuard, type MountFs } from '../../server/src/pipeline/mount-guard';
import { Warmer } from '../../server/src/playback/warm';

const [, , root, films, page] = process.argv as string[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const inTime = (p: Promise<unknown>): Promise<string> => Promise.race([p.then(() => 'ok', (e: Error) => `failed: ${e.message}`), sleep(3000).then(() => 'no answer')]);
const rest = async () => ({ page: await inTime(readFile(page!)), name: await inTime(lookup('localhost')) });

const MB = 1024 * 1024;
const w = new Warmer({ roots: [root!], pathMap: [], maxJobs: 2, chunkBytes: MB, cacheMaxBytes: 100 * MB, ffprobe: null, binSec: 2, fillStreams: 2, fillAfterSec: 0, fillPauseMs: 0, tailBytes: MB });
for (const [i, path] of films!.split(',').entries()) {
  await Promise.race([w.start(`p${i}`, { path, sizeBytes: 4000 * MB, durationSec: 4000, startSec: 2000, avgMbps: 8 }), sleep(500)]);
}
await sleep(300);
const playing = await rest();

let calls = 0;
const never = (): Promise<never> => (calls++, new Promise<never>(() => undefined));
const guard = new MountGuard({ roots: [root!], timeoutMs: 20, failTtlMs: 0, fs: { readdir: never, stat: never } satisfies MountFs });
let healthy = false;
for (let i = 0; i < 10; i++) healthy ||= (await guard.check()).ok;

process.stdout.write(`${JSON.stringify({ playing, guard: { calls, healthy } })}\n`, () => process.kill(process.pid, 'SIGKILL'));
