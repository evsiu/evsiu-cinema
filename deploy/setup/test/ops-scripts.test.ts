// Round 8 (ops): the ledger restore (against the BFF's own StateDb + nightly backup code), the watchdog (unhealthy
// containers, disk, stale backup → ntfy; Uptime Kuma pushes), and the app-update / ledger-restore wrappers, each run
// for real with a stub `docker` on PATH.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, utimesSync, chmodSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { inspect, listBackups, restore, ledgerMain } from '../src/ledger.js';
import { setSink } from '../src/log.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEPLOY = resolve(HERE, '../..');
const REPO = resolve(DEPLOY, '..');
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));
// async: the fake ntfy server lives in this process, a sync child would block its event loop
const sh = async (script: string, env: Record<string, string>) => (await promisify(execFile)('sh', [script], { env, encoding: 'utf8' })).stdout;

describe('ledger restore (the BFF writes the backups: server/src/state.ts VACUUM INTO, kept STATE_BACKUP_KEEP nights)', () => {
  it('backup → damage → restore brings every progress row back, keeps the replaced file, refuses bad input', async () => {
    const stateMod = join(REPO, 'server/src/state.ts');
    const { StateDb } = (await import(stateMod)) as { StateDb: new (f: string) => any };
    const root = tmp('evsiu-ledger-');
    const target = join(root, 'config/evsiu-state.db');
    const backups = join(root, 'backups');
    const db = new StateDb(target);
    const ins = db.db.prepare('INSERT INTO progress (profile, key, kind, tmdb, position_sec, duration_sec, updated_at, source) VALUES (?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 25; i++) ins.run(i % 2 ? 'edison' : 'guest', `movie:${1000 + i}`, 'movie', 1000 + i, 60 * i, 7200, Date.now(), 'app');
    const first = db.backup(backups, 30, new Date('2026-10-16T10:30:00Z'));
    const second = db.backup(backups, 30, new Date('2026-10-17T10:30:00Z'));
    expect(listBackups(backups)).toEqual([second, first]);
    expect(inspect(second)).toMatchObject({ ok: true, progressRows: 25, profiles: 2 });
    // the disaster: rows lost, then the app is stopped
    db.db.exec("DELETE FROM progress WHERE profile = 'edison'");
    db.db.close();

    const lines: string[] = [];
    setSink({ write: (l) => lines.push(l) });
    try {
      expect(ledgerMain(['--list', '--backups', backups])).toBe(0);
      expect(ledgerMain(['--from', 'latest', '--backups', backups, '--target', target])).toBe(0); // no --yes: dry run
      expect(new DatabaseSync(target, { readOnly: true }).prepare('SELECT COUNT(*) AS n FROM progress').get()).toMatchObject({ n: 13 });
      expect(ledgerMain(['--from', 'latest', '--yes', '--backups', backups, '--target', target])).toBe(0);
    } finally {
      setSink({ write: (l) => process.stdout.write(l + '\n') });
    }
    expect(lines.join('\n')).toMatch(/ok +evsiu-state-20261017-103000\.db +2026-10-17 10:30:00 UTC +\d+ KiB +25 progress rows, 2 profiles/);
    expect(lines.join('\n')).toContain('would restore evsiu-state-20261017-103000.db (25 progress rows)');
    const after = new DatabaseSync(target, { readOnly: true });
    expect(after.prepare('SELECT COUNT(*) AS n FROM progress').get()).toMatchObject({ n: 25 });
    after.close();
    const kept = readdirSync(dirname(target)).filter((f) => f.startsWith('evsiu-state.db.before-restore-'));
    // the replaced file, plus its -wal/-shm side files when SQLite left them (they belong to it, not to the backup)
    expect(kept.filter((f) => /before-restore-\d{8}-\d{6}$/.test(f)).length).toBe(1);
    expect(kept.every((f) => /before-restore-\d{8}-\d{6}(-wal|-shm)?$/.test(f))).toBe(true);
    expect(existsSync(`${target}-wal`) && readFileSync(`${target}-wal`).length > 0).toBe(false);
    // the app opens the restored file normally
    const reopened = new StateDb(target);
    expect(reopened.db.prepare("SELECT COUNT(*) AS n FROM progress WHERE profile = 'edison'").get()).toMatchObject({ n: 12 });

    // a running app (non-empty WAL) is refused
    reopened.db.prepare('INSERT INTO progress (profile, key, kind, position_sec, updated_at, source) VALUES (?,?,?,?,?,?)').run('edison', 'movie:1', 'movie', 1, 1, 'app');
    expect(() => restore({ backups, target, from: 'latest' })).toThrow(/still running/);
    reopened.db.close();

    // a damaged backup is refused before anything is touched
    writeFileSync(join(backups, 'evsiu-state-20261018-103000.db'), readFileSync(second));
    truncateSync(join(backups, 'evsiu-state-20261018-103000.db'), 1500);
    expect(inspect(join(backups, 'evsiu-state-20261018-103000.db')).ok).toBe(false);
    expect(() => restore({ backups, target, from: 'latest' })).toThrow(/failed verification/);
    writeFileSync(join(backups, 'evsiu-state-20261019-103000.db'), 'not sqlite at all');
    expect(() => restore({ backups, target, from: 'evsiu-state-20261019-103000.db' })).toThrow(/failed verification/);
    expect(() => restore({ backups: join(root, 'nope'), target, from: 'latest' })).toThrow(/no backups/);
    // an explicit older backup still restores
    expect(restore({ backups, target, from: 'evsiu-state-20261016-103000.db' }).restored.progressRows).toBe(25);
  });
});

// ------------------------------------------------------------------ helpers for the shell scripts
function stubDocker(dir: string, script: string): string {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'docker'), `#!/bin/sh\necho "docker $*" >> "${join(dir, 'docker.log')}"\n${script}\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  return bin;
}

let ntfy: Server;
let ntfyUrl = '';
const received: { path: string; headers: Record<string, unknown>; body: string }[] = [];
beforeAll(async () => {
  ntfy = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ path: req.url ?? '', headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"id":"x"}');
    });
  });
  await new Promise<void>((r) => ntfy.listen(0, '127.0.0.1', () => r()));
  ntfyUrl = `http://127.0.0.1:${(ntfy.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => ntfy.close(() => r())));

describe.runIf(spawnSync('wget', ['--version']).status === 0)('watchdog.sh (one pass at a time, WATCH_ONCE=1)', () => {
  it('alerts once per problem, reminds later, reports recovery; pushes Uptime Kuma heartbeats; never logs the topic', async () => {
    const dir = tmp('evsiu-watchdog-');
    const flag = join(dir, 'unhealthy');
    writeFileSync(flag, 'rclone\nnzbdav\n');
    const bin = stubDocker(dir, `case "$*" in *health=unhealthy*) cat "${flag}" ;; *status=restarting*) ;; *) echo rclone; echo jellyfin ;; esac`);
    const backups = join(dir, 'backups');
    mkdirSync(backups);
    const old = join(backups, 'evsiu-state-20261010-033000.db');
    writeFileSync(old, 'x');
    utimesSync(old, new Date('2026-10-10T03:30:00Z'), new Date('2026-10-10T03:30:00Z'));
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      WATCH_ONCE: '1',
      STATE_FILE: join(dir, 'state/watchdog.state'),
      DISK_PATHS: dir,
      DISK_ALERT_PCT: '0',
      BACKUP_DIR: backups,
      BACKUP_MAX_AGE_H: '26',
      NTFY_URL: ntfyUrl,
      NTFY_TOPIC: 'evsiu-secret-topic-123',
      NTFY_TOKEN: 'tk_testtoken',
      KUMA_PUSH_WATCHDOG: `${ntfyUrl}/api/push/wd`,
      KUMA_PUSH_BACKUP: `${ntfyUrl}/api/push/bk`,
      REMIND_EVERY_MIN: '360',
    };
    const run = (extra: Record<string, string> = {}) => sh(join(DEPLOY, 'watchdog/watchdog.sh'), { ...env, ...extra });
    received.length = 0;
    const out1 = await run();
    const alerts1 = received.filter((r) => r.path === '/evsiu-secret-topic-123');
    const bodies = alerts1.map((a) => a.body).join('\n');
    expect(bodies).toContain('container nzbdav is unhealthy');
    expect(bodies).toContain('container rclone is unhealthy');
    expect(bodies).toMatch(/is \d+% full \(alert above 0%\)/);
    expect(bodies).toContain('no ledger backup in the last 26 h');
    expect(alerts1.length).toBe(4);
    expect(alerts1.every((a) => a.headers.priority === 'high' && a.headers.authorization === 'Bearer tk_testtoken')).toBe(true);
    expect(received.filter((r) => r.path.startsWith('/api/push/wd')).length).toBe(1);
    expect(received.filter((r) => r.path.startsWith('/api/push/bk')).length).toBe(0); // backup stale → no heartbeat
    expect(out1).not.toContain('evsiu-secret-topic-123');
    expect(existsSync(join(dir, 'state/heartbeat'))).toBe(true);

    // same problems again: no repeat inside the reminder window
    received.length = 0;
    await run();
    expect(received.filter((r) => r.path === '/evsiu-secret-topic-123')).toEqual([]);
    // reminder window 0 → "still a problem"
    received.length = 0;
    await run({ REMIND_EVERY_MIN: '0' });
    expect(received.filter((r) => r.path === '/evsiu-secret-topic-123').every((a) => String(a.headers.title).includes('still a problem'))).toBe(true);

    // fixed: containers healthy, a fresh backup, disk threshold back to 100 → "resolved" for each + backup heartbeat
    writeFileSync(flag, '');
    writeFileSync(join(backups, 'evsiu-state-20261017-033000.db'), 'x');
    received.length = 0;
    await run({ DISK_ALERT_PCT: '100' });
    const resolved = received.filter((r) => r.path === '/evsiu-secret-topic-123');
    expect(resolved.length).toBe(4);
    expect(resolved.every((a) => a.headers.title === 'evsiu media: resolved' && a.body.startsWith('resolved: '))).toBe(true);
    expect(received.filter((r) => r.path.startsWith('/api/push/bk')).length).toBe(1);
    expect(readFileSync(join(dir, 'state/watchdog.state'), 'utf8')).toBe('');
  });

  it('without a topic it only logs (and still writes the heartbeat)', async () => {
    const dir = tmp('evsiu-watchdog-');
    const bin = stubDocker(dir, 'case "$*" in *health=unhealthy*) echo altmount ;; *) echo altmount ;; esac');
    received.length = 0;
    const out = await sh(join(DEPLOY, 'watchdog/watchdog.sh'), { PATH: `${bin}:${process.env.PATH}`, WATCH_ONCE: '1', STATE_FILE: join(dir, 's/state'), NTFY_URL: ntfyUrl });
    expect(out).toContain('ntfy: off (log only)');
    expect(out).toContain('ALERT [high] evsiu media: problem — container altmount is unhealthy');
    expect(received).toEqual([]);
    expect(existsSync(join(dir, 's/heartbeat'))).toBe(true);
  });
});

describe('app-update.sh (pin a digest, recreate, roll back on unhealthy)', () => {
  const setup = (health: string) => {
    const dir = tmp('evsiu-appupd-');
    writeFileSync(join(dir, '.env'), 'TZ=America/Phoenix\nEVSIU_IMAGE=ghcr.io/evsiu/evsiu-cinema:main\n');
    const bin = stubDocker(
      dir,
      `case "$1" in
  pull) exit 0 ;;
  image) echo "ghcr.io/evsiu/evsiu-cinema@sha256:${'b'.repeat(64)}" ;;
  inspect) case "$*" in *Health*) cat "${join(dir, 'health')}" ;; *) echo sha256:running ;; esac ;;
  compose) exit 0 ;;
esac`,
    );
    writeFileSync(join(dir, 'health'), health);
    const run = (...args: string[]) => spawnSync('bash', [join(DEPLOY, 'app-update.sh'), ...args], { env: { PATH: `${bin}:${process.env.PATH}`, ENV_FILE: join(dir, '.env'), HISTORY: join(dir, 'history'), HEALTH_TIMEOUT: '10' }, encoding: 'utf8' });
    return { dir, run, env: () => readFileSync(join(dir, '.env'), 'utf8'), log: () => readFileSync(join(dir, 'docker.log'), 'utf8') };
  };
  const digest = `ghcr.io/evsiu/evsiu-cinema@sha256:${'b'.repeat(64)}`;

  it('pull pins the digest, recreates without building, keeps history; rollback restores the previous ref', () => {
    const t = setup('healthy');
    const r = t.run('pull');
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(t.env()).toContain(`EVSIU_IMAGE=${digest}`);
    expect(t.log()).toContain('docker pull ghcr.io/evsiu/evsiu-cinema:main');
    expect(t.log()).toContain('docker compose up -d --no-build --no-deps evsiu-cinema');
    expect(readFileSync(join(t.dir, 'history'), 'utf8')).toBe('ghcr.io/evsiu/evsiu-cinema:main\n');
    expect(t.run('pull').stdout).toContain(`already on ${digest}`); // a pinned digest re-pulls :main; same digest → no-op
    const back = t.run('rollback');
    expect(back.status, back.stdout + back.stderr).toBe(0);
    expect(t.env()).toContain('EVSIU_IMAGE=ghcr.io/evsiu/evsiu-cinema:main');
  });

  it('an unhealthy new image is rolled back automatically (exit 1)', () => {
    const t = setup('unhealthy');
    const r = t.run('pull');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('rolling back to ghcr.io/evsiu/evsiu-cinema:main');
    expect(t.env()).toContain('EVSIU_IMAGE=ghcr.io/evsiu/evsiu-cinema:main');
    expect(readFileSync(join(t.dir, 'history'), 'utf8')).toBe('');
  });
});

describe('ledger-restore.sh (stop → verify → restore → start → healthy)', () => {
  it('runs the steps in order and starts the app again even when the restore fails', () => {
    const dir = tmp('evsiu-lrs-');
    const bin = stubDocker(dir, `case "$*" in *"--yes"*) [ -f "${join(dir, 'fail')}" ] && exit 1; exit 0 ;; *Health*) echo healthy ;; esac`);
    const run = () => spawnSync('bash', [join(DEPLOY, 'ledger-restore.sh')], { env: { PATH: `${bin}:${process.env.PATH}`, HEALTH_TIMEOUT: '10' }, encoding: 'utf8' });
    const ok = run();
    expect(ok.status, ok.stdout + ok.stderr).toBe(0);
    const steps = readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n');
    expect(steps.slice(0, 4)).toEqual([
      'docker compose --profile setup run --rm -T setup ledger-restore --from latest',
      'docker compose stop evsiu-cinema',
      'docker compose --profile setup run --rm -T setup ledger-restore --from latest --yes',
      'docker compose start evsiu-cinema',
    ]);
    writeFileSync(join(dir, 'fail'), '');
    writeFileSync(join(dir, 'docker.log'), '');
    const bad = run();
    expect(bad.status).toBe(1);
    expect(readFileSync(join(dir, 'docker.log'), 'utf8')).toContain('docker compose start evsiu-cinema');
  });
});

