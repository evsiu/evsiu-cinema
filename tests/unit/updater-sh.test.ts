// deploy/home/updater.sh, run for real (POSIX sh, real git, real wget) against a fake Docker and a fake GitHub:
// every way a friend's update can go — with and without a GitHub key, a refused key, a repository gone private,
// GitHub busy or unreachable, a full disk, a dropped download, a failed build, a bad signature, an unhealthy start
// (rolled back), the automatic run waiting for the install window and for nobody watching, "Update now" from
// Settings › Setup, and the updater reloading itself after an update. The real-Docker run is the updates workflow.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from '../../deploy/setup/src/env.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30_000 });

const SCRIPT = process.env.UPDATER_SH ?? resolve(__dirname, '../../deploy/home/updater.sh');
const REPO = 'friend/evsiu-cinema';
const KEY = 'ghp_' + 'k'.repeat(36);
const hasWget = (() => {
  try {
    execFileSync('wget', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

// the fake GitHub API: what /releases/latest and /repos/R answer, and whether the key is accepted
let gh: { latest: string; repo: number; keyRefused?: boolean; down?: boolean } = { latest: 'v1.1.0', repo: 200 };
let server: Server;
let api = '';

// docker, as the updater calls it: behaviour from files in $FAKE (pull, verify, build, bad image, logs), every call logged
const FAKE_DOCKER = `#!/bin/sh
F=$FAKE
echo "$*" >> "$F/calls"
case "$1" in
  login) cat > "$F/login-secret"; exit 0 ;;
  pull) out=$(cat "$F/pull" 2>/dev/null || echo ok); [ "$out" = ok ] && exit 0; echo "$out" >&2; exit 1 ;;
  image)
    case "$2 $*" in
      "ls "*) cat "$F/images" 2>/dev/null; exit 0 ;;
      "rm "*) exit "$(cat "$F/image-in-use" 2>/dev/null || echo 0)" ;;
    esac
    echo "ghcr.io/${REPO}@sha256:feedface"; exit 0 ;;
  run) # cosign verify: like the real one, refuses anything but an image reference as its last argument
    for last in "$@"; do :; done
    case $last in ghcr.io/*@sha256:*) ;; *) echo "Error: not an image: $last" >&2; exit 1 ;; esac
    cat "$F/verify-err" >&2 2>/dev/null
    exit "$(cat "$F/verify" 2>/dev/null || echo 0)" ;;
  tag) exit 0 ;;
  exec) cat "$F/healthz" 2>/dev/null; exit 0 ;; # the running app's own answer
  ps) case "$*" in *compose.service=*) cat "$F/left-behind" 2>/dev/null; exit 0 ;; *status=created*) cat "$F/half" 2>/dev/null; exit 0 ;; esac; [ -f "$F/helper" ] && echo 5e1f; exit 0 ;;
  logs) cat "$F/logs" 2>/dev/null; exit 0 ;;
  inspect)
    img=$(grep -E '^EVSIU_IMAGE=' .env | tail -1 | cut -d= -f2-)
    if [ -n "$img" ] && [ "$img" = "$(cat "$F/bad-image" 2>/dev/null)" ]; then echo unhealthy; else echo healthy; fi; exit 0 ;;
  compose)
    shift
    case "$*" in
      *"config --services"*) printf 'app\\nupdater\\n'; exit 0 ;;
      *"ps -q"*) echo c0ffee; exit 0 ;;
      *"ps -a"*) cat "$F/ps" 2>/dev/null || echo 'app running healthy'; exit 0 ;;
      *"build"*) cat "$F/build-out" 2>/dev/null; sleep "$(cat "$F/build-sleep" 2>/dev/null || echo 0)"; exit "$(cat "$F/build" 2>/dev/null || echo 0)" ;;
      *"setup apply"*) cat "$F/apply-out" 2>/dev/null; exit "$(cat "$F/apply" 2>/dev/null || echo 0)" ;;
      *) exit 0 ;;
    esac ;;
esac
exit 0
`;

type Box = { root: string; bundle: string; home: string; status: string; fake: string; origin: string };
let box: Box;

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', EVSIU_NO_BACKUP: '1' } }).toString().trim();

/** a friend's install on v1.0.0 (built here, no key), with a newer v1.1.0 on "GitHub" */
function makeBox(): Box {
  const root = mkdtempSync(join(tmpdir(), 'evsiu-upd-'));
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  mkdirSync(join(work, 'deploy/home'), { recursive: true });
  copyFileSync(SCRIPT, join(work, 'deploy/home/updater.sh'));
  writeFileSync(join(work, 'deploy/.env.example'), 'JELLYFIN_TAG=1.0\n');
  git(root, 'init', '-q', '--bare', origin);
  git(work, 'init', '-q');
  git(work, 'config', 'core.hooksPath', '/dev/null');
  git(work, 'add', '-A');
  git(work, 'commit', '-qm', 'v1.0.0');
  git(work, 'tag', 'v1.0.0');
  writeFileSync(join(work, 'deploy/.env.example'), 'JELLYFIN_TAG=1.1\n');
  git(work, 'commit', '-qam', 'v1.1.0');
  git(work, 'tag', 'v1.1.0');
  git(work, 'push', '-q', origin, 'HEAD:refs/heads/main', '--tags');
  const bundle = join(root, 'evsiu');
  git(root, 'clone', '-q', '--branch', 'v1.0.0', origin, bundle);
  const home = join(bundle, 'deploy/home');
  writeFileSync(join(home, '.env'), 'EVSIU_IMAGE=evsiu-cinema:local\nEVSIU_VERSION=v1.0.0\nJELLYFIN_TAG=1.0\n');
  const fake = join(root, 'fake');
  mkdirSync(join(fake, 'bin'), { recursive: true });
  writeFileSync(join(fake, 'bin/docker'), FAKE_DOCKER);
  chmodSync(join(fake, 'bin/docker'), 0o755);
  // GNU wget retries 20 times by default; the container's busybox wget tries once
  writeFileSync(join(fake, 'wgetrc'), 'tries = 1\ntimeout = 5\n');
  const status = join(root, 'status');
  mkdirSync(status);
  return { root, bundle, home, status, fake, origin };
}

const hourFromNow = (h: number) => String((new Date().getHours() + h) % 24);

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH: `${box.fake}/bin:${process.env.PATH}`,
    HOME: box.root,
    FAKE: box.fake,
    WGETRC: join(box.fake, 'wgetrc'),
    EVSIU_BUNDLE: box.bundle,
    STATUS_DIR: box.status,
    GITHUB_RELEASE_REPO: REPO,
    GITHUB_API: api,
    HEALTH_TIMEOUT: '10',
    SEEN_S: '0',
    UPDATE_HOUR: hourFromNow(12), // outside the install window unless a test says otherwise
    no_proxy: '127.0.0.1,localhost',
    NO_PROXY: '127.0.0.1,localhost',
    http_proxy: '',
    https_proxy: '',
    HTTP_PROXY: '',
    HTTPS_PROXY: '',
    GIT_CONFIG_NOSYSTEM: '1',
    TZ: process.env.TZ ?? 'UTC',
    ...extra,
  };
}

// async: the fake GitHub answers from this same process
function run(cmd: string, extra: Record<string, string> = {}): Promise<string> {
  return new Promise((res) => {
    execFile('sh', [join(box.home, 'updater.sh'), cmd], { cwd: box.home, env: env(extra), timeout: 60_000 }, (_e, out, err) => res(`${out}${err}`));
  });
}

const envFile = () => readFileSync(join(box.home, '.env'), 'utf8');
const envVal = (k: string) => envFile().match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1];
const statusJson = () => JSON.parse(readFileSync(join(box.status, 'status.json'), 'utf8')) as { current: string; latest: string; last: null | { ok: boolean; detail: string; to: string } };
const resultJson = () => JSON.parse(readFileSync(join(box.status, 'result.json'), 'utf8')) as { state: string; code: string; from: string; to: string };
const runs = (v: string) => fake('healthz', `{"ok":true,"mode":"live","version":"abc","build":{"server":{"version":"${v}","sha":"abc","time":""},"web":{"version":"${v}","sha":"abc","time":""}},"images":"ok"}`);
const calls = () => (existsSync(join(box.fake, 'calls')) ? readFileSync(join(box.fake, 'calls'), 'utf8') : '');
const head = () => git(box.bundle, 'describe', '--tags', '--exact-match');
const fake = (name: string, v: string) => writeFileSync(join(box.fake, name), v);

beforeAll(async () => {
  server = createServer((req, res) => {
    if (gh.down) return req.socket.destroy();
    const auth = req.headers.authorization ?? '';
    if (auth && gh.keyRefused) return res.writeHead(401).end('{"message":"Bad credentials"}');
    if (req.url === `/repos/${REPO}/releases/latest`) {
      if (gh.repo !== 200 && !(gh.repo === 404 && auth === `token ${KEY}`)) return res.writeHead(gh.repo).end('{}');
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tag_name: gh.latest }));
    }
    if (req.url === `/repos/${REPO}`) return res.writeHead(gh.repo === 404 && auth === `token ${KEY}` ? 200 : gh.repo).end('{}');
    if (req.url === '/') return res.writeHead(200).end('{}');
    res.writeHead(404).end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server?.close());
beforeEach(() => {
  gh = { latest: 'v1.1.0', repo: 200 };
  box = makeBox();
  return () => rmSync(box.root, { recursive: true, force: true });
});

describe('updater.sh: Usenet provider changed on Settings › Setup', () => {
  const pass = 'p|a&s\\s$w0rd';
  it('writes it into .env as typed (any character), runs the setup tool for AltMount, reports back', async () => {
    writeFileSync(join(box.status, 'provider.env'), `USENET_HOST=news.new.example\nUSENET_PASS=${pass}\nUSENET_CONNECTIONS=30\nUSENET_REPLACED_HOST=news.old.example\nGITHUB_TOKEN=nope\n`);
    await run('provider');
    expect(existsSync(join(box.status, 'provider.env'))).toBe(false);
    expect(envVal('USENET_HOST')).toBe('news.new.example');
    // kept so that docker compose, the setup tool and the installer all read it back as typed
    expect(parseEnv(envFile()).get('USENET_PASS')).toBe(pass);
    expect(envVal('USENET_CONNECTIONS')).toBe('30');
    expect(envVal('USENET_REPLACED_HOST')).toBe(''); // done: the next apply leaves the old provider alone
    expect(envVal('GITHUB_TOKEN')).not.toBe('nope'); // only the provider lines are taken
    expect(envFile().match(/^USENET_HOST=/gm)).toHaveLength(1);
    expect(calls()).toMatch(/compose --profile setup run --rm -T setup apply --only altmount/);
    expect(calls()).not.toContain(pass);
    expect(JSON.parse(readFileSync(join(box.status, 'provider-result.json'), 'utf8'))).toMatchObject({ ok: true, detail: 'AltMount uses it now' });
  });
  it('AltMount refuses: says so on Settings, keeps the values for the next try', async () => {
    fake('apply', '1');
    fake('apply-out', 'altmount: ALTMOUNT_ADMIN_USER / ALTMOUNT_ADMIN_PASSWORD do not match the AltMount account\n');
    writeFileSync(join(box.status, 'provider.env'), 'USENET_USER=me\n');
    await run('provider');
    expect(envVal('USENET_USER')).toBe('me');
    const r = JSON.parse(readFileSync(join(box.status, 'provider-result.json'), 'utf8')) as { ok: boolean; detail: string };
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/^AltMount didn't take it: .*do not match/);
  });
  it('nothing saved: does nothing', async () => {
    await run('provider');
    expect(calls()).not.toMatch(/setup apply/);
    expect(existsSync(join(box.status, 'provider-result.json'))).toBe(false);
  });
});

describe('updater.sh: storage plan saved on Settings › Setup', () => {
  const plan = 'STORAGE_OPENINGS_GB=40\nSTORAGE_RECENT_GB=50\nALTMOUNT_SEGCACHE_GB=90\nALTMOUNT_PIN_GB=40\nVFS_CACHE_MAX_GB=60\nRCLONE_STREAMS=8\nRCLONE_MEM_LIMIT=4g\nGITHUB_TOKEN=nope\nHEADSTORE_GB=20; rm -rf /\n';
  it('waits while someone is watching', async () => {
    fake('logs', 'GET /api/stream/abc/seg-1.mp4 200\n');
    writeFileSync(join(box.status, 'storage.env'), plan);
    await run('storage');
    expect(existsSync(join(box.status, 'storage.env'))).toBe(true);
    expect(calls()).not.toMatch(/setup apply/);
  });
  it('nobody watching: writes the plan lines only, brings AltMount in line, restarts the stream services, reports back', async () => {
    writeFileSync(join(box.status, 'storage.env'), plan);
    await run('storage');
    expect(existsSync(join(box.status, 'storage.env'))).toBe(false);
    expect(envVal('VFS_CACHE_MAX_GB')).toBe('60');
    expect(envVal('RCLONE_MEM_LIMIT')).toBe('4g');
    expect(envVal('ALTMOUNT_PIN_GB')).toBe('40');
    expect(envVal('GITHUB_TOKEN')).not.toBe('nope'); // only the plan's own lines
    expect(envFile()).not.toContain('rm -rf'); // numbers only
    expect(calls()).toMatch(/setup apply --only altmount/);
    expect(calls()).toMatch(/compose restart altmount/);
    expect(calls()).toMatch(/compose up -d rclone app/);
    expect(JSON.parse(readFileSync(join(box.status, 'storage-result.json'), 'utf8'))).toMatchObject({ ok: true, detail: 'In use now' });
  });
});

describe('updater.sh: after an update, the release\'s own updater connects the services once', () => {
  // the update itself ran in the previous updater, which skipped what it didn't know (Bazarr until 0.18.5)
  it('runs setup with its own list (Bazarr included), brings the app in line, then never again for that version', async () => {
    await run('finish');
    expect(calls()).toMatch(/setup apply --skip qbittorrent,cleanuparr,maintainerr/);
    expect(calls()).not.toMatch(/--skip [^ ]*bazarr/);
    expect(calls()).toMatch(/compose up -d app/);
    expect(readFileSync(join(box.status, 'setup-done'), 'utf8').trim()).toBe('v1.0.0');
    writeFileSync(join(box.fake, 'calls'), '');
    await run('finish');
    expect(calls()).not.toMatch(/setup apply/);
  });
  it('puts new quality profiles in first, also when the updater before this one already connected the services', async () => {
    writeFileSync(join(box.status, 'setup-done'), 'v1.0.0\n');
    await run('finish');
    expect(calls()).not.toMatch(/recyclarr sync/); // no profiles file, nothing to do
    mkdirSync(join(box.bundle, 'config'), { recursive: true });
    writeFileSync(join(box.bundle, 'config/recyclarr.yml'), 'radarr: {}\n');
    await run('finish');
    expect(calls()).toMatch(/recyclarr sync[\s\S]*setup apply/);
    writeFileSync(join(box.fake, 'calls'), '');
    await run('finish');
    expect(calls()).not.toMatch(/recyclarr sync|setup apply/);
  });
  it('connects Radarr and Sonarr to the app when setup had to put that off, also after the updater before this one', async () => {
    writeFileSync(join(box.status, 'setup-done'), 'v1.0.0\n');
    writeFileSync(join(box.status, 'app-waits'), 'radarr: downloads through the app\n');
    await run('finish');
    expect(calls()).toMatch(/setup apply --skip[\s\S]*compose up -d app[\s\S]*setup apply --only radarr,radarr-4k,sonarr,sonarr-4k --skip qbittorrent,cleanuparr,maintainerr/);
    rmSync(join(box.status, 'app-waits'));
    writeFileSync(join(box.fake, 'calls'), '');
    await run('finish');
    expect(calls()).not.toMatch(/setup apply/);
  });
  it('waits while someone is watching, or while a service is still starting', async () => {
    fake('logs', 'GET /api/stream/abc/seg-1.mp4 200\n');
    await run('finish');
    expect(calls()).not.toMatch(/setup apply/);
    fake('logs', '');
    fake('ps', 'app running healthy\nbazarr running starting\n');
    await run('finish');
    expect(calls()).not.toMatch(/setup apply/);
    expect(existsSync(join(box.status, 'setup-done'))).toBe(false);
  });
  it('a step that keeps failing is tried a few times, then left to Settings', async () => {
    fake('apply', '1');
    for (let i = 0; i < 8; i++) await run('finish');
    expect(calls().match(/setup apply/g)).toHaveLength(6);
    expect(existsSync(join(box.status, 'setup-done'))).toBe(false);
  });
});

describe('updater.sh: a program the release dropped (retired.txt)', () => {
  const list = (v: string) => writeFileSync(join(box.home, 'retired.txt'), v);
  const removals = () => calls().split('\n').filter((l) => /^(rm -f|image rm) /.test(l));
  beforeEach(() => writeFileSync(join(box.status, 'setup-done'), 'v1.0.0\n'));

  it('deletes its image and a container left behind, once, also when the updater before this one did the update', async () => {
    list('# why this list exists\n\noldtool example.org/oldtool nobody used it\n');
    fake('left-behind', 'abc123\n');
    fake('images', 'example.org/oldtool:1.0\nexample.org/oldtool:1.1\nexample.org/oldtool:<none>\n');
    expect(await run('finish')).toMatch(/oldtool is no longer part of evsiu Media: removed/);
    expect(removals()).toEqual(['rm -f abc123', 'image rm example.org/oldtool:1.0 example.org/oldtool:1.1']);
    expect(calls()).toMatch(/label=com\.docker\.compose\.project=evsiu --filter label=com\.docker\.compose\.service=oldtool/);
    await run('finish');
    expect(removals()).toHaveLength(2);
    // the next release drops another one
    list('oldtool example.org/oldtool nobody used it\nother example.org/other gone too\n');
    await run('finish');
    expect(removals().length).toBeGreaterThan(2);
  });
  it('never touches a program that is (back) in the stack', async () => {
    list('app example.org/app came back\n');
    fake('left-behind', 'abc123\n');
    fake('images', 'example.org/app:1.0\n');
    await run('finish');
    expect(removals()).toEqual([]);
  });
  it("an image a container of the owner's own uses stays, without a fuss", async () => {
    list('oldtool example.org/oldtool nobody used it\n');
    fake('images', 'example.org/oldtool:1.0\n');
    fake('image-in-use', '1');
    expect(await run('finish')).not.toMatch(/removed/);
    expect(removals()).toEqual(['image rm example.org/oldtool:1.0']); // plain rm: Docker refuses while something uses it
    await run('finish');
    expect(removals()).toHaveLength(1);
  });
  it('waits while an update is half way, and starts over after a rollback', async () => {
    list('oldtool example.org/oldtool nobody used it\n');
    fake('images', 'example.org/oldtool:1.0\n');
    writeFileSync(join(box.status, 'installing'), 'phase=switch\n');
    await run('finish');
    expect(removals()).toEqual([]);
    rmSync(join(box.status, 'installing'));
    await run('finish');
    expect(removals()).toHaveLength(1);
    writeFileSync(join(box.status, 'previous'), `${git(box.bundle, 'rev-parse', 'HEAD')} evsiu-cinema:local v1.0.0\n`);
    writeFileSync(join(box.status, 'previous-tags'), 'JELLYFIN_TAG=1.0\n');
    await run('rollback');
    expect(existsSync(join(box.status, 'retired-done'))).toBe(false);
  });
});

describe.skipIf(!hasWget)('updater.sh: Update now', () => {
  it('shows its progress while it works: the finished build steps are measured, the bar is gone at the end', async () => {
    fake('pull', 'Error response from daemon: Head "https://ghcr.io/v2/x/manifests/1.1.0": unauthorized');
    // BuildKit's plain log as a real build writes it: 9 steps over 3 stages, 4 finished
    fake('build-out', ['#1 [app internal] load build definition from Dockerfile', '#1 DONE 0.0s', '#5 [app deps 1/4] FROM docker.io/library/node:22', '#5 DONE 0.1s', '#6 [app deps 2/4] WORKDIR /app', '#6 CACHED', '#7 [app deps 3/4] COPY package.json ./', '#7 DONE 0.2s', '#8 [app deps 4/4] RUN npm ci', '#9 [app runtime 1/3] FROM node:22-slim', '#9 DONE 0.4s', '#10 [app 1/2] COPY . .', ''].join('\n'));
    fake('build-sleep', '1.5');
    const seen: Array<Record<string, unknown>> = [];
    const file = join(box.status, 'progress-update.json');
    const t = setInterval(() => {
      try {
        seen.push(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>);
      } catch {
        /* not there (yet / any more) */
      }
    }, 100);
    const out = await run('now', { PROGRESS_TICK_S: '0.2' });
    clearInterval(t);
    expect(out).toMatch(/now on v1\.1\.0/);
    const labels = [...new Set(seen.map((p) => `${p.step}/${p.steps} ${p.label}`))];
    expect(labels).toEqual(expect.arrayContaining(['3/7 Building']));
    expect(seen.find((p) => p.label === 'Building' && typeof p.frac === 'number')?.frac).toBe(0.444);
    // steps only go forward
    const steps = seen.map((p) => p.step as number);
    expect(steps).toEqual([...steps].sort((x, y) => x - y));
    expect(existsSync(file)).toBe(false);
    // the services are connected with their own "progress k/n" lines
    expect(calls()).toMatch(/run --rm -T -e SETUP_PROGRESS=on setup apply/);
  });
  it('a check that finds nothing new leaves no bar behind', async () => {
    gh = { latest: 'v1.0.0', repo: 200 };
    await run('now');
    expect(existsSync(join(box.status, 'progress-update.json'))).toBe(false);
    gh = { latest: 'v1.1.0', repo: 200 };
  });

  it('no key, public copy: builds the release here, keeps the old build to roll back to, moves the services along', async () => {
    fake('pull', 'Error response from daemon: Head "https://ghcr.io/v2/x/manifests/1.1.0": unauthorized');
    const out = await run('now');
    expect(out).toMatch(/building v1\.1\.0 here/);
    expect(out).toMatch(/now on v1\.1\.0/);
    expect(head()).toBe('v1.1.0');
    expect(envVal('EVSIU_VERSION')).toBe('v1.1.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:local');
    expect(envVal('JELLYFIN_TAG')).toBe('1.1');
    expect(calls()).toMatch(/tag evsiu-cinema:local evsiu-cinema:prev/);
    expect(calls()).toMatch(/compose build app/);
    expect(statusJson()).toMatchObject({ current: 'v1.1.0', latest: 'v1.1.0', last: { ok: true, to: 'v1.1.0' } });
  });

  it('with a key: downloads the signed image (no build), logs in with the key without putting it on a command line', async () => {
    const out = await run('now', { GITHUB_TOKEN: KEY });
    expect(out).toMatch(/now on v1\.1\.0/);
    expect(envVal('EVSIU_IMAGE')).toBe(`ghcr.io/${REPO}@sha256:feedface`);
    expect(calls()).not.toMatch(/compose build/);
    expect(calls()).toMatch(/login ghcr\.io/);
    expect(calls()).not.toContain(KEY);
    expect(readFileSync(join(box.fake, 'login-secret'), 'utf8')).toBe(KEY);
    // cosign's image runs as non-root and the login sits in a root-owned mode-700 folder: it must run as root to read it
    expect(calls()).toMatch(/^run --rm -u 0:0 -v \S+\/config\.json:\/creds\/config\.json:ro/m);
  });

  it('the key typed on Settings › Setup is used without a restart, and wins over the installer one', async () => {
    writeFileSync(join(box.status, 'github-key'), `${KEY}\n`);
    gh.repo = 404; // private: only the key sees it
    const out = await run('now', { GITHUB_TOKEN: 'ghp_old_one_that_is_not_used_anymore_xx' });
    expect(out).toMatch(/now on v1\.1\.0/);
    expect(readFileSync(join(box.fake, 'login-secret'), 'utf8')).toBe(KEY);
  });

  // Dec 2026: a friend's key read the repository but the app image wasn't shared with it, and every update stopped
  // here with "GitHub key refused" (no "Update available" on Settings either). The release's own files are enough.
  it('a key the app image is not shared with: builds the release here instead (public or private copy)', async () => {
    fake('pull', 'Error response from daemon: denied: denied');
    const out = await run('now', { GITHUB_TOKEN: KEY });
    expect(out).toMatch(/isn't shared with this GitHub key: building v1\.1\.0 here/);
    expect(out).toMatch(/now on v1\.1\.0/);
    expect(head()).toBe('v1.1.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:local');
    expect(statusJson()).toMatchObject({ current: 'v1.1.0', last: { ok: true } });
    box = makeBox();
    fake('pull', 'Error response from daemon: unauthorized');
    gh.repo = 404; // private: only the key sees the release and its files
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/now on v1\.1\.0/);
    expect(calls()).toMatch(/compose build app/);
  });

  it('a key GitHub refuses on a public copy: updates without it (a stale key never hides a release)', async () => {
    gh.keyRefused = true;
    fake('pull', 'Error response from daemon: unauthorized');
    const out = await run('now', { GITHUB_TOKEN: KEY });
    expect(out).toMatch(/refused the key, but this copy is public/);
    expect(out).toMatch(/now on v1\.1\.0/);
    expect(statusJson()).toMatchObject({ current: 'v1.1.0', last: { ok: true } });
  });

  it('a key GitHub refuses on a private copy (expired, left the repo): Settings › Setup says to make a new one', async () => {
    gh.keyRefused = true;
    gh.repo = 404;
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/GitHub refused the key/);
    expect(statusJson().last).toMatchObject({ ok: false, detail: 'GitHub key refused: make a new one (SELF-HOSTING.md)' });
    expect(head()).toBe('v1.0.0');
  });

  it('the copy went private and there is no key: "Updates need your GitHub key", and it clears once a key works', async () => {
    gh.repo = 404;
    expect(await run('now')).toMatch(/private now/);
    expect(statusJson().last).toMatchObject({ ok: false, detail: 'Updates need your GitHub key (SELF-HOSTING.md)' });
    writeFileSync(join(box.status, 'github-key'), KEY);
    expect(await run('now')).toMatch(/now on v1\.1\.0/);
    expect(statusJson().last).toMatchObject({ ok: true });
  });

  it('GitHub limiting requests, or unreachable: waits quietly, no false alarm on Settings', async () => {
    gh.repo = 403;
    expect(await run('now')).toMatch(/limiting requests/);
    expect(existsSync(join(box.status, 'last.json'))).toBe(false);
    gh = { latest: 'v1.1.0', repo: 200, down: true };
    expect(await run('now')).toMatch(/can't be reached/);
    expect(existsSync(join(box.status, 'last.json'))).toBe(false);
    expect(head()).toBe('v1.0.0');
  });

  // 19 Dec (CI): Update now right after an update started an install while the helper replaced the updater, which cut the
  // install off half way and left the app stopped
  it('while the helper is bringing the updater up to date: starts nothing, the next look installs', async () => {
    fake('helper', '1');
    expect(await run('now')).toMatch(/being brought up to date/);
    expect(head()).toBe('v1.0.0');
    expect(calls()).not.toMatch(/pull/);
    rmSync(join(box.fake, 'helper'));
    expect(await run('now')).toMatch(/now on v1\.1\.0/);
  });

  it('release published, image not built yet: tries again later, no failure', async () => {
    fake('pull', 'Error response from daemon: manifest unknown');
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/not published yet/);
    expect(head()).toBe('v1.0.0');
    expect(existsSync(join(box.status, 'last.json'))).toBe(false);
  });

  it('full disk: says to free space, nothing changed', async () => {
    fake('pull', 'failed to register layer: write /var/lib/docker/x: no space left on device');
    await run('now', { GITHUB_TOKEN: KEY });
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(statusJson().last?.detail).toMatch(/free disk/);
  });

  it('connection dropped during the download: nothing changed, the next look tries again', async () => {
    fake('pull', 'error pulling image configuration: read tcp 10.0.0.2:443: connection reset by peer');
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/trying again later/);
    expect(head()).toBe('v1.0.0');
    expect(existsSync(join(box.status, 'last.json'))).toBe(false);
  });

  it('GitHub unreachable while fetching the release files: nothing changed', async () => {
    rmSync(box.origin, { recursive: true });
    await run('now', { GITHUB_TOKEN: KEY });
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:local');
    expect(statusJson().last?.detail).toMatch(/couldn't download the update/);
  });

  it('a failed build (no key): back on the old files and build, with the reason on Settings', async () => {
    fake('pull', 'unauthorized');
    fake('build', '1');
    await run('now');
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:prev');
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(statusJson().last?.detail).toMatch(/couldn't build the update/);
  });

  it('a signature that does not check out: never installed', async () => {
    fake('verify', '1');
    fake('verify-err', 'Error: no matching signatures: none of the expected identities matched what was in the certificate\nmain.go:69: error during command execution\n');
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/signature check FAILED/);
    expect(head()).toBe('v1.0.0');
    expect(statusJson().last?.detail).toBe('signature check failed');
    expect(resultJson()).toMatchObject({ state: 'failed', code: 'signature', to: 'v1.1.0' });
  });

  it('a signature check that could not be made: never installed either, and the page gets the reason', async () => {
    fake('verify', '1');
    fake('verify-err', 'Error: loading config file: open /creds/config.json: permission denied\n');
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/signature check FAILED/);
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(resultJson()).toMatchObject({ state: 'failed', code: 'check', from: 'v1.0.0', to: 'v1.1.0' });
    expect(readFileSync(join(box.status, 'update.log'), 'utf8')).toMatch(/open \/creds\/config\.json: permission denied\n.*signature check FAILED/);
  });

  it('the new version does not turn healthy: everything goes back by itself (files, image, version, service tags)', async () => {
    fake('bad-image', `ghcr.io/${REPO}@sha256:feedface`);
    const out = await run('now', { GITHUB_TOKEN: KEY });
    expect(out).toMatch(/did not turn healthy: rolling back/);
    expect(out).toMatch(/back on v1\.0\.0/);
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:local');
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(envVal('JELLYFIN_TAG')).toBe('1.0');
    expect(statusJson().last?.detail).toBe('rolled back: not healthy');
  });

  it('installed from a commit after the newest release: that release (same or older) never replaces it', async () => {
    writeFileSync(join(box.home, '.env'), envFile().replace(/^EVSIU_VERSION=.*\n/m, ''));
    git(box.bundle, '-c', 'advice.detachedHead=false', 'checkout', '-q', 'v1.1.0');
    writeFileSync(join(box.bundle, 'NEWER'), 'x');
    git(box.bundle, 'add', 'NEWER');
    git(box.bundle, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'after v1.1.0');
    const at = git(box.bundle, 'rev-parse', 'HEAD');
    gh.latest = 'v1.1.0';
    await run('now');
    expect(git(box.bundle, 'rev-parse', 'HEAD')).toBe(at);
    expect(calls()).not.toMatch(/pull|build/);
    expect(statusJson()).toMatchObject({ current: 'v1.1.0', latest: 'v1.1.0' });
  });

  it('already on the newest: nothing to do', async () => {
    gh.latest = 'v1.0.0';
    await run('now');
    expect(calls()).not.toMatch(/pull/);
    expect(statusJson()).toMatchObject({ current: 'v1.0.0', latest: 'v1.0.0' });
  });
});

describe.skipIf(!hasWget)('updater.sh: the automatic run', () => {
  it('in the middle of a first install from a commit (no version noted, no tag in the checkout): the newest release is not put over it', async () => {
    writeFileSync(join(box.home, '.env'), envFile().replace(/^EVSIU_VERSION=.*\n/m, ''));
    git(box.bundle, 'tag', '-d', 'v1.0.0', 'v1.1.0');
    const at = git(box.bundle, 'rev-parse', 'HEAD');
    const now = { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(0) };
    expect(await run('check', now)).toMatch(/doesn't say which version it is yet/);
    expect(calls()).not.toMatch(/pull/);
    // up, and as new as the newest release
    runs('1.1.0');
    await run('check', now);
    expect(git(box.bundle, 'rev-parse', 'HEAD')).toBe(at);
    expect(statusJson()).toMatchObject({ current: 'v1.1.0', latest: 'v1.1.0' });
    // Update now still goes ahead when nothing says the version
    rmSync(join(box.fake, 'healthz'));
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/now on v1\.1\.0/);
  });

  it('outside the install window: only notes the new release (Settings shows "available")', async () => {
    await run('check', { GITHUB_TOKEN: KEY });
    expect(head()).toBe('v1.0.0');
    expect(statusJson()).toMatchObject({ current: 'v1.0.0', latest: 'v1.1.0' });
  });

  it('in the install window (4 AM by default) with nobody watching: installs', async () => {
    expect(await run('check', { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(0) })).toMatch(/now on v1\.1\.0/);
  });

  it('still in the window a few hours later (a film ran past 4): installs then', async () => {
    expect(await run('check', { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(21) })).toMatch(/now on v1\.1\.0/);
  });

  it('someone is watching: waits, and installs on a later look once they stop', async () => {
    fake('logs', '{"req":{"method":"GET","url":"/api/stream/abc/master.m3u8"}}\n');
    expect(await run('check', { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(0) })).toMatch(/someone is watching/);
    expect(head()).toBe('v1.0.0');
    fake('logs', '');
    expect(await run('check', { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(0) })).toMatch(/now on v1\.1\.0/);
  });

  it('automatic updates off: never installs by itself', async () => {
    writeFileSync(join(box.status, 'auto'), 'off\n');
    expect(await run('check', { GITHUB_TOKEN: KEY, UPDATE_HOUR: hourFromNow(0) })).toMatch(/automatic updates are off/);
    expect(head()).toBe('v1.0.0');
  });

  it('a finished update marks its services connected, so the new updater has nothing left to do', async () => {
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/now on v1\.1\.0/);
    expect(readFileSync(join(box.status, 'setup-done'), 'utf8').trim()).toBe('v1.1.0');
  });
  it('"Update now" installs even while the switch is off', async () => {
    writeFileSync(join(box.status, 'auto'), 'off\n');
    expect(await run('now', { GITHUB_TOKEN: KEY })).toMatch(/now on v1\.1\.0/);
  });
});

describe.skipIf(!hasWget)('updater.sh: the running loop', () => {
  it('Update now pressed while an update was already on its way: once that one is in, the page keeps "updated"', async () => {
    writeFileSync(join(box.home, '.env'), envFile().replace('EVSIU_VERSION=v1.0.0', 'EVSIU_VERSION=v1.1.0'));
    writeFileSync(join(box.status, 'now'), '1\n');
    utimesSync(join(box.status, 'now'), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    writeFileSync(join(box.status, 'result.json'), JSON.stringify({ at: 5, state: 'updated', code: '', from: 'v1.0.0', to: 'v1.1.0' }));
    const p = spawn('sh', [join(box.home, 'updater.sh')], { cwd: box.home, env: env({ TICK_S: '0.2', UPDATE_EVERY_H: '1000' }) });
    let out = '';
    p.stdout.on('data', (b) => (out += String(b)));
    const until = async (re: RegExp) => {
      for (const t0 = Date.now(); !re.test(out) && Date.now() - t0 < 20_000; ) await new Promise((r) => setTimeout(r, 100));
      return out;
    };
    try {
      expect(await until(/already in/)).toMatch(/the update asked for is already in/);
      expect(existsSync(join(box.status, 'now'))).toBe(false);
      expect(resultJson()).toMatchObject({ state: 'updated', from: 'v1.0.0', to: 'v1.1.0' });
      // pressed after it: looked for again, as ever
      writeFileSync(join(box.status, 'now'), '2\n');
      expect(await until(/nothing newer/)).toMatch(/update requested on Settings > Software update/);
      expect(resultJson()).toMatchObject({ state: 'current' });
    } finally {
      p.kill('SIGKILL');
    }
  });

  it('picks up "Update now" from Settings › Setup, then reloads itself from the updated script', async () => {
    const p = spawn('sh', [join(box.home, 'updater.sh')], { cwd: box.home, env: env({ GITHUB_TOKEN: KEY, TICK_S: '0.2', UPDATE_EVERY_H: '1000' }) });
    let out = '';
    p.stdout.on('data', (b) => (out += String(b)));
    p.stderr.on('data', (b) => (out += String(b)));
    try {
      await new Promise((r) => setTimeout(r, 1500));
      // the loop's first look happens at start (last=0): nothing installed outside the window
      expect(head()).toBe('v1.0.0');
      writeFileSync(join(box.status, 'now'), `${Date.now()}\n`);
      const until = async (re: RegExp, ms = 20_000) => {
        const t0 = Date.now();
        while (!re.test(out) && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 100));
        return out;
      };
      expect(await until(/now on v1\.1\.0/)).toMatch(/update requested on Settings > Software update/);
      expect(existsSync(join(box.status, 'now'))).toBe(false);
      // a release changes updater.sh: the running loop restarts from the new copy
      appendFileSync(join(box.home, 'updater.sh'), '\n# changed by a release\n');
      expect(await until(/updater changed: restarting it/)).toMatch(/updater changed: restarting it/);
    } finally {
      p.kill('SIGKILL');
    }
  }, 40_000);
});

describe.skipIf(!hasWget)('updater.sh: an update cut off half way (a power cut, Docker restarting)', () => {
  const marker = () => join(box.status, 'installing');
  /** the note a cut-off install leaves behind, with the install as far as `phase` */
  const cutOff = (phase: string, tries = 0) => {
    const prev = git(box.bundle, 'rev-parse', 'HEAD');
    git(box.bundle, 'fetch', '-q', '--tags', 'origin');
    git(box.bundle, 'checkout', '-q', 'v1.1.0');
    writeFileSync(join(box.status, 'previous'), `${prev} evsiu-cinema:prev v1.0.0\n`);
    writeFileSync(join(box.status, 'previous-tags'), 'JELLYFIN_TAG=1.0\n');
    writeFileSync(marker(), `phase=${phase}\ntries=${tries}\npid=999999\ntag=v1.1.0\ncur=v1.0.0\nref=evsiu-cinema:local\nprev_ref=${prev}\nprev_img=evsiu-cinema:prev\n`);
  };
  const setVersion = (v: string) => writeFileSync(join(box.home, '.env'), envFile().replace(/^EVSIU_VERSION=.*$/m, `EVSIU_VERSION=${v}`));

  it('while switching over: finishes it, outside the install window too, though .env already names the new version', async () => {
    cutOff('switch');
    setVersion('v1.1.0');
    expect(await run('check')).toMatch(/was cut off: finishing it[\s\S]*now on v1\.1\.0/);
    expect(calls()).toMatch(/compose up -d --remove-orphans app/);
    expect(envVal('JELLYFIN_TAG')).toBe('1.1');
    expect(statusJson().last).toMatchObject({ ok: true, to: 'v1.1.0' });
    expect(existsSync(marker())).toBe(false);
  });
  it('the half-made container is dropped while the real one is still there', async () => {
    cutOff('switch');
    fake('half', '01bd46e2c54a_evsiu-cinema\n5a7e0c11d2f3_jellyfin\nfriend_evsiu-notes\n');
    await run('check');
    expect(calls()).toMatch(/^rm 01bd46e2c54a_evsiu-cinema$/m);
    expect(calls()).toMatch(/^rm 5a7e0c11d2f3_jellyfin$/m);
    expect(calls()).not.toMatch(/friend_evsiu-notes/);
  });
  it('cut off a fourth time: goes back to the version before', async () => {
    cutOff('switch', 3);
    setVersion('v1.1.0');
    expect(await run('check')).toMatch(/again and again: rolling back/);
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:prev');
    expect(head()).toBe('v1.0.0');
    expect(statusJson().last).toMatchObject({ ok: false, detail: 'rolled back: the update kept being cut off' });
    expect(existsSync(marker())).toBe(false);
  });
  it('while going back: finishes going back', async () => {
    cutOff('rollback');
    setVersion('v1.1.0');
    expect(await run('check')).toMatch(/going back to v1\.0\.0 was cut off/);
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(existsSync(marker())).toBe(false);
  });
  it('while getting the release: files and image name go back, nothing running is touched', async () => {
    cutOff('prepare');
    expect(await run('check')).toMatch(/starting over/);
    expect(head()).toBe('v1.0.0');
    expect(envVal('EVSIU_IMAGE')).toBe('evsiu-cinema:prev');
    expect(calls()).not.toMatch(/compose up/);
    expect(existsSync(marker())).toBe(false);
  });
  it('leaves it alone while the helper is replacing the updater', async () => {
    cutOff('switch');
    fake('helper', '');
    await run('check');
    expect(calls()).not.toMatch(/compose up/);
    expect(existsSync(marker())).toBe(true);
  });
  it('a finished, failed or rolled-back update leaves no note', async () => {
    await run('now');
    expect(existsSync(marker())).toBe(false);
    git(box.bundle, 'checkout', '-q', 'v1.0.0');
    setVersion('v1.0.0');
    fake('pull', 'denied');
    fake('build', '1');
    expect(await run('now')).toMatch(/the build failed/);
    expect(existsSync(marker())).toBe(false);
  });
});

describe('updater.sh: what the progress bar measures', () => {
  // the three measuring helpers alone, run by sh on logs shaped like the real ones
  const helpers = () => {
    const src = readFileSync(SCRIPT, 'utf8');
    const fn = (name: string) => src.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0] ?? src.match(new RegExp(`^${name}\\(\\).*$`, 'm'))![0];
    return ['pull_frac', 'build_frac', 'setup_frac'].map(fn).join('\n');
  };
  const measure = (fnName: string, log: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'evsiu-frac-'));
    try {
      writeFileSync(join(dir, 'h.sh'), helpers());
      writeFileSync(join(dir, 'log'), log);
      return execFileSync('sh', ['-c', `. "${dir}/h.sh"; ${fnName} "${dir}/log"`]).toString().trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  it('a pull: layers pulled or already here, of all its layers (the tag and digest lines are not layers)', () => {
    const log = ['0.18.5: Pulling from evsiu/evsiu-cinema', 'a1b2c3d4e5f6: Already exists', 'b1b2c3d4e5f6: Pulling fs layer', 'c1b2c3d4e5f6: Pulling fs layer', 'd1b2c3d4e5f6: Waiting', 'b1b2c3d4e5f6: Download complete', 'b1b2c3d4e5f6: Pull complete', 'Digest: sha256:abc'].join('\n');
    expect(measure('pull_frac', log)).toBe('0.500');
    expect(measure('pull_frac', 'nothing yet')).toBe('');
  });
  it('a build: finished or cached steps of every stage seen (internal steps are not counted)', () => {
    const log = ['#1 [app internal] load build definition', '#1 DONE 0.0s', '#5 [app deps 1/4] FROM node', '#5 DONE 0.1s', '#6 [app deps 2/4] WORKDIR /app', '#6 CACHED', '#8 [app deps 4/4] RUN npm ci', '#8 12.3 added 400 packages', '#9 [ 1/2] FROM x'].join('\n');
    expect(measure('build_frac', log)).toBe('0.333');
  });
  it('setup: its last "progress k/n" line', () => {
    expect(measure('setup_frac', 'x\nprogress 0/9\n  jellyfin up to date\nprogress 3/9\n')).toBe('0.333');
    expect(measure('setup_frac', 'no lines')).toBe('');
  });
});

// 29 Dec 2026: "Update now" said it would restart, then nothing, on every press. A file changed by hand made git refuse the new
// release; that went unnoticed, the old files were built again and noted as the new version, and from then on nothing was newer.
describe.skipIf(!hasWget)('updater.sh: files changed by hand', () => {
  const example = () => join(box.bundle, 'deploy/.env.example');
  it('a change to a file the release changes too: the release goes in, the change is kept aside', async () => {
    writeFileSync(example(), 'JELLYFIN_TAG=1.0-mine\n');
    const at = git(box.bundle, 'rev-parse', '--short', 'HEAD');
    const out = await run('now');
    expect(out).toMatch(/files changed by hand: deploy\/\.env\.example/);
    expect(out).toMatch(/don't fit v1\.1\.0: left out/);
    expect(head()).toBe('v1.1.0');
    expect(readFileSync(example(), 'utf8')).toBe('JELLYFIN_TAG=1.1\n');
    expect(readFileSync(join(box.status, `hand-edits-${at}.patch`), 'utf8')).toContain('+JELLYFIN_TAG=1.0-mine');
    expect(resultJson()).toMatchObject({ state: 'updated', from: 'v1.0.0', to: 'v1.1.0' });
  });
  it('a change elsewhere stays in place', async () => {
    writeFileSync(join(box.home, 'updater.sh'), `${readFileSync(join(box.home, 'updater.sh'), 'utf8')}# mine\n`);
    expect(await run('now')).toMatch(/now on v1\.1\.0/);
    expect(head()).toBe('v1.1.0');
    expect(readFileSync(join(box.home, 'updater.sh'), 'utf8')).toMatch(/# mine\n$/);
  });
  it('the update fails after that: the change is back where it was', async () => {
    writeFileSync(example(), 'JELLYFIN_TAG=1.0-mine\n');
    fake('pull', 'unauthorized');
    fake('build', '1');
    await run('now');
    expect(head()).toBe('v1.0.0');
    expect(readFileSync(example(), 'utf8')).toBe('JELLYFIN_TAG=1.0-mine\n');
    expect(resultJson()).toMatchObject({ state: 'failed', code: 'build', to: 'v1.1.0' });
  });
  it("the files can't be put in place at all: nothing is built or switched, and it says so", async () => {
    // git's own lock held by something that keeps coming back is the same: here the tag has a file where a folder of ours can't go
    writeFileSync(example(), 'JELLYFIN_TAG=1.0-mine\n');
    const real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
    writeFileSync(join(box.fake, 'bin/git'), `#!/bin/sh\ncase "$*" in *"checkout -q"*v1.1.0) echo "error: unable to create file" >&2; exit 1 ;; esac\nexec ${real} "$@"\n`);
    chmodSync(join(box.fake, 'bin/git'), 0o755);
    expect(await run('now')).toMatch(/couldn't put the files of v1\.1\.0 in place/);
    expect(calls()).not.toMatch(/compose build|compose up/);
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
    expect(resultJson()).toMatchObject({ state: 'failed', code: 'files' });
  });
  it('an install the old bug left behind (.env says new, the app is old) updates for real', async () => {
    writeFileSync(join(box.home, '.env'), envFile().replace('EVSIU_VERSION=v1.0.0', 'EVSIU_VERSION=v1.1.0'));
    runs('1.0.0');
    const out = await run('now');
    expect(out).toMatch(/noted as v1\.1\.0, but the app is still v1\.0\.0/);
    expect(out).toMatch(/installing v1\.1\.0 \(from v1\.0\.0\)/);
    // the fake app still answers 1.0.0 after the switch: that is never called installed
    expect(out).toMatch(/the app that started is v1\.0\.0, not v1\.1\.0: rolling back/);
    expect(resultJson()).toMatchObject({ state: 'failed', code: 'wrong-version', from: 'v1.0.0', to: 'v1.1.0' });
    expect(envVal('EVSIU_VERSION')).toBe('v1.0.0');
  });
});

describe.skipIf(!hasWget)('updater.sh: every update someone asked for says how it ended', () => {
  it.each([
    ['nothing newer', () => (gh.latest = 'v1.0.0'), { state: 'current', to: 'v1.0.0' }],
    ['release out, image not there yet', () => fake('pull', 'manifest unknown'), { state: 'later', code: 'not-ready' }],
    ['the download dropped', () => fake('pull', 'connection reset by peer'), { state: 'later', code: 'download' }],
    ['a full disk', () => fake('pull', 'no space left on device'), { state: 'failed', code: 'disk' }],
    ['GitHub busy', () => (gh.repo = 403), { state: 'later', code: 'busy' }],
    ['GitHub unreachable', () => (gh.down = true), { state: 'later', code: 'offline' }],
    ['private, no key', () => (gh.repo = 404), { state: 'failed', code: 'key-needed' }],
    ['did not start', () => fake('bad-image', `ghcr.io/${REPO}@sha256:feedface`), { state: 'failed', code: 'unhealthy' }],
    ['installed', () => runs('1.1.0'), { state: 'updated', to: 'v1.1.0' }],
  ])('%s', async (_n, arrange, want) => {
    arrange();
    await run('now');
    expect(resultJson()).toMatchObject(want);
    expect(readFileSync(join(box.status, 'update.log'), 'utf8').length).toBeGreaterThan(10);
    expect(existsSync(join(box.status, 'progress-update.json'))).toBe(false);
  });
  it('a look of its own that finds nothing leaves the last result alone', async () => {
    await run('check');
    expect(existsSync(join(box.status, 'result.json'))).toBe(false);
  });
});
