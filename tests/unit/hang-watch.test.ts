import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { lastHang, type HangReport } from '../../server/src/hang-watch';

const dir = mkdtempSync(join(tmpdir(), 'hang-'));
const lib = join(dir, 'hang-watch.mjs');
buildSync({ entryPoints: ['server/src/hang-watch.ts'], outfile: lib, bundle: true, platform: 'node', format: 'esm' });

/** a small server process of its own: `then` runs on its main thread after the watch started */
const run = (name: string, then: string) =>
  new Promise<{ signal: string | null; code: number | null; err: string; file: string }>((done) => {
    const file = join(dir, `${name}.json`);
    const script = join(dir, `${name}.mjs`);
    writeFileSync(script, `import { watchHangs } from ${JSON.stringify(lib)};\nconst stop = watchHangs({ file: ${JSON.stringify(file)}, waitMs: 1200 });\n${then}`);
    const p = spawn(process.execPath, [script]);
    let err = '';
    p.stderr.on('data', (c: Buffer) => (err += c.toString()));
    p.on('exit', (code, signal) => done({ signal, code, err, file }));
  });

describe('a server that is stuck', () => {
  it('names the endless loop and ends the process', async () => {
    const r = await run('loop', 'function countForever() { let i = 0; for (;;) i++; }\nsetTimeout(countForever, 300);');
    expect(r.signal).toBe('SIGKILL');
    expect(r.err).toContain('the server is stuck: restarting it');
    const h = JSON.parse(readFileSync(r.file, 'utf8')) as HangReport;
    expect(h.stack[0]).toContain('countForever');
    expect(h.silentSec).toBeGreaterThanOrEqual(1);
    // the next start reads it once
    expect(lastHang(r.file)?.stack).toEqual(h.stack);
    expect(existsSync(r.file)).toBe(false);
    expect(lastHang(r.file)).toBeUndefined();
  }, 20_000);

  it('also ends when it waits outside JavaScript', async () => {
    const r = await run('native', "import { execSync } from 'node:child_process';\nsetTimeout(() => execSync('sleep 12'), 300);");
    expect(r.signal).toBe('SIGKILL');
    expect(r.err).toContain('waiting for the system');
  }, 20_000);

  it('also ends when it runs but answers nobody any more, and only then', async () => {
    const server = (mute: string) => `import { createServer } from 'node:http';
let quiet = false;
const s = createServer((q, r) => { if (!quiet) r.end('ok'); });
s.listen(0, '127.0.0.1', () => { watchHangs({ file: ${JSON.stringify(join(dir, 'mute.json'))}, waitMs: 60_000, muteMs: 1500, url: 'http://127.0.0.1:' + s.address().port + '/healthz' }); ${mute} });
setTimeout(() => process.exit(0), 6000);`;
    const [mute, never, fine] = await Promise.all([run('mute', server('setTimeout(() => (quiet = true), 700);')), run('never', server('quiet = true;')), run('fine', server(''))]);
    expect(mute.signal).toBe('SIGKILL');
    expect(mute.err).toContain('answers nobody');
    expect([never.code, never.err, fine.code, fine.err]).toEqual([0, '', 0, '']);
  }, 20_000);

  it('also ends when hung storage holds every file thread, and not when it holds some', async () => {
    // a pipe nobody writes to blocks its reader in the kernel, as a mount that stopped answering does
    const pipe = join(dir, 'pipe');
    execFileSync('mkfifo', [pipe]);
    const reads = (n: number) => `import { open } from 'node:fs';
watchHangs({ file: ${JSON.stringify(join(dir, 'pool.json'))}, waitMs: 1200, muteMs: 1500 });
setTimeout(() => { for (let i = 0; i < ${n}; i++) open(${JSON.stringify(pipe)}, 'r', () => undefined); }, 500);
setTimeout(() => process.kill(process.pid, 'SIGTERM'), 5000);`;
    const [all, some] = await Promise.all([run('pool', reads(4)), run('some', reads(3))]);
    expect([all.signal, some.signal]).toEqual(['SIGKILL', 'SIGTERM']);
    expect(all.err).toContain('reads no files');
    expect(some.err).toBe('');
  }, 20_000);

  it('leaves a busy server that still gets round alone, and one that is shutting down', async () => {
    const busy = await run('busy', "let n = 0; const t = setInterval(() => { const e = Date.now() + 500; while (Date.now() < e); if (++n > 5) { clearInterval(t); process.exit(0); } }, 5);");
    expect([busy.code, busy.err]).toEqual([0, '']);
    const closing = await run('closing', 'stop(); const e = Date.now() + 2500; while (Date.now() < e); process.exit(0);');
    expect([closing.code, closing.err]).toEqual([0, '']);
  }, 20_000);
});
