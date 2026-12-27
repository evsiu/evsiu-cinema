// The mount of the remote media stops answering while people watch: only what needs it may wait, never the rest of the app.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { laneSize, MountLane, mountFs, readableSoon } from '../../server/src/playback/mountio';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** a call that ends when told to */
const held = () => {
  let end!: () => void;
  const p = new Promise<void>((r) => (end = r));
  return { p, end };
};

describe('a mount that stops answering', () => {
  it('pages and service names still answer while two plays hang on it, and it is not asked again and again', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hung-')));
    const films = ['a.mkv', 'b.mkv'].map((f) => join(root, f));
    for (const f of films) execFileSync('mkfifo', [f]);
    const page = join(root, 'page.html');
    writeFileSync(page, 'hello');
    const js = join(root, 'run.mjs');
    buildSync({ entryPoints: [join(__dirname, '../fixtures/hung-mount.ts')], outfile: js, bundle: true, platform: 'node', format: 'esm', logLevel: 'error' });
    const env = { ...process.env };
    delete env.UV_THREADPOOL_SIZE;
    const r = spawnSync(process.execPath, [js, root, films.join(','), page], { encoding: 'utf8', timeout: 25_000, killSignal: 'SIGKILL', env });
    const out = JSON.parse(r.stdout.split('\n')[0] || `{"stderr":${JSON.stringify(r.stderr)}}`);
    expect(out).toEqual({ playing: { page: 'ok', name: 'ok' }, guard: { calls: 1, healthy: false } });
  }, 30_000);

  it('a stuck call keeps its place, a waiting viewer goes first, and the last places are theirs', async () => {
    const lane = new MountLane(4);
    const stuck = [held(), held(), held()];
    const order: string[] = [];
    const bg = stuck.map((h, i) => lane.run('background', () => (order.push(`bg${i}`), h.p)));
    expect(order).toEqual(['bg0', 'bg1']);
    const plays = [held(), held(), held()];
    const pl = plays.map((h, i) => lane.run('play', () => (order.push(`play${i}`), h.p)));
    expect(order).toEqual(['bg0', 'bg1', 'play0', 'play1']);
    expect(lane.busy).toBe(4);
    stuck[0]!.end();
    await sleep(5);
    expect(order.at(-1)).toBe('play2');
    for (const h of [...stuck, ...plays]) h.end();
    await Promise.all([...bg, ...pl]);
    expect(order.at(-1)).toBe('bg2');
    expect(lane.busy).toBe(0);
  });

  it('a failed call gives its place back', async () => {
    const lane = new MountLane(3);
    for (let i = 0; i < 5; i++) await expect(lane.run('background', () => Promise.reject(new Error('EIO')))).rejects.toThrow('EIO');
    expect(lane.busy).toBe(0);
  });

  it('leaves six threads to the rest of the app, and is not narrower than the whole pool was', () => {
    expect(laneSize({ UV_THREADPOOL_SIZE: '16' })).toBe(10);
    expect(laneSize({})).toBe(2);
  });

  it('reads a stretch of a file as a stream, and says whether a file can be read', async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'lane-')), 'x');
    writeFileSync(f, '0123456789');
    const got: Buffer[] = [];
    for await (const b of mountFs('background').createReadStream(f, { start: 2, end: 6, highWaterMark: 2 })) got.push(b as Buffer);
    expect(Buffer.concat(got).toString()).toBe('23456');
    await expect((async () => { for await (const _ of mountFs('background').createReadStream(`${f}-none`, { start: 0, end: 1 })) void _; })()).rejects.toThrow('ENOENT');
    expect(await readableSoon(f)).toBe(true);
    expect(await readableSoon(`${f}-none`)).toBe(false);
  });
});
