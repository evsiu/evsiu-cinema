// deploy/home/install.sh: what a friend types is kept exactly, whatever characters it holds, by everyone who reads .env
// (the installer, the updater, the setup tool; docker compose is checked in tests/install-e2e), and a run in the wrong place
// says what to do instead of failing on a stray command.
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv, loadEnv, setAndPersist } from '../../deploy/setup/src/env.js';

const INSTALL = resolve(__dirname, '../../deploy/home/install.sh');
const UPDATER = resolve(__dirname, '../../deploy/home/updater.sh');
const dir = () => mkdtempSync(join(tmpdir(), 'install-sh-'));
/** the named functions of a script, on their own (each ends at the first line that is just "}" or on its own line) */
function fns(file: string, names: string[]): string {
  const text = readFileSync(file, 'utf8');
  return names.map((n) => new RegExp(`^${n}\\(\\) \\{(?:.*\\}$|[\\s\\S]*?^\\}$)`, 'm').exec(text)?.[0] ?? `echo "no ${n}" >&2; exit 9`).join('\n');
}
const PASSWORDS = ['plain123', 'pa$word', '$HOME', '${X', 'a$$b', 'a #b', "it's", "'start", 'end"', '"both"', "'both'", 'back\\slash', 'a`b', 'a|b&c', "mix$'\"# \\n", 'p=q=r', '#lead'];

describe('.env keeps a password as typed', () => {
  for (const pw of PASSWORDS) {
    it(JSON.stringify(pw), () => {
      const env = join(dir(), '.env');
      writeFileSync(env, 'A=1\nUSENET_PASS=\nB=2\n');
      const sh = fns(INSTALL, ['envq', 'envget', 'envset']);
      const back = execFileSync('bash', ['-c', `set -euo pipefail\nENVF=$1\n${sh}\nenvset USENET_PASS "$2"\nenvget USENET_PASS`, 'x', env, pw], { encoding: 'utf8' });
      expect(back, 'the installer').toBe(pw);
      expect(parseEnv(readFileSync(env, 'utf8')).get('USENET_PASS'), 'the setup tool').toBe(pw);
      expect(parseEnv(readFileSync(env, 'utf8')).get('B')).toBe('2');
      const up = fns(UPDATER, ['envget', 'envput']);
      const viaUpdater = execFileSync('sh', ['-c', `ENVF=$1\n${up}\nenvget USENET_PASS\necho\nenvput USENET_PASS "$2"\nenvget USENET_PASS`, 'x', env, pw], { encoding: 'utf8' });
      expect(viaUpdater, 'the updater').toBe(`${pw}\n\n${pw}\n`);
      expect(parseEnv(readFileSync(env, 'utf8')).get('USENET_PASS'), 'written by the updater').toBe(pw);
      const e = loadEnv(env, {});
      setAndPersist(e, 'USENET_PASS', pw);
      expect(execFileSync('bash', ['-c', `ENVF=$1\n${sh}\nenvget USENET_PASS`, 'x', env], { encoding: 'utf8' }), 'written by the setup tool').toBe(pw);
    });
  }
});

describe('the Usenet login check', () => {
  // openssl ends with an error once the answer is read: that must not stop the installer without a word
  const check = (answer: string) => {
    const d = dir();
    writeFileSync(join(d, 'openssl'), `#!/bin/sh\nprintf '200 hi\\r\\n381 more\\r\\n${answer}\\r\\n'\nexit 1\n`);
    writeFileSync(join(d, 'timeout'), '#!/bin/sh\nshift\n[ "$1" = bash ] && exit 0\nexec "$@"\n');
    for (const f of ['openssl', 'timeout']) chmodSync(join(d, f), 0o755);
    writeFileSync(join(d, '.env'), 'USENET_HOST=news.test\nUSENET_USER=u\nUSENET_PASS=p\n');
    const sh = fns(INSTALL, ['envget', 'check_answers']);
    const stubs = 'ok() { echo "ok $*"; }; warn() { echo "warn $*"; }; die() { echo "die $*"; exit 1; }; free_gb() { echo 500; }';
    return spawnSync('bash', ['-c', `set -euo pipefail\nENVF=$1/.env DATA=$1\n${stubs}\n${sh}\ncheck_answers\necho went on`, 'x', d], { encoding: 'utf8', env: { ...process.env, PATH: `${d}:${process.env.PATH}` } }).stdout;
  };
  it('a right password: goes on', () => expect(check('281 ok')).toMatch(/ok Usenet provider: signed in[\s\S]*went on/));
  it('a wrong one: says so', () => expect(check('481 no')).toMatch(/die Your Usenet provider refused/));
});

describe('downloading the services', () => {
  // a registry that refuses a busy moment ("toomanyrequests") stopped a real install (25 Dec): ask again
  const pull = (refusals: number, buildable = true, perService = 0) => {
    const d = dir();
    writeFileSync(join(d, 'calls'), '');
    writeFileSync(join(d, 'docker'), `#!/bin/sh
case "$*" in *--help*) echo "${buildable ? '--ignore-buildable' : '--quiet'}"; exit 0 ;; *"config --services"*) printf 'radarr\\nsonarr\\n'; exit 0 ;; esac
s=all; for a in "$@"; do case $a in radarr|sonarr) s=$a ;; esac; done
echo $s >> ${d}/calls
n=$(grep -c "^$s$" ${d}/calls)
case $s in all) [ $n -gt ${refusals} ] ;; sonarr) [ $n -gt ${perService} ] ;; esac
`);
    writeFileSync(join(d, 'sleep'), '#!/bin/sh\n');
    for (const f of ['docker', 'sleep']) chmodSync(join(d, f), 0o755);
    const r = spawnSync('bash', ['-c', `set -euo pipefail\nENVF=$1/.env\n${fns(INSTALL, ['dc', 'download'])}\ndownload && echo all here || echo gave up`, 'x', d], { encoding: 'utf8', env: { ...process.env, PATH: `${d}:${process.env.PATH}` } });
    return { said: r.stdout, asked: readFileSync(join(d, 'calls'), 'utf8').trim().split('\n') };
  };
  it('not refused: asks for all of them at once', () => expect(pull(0)).toEqual({ said: 'all here\n', asked: ['all'] }));
  it('refused: takes them one by one, and asks again only for what is missing', () => {
    const r = pull(99, true, 1);
    expect(r.said).toMatch(/trying again[\s\S]*all here/);
    expect(r.asked).toEqual(['all', 'radarr', 'sonarr', 'sonarr']);
  });
  it('refused every time: gives up, and says so', () => {
    const r = pull(99, true, 99);
    expect(r.said).toContain('gave up');
    expect(r.asked).toEqual(['all', 'radarr', 'sonarr', 'sonarr', 'sonarr', 'sonarr']);
  });
  it('an older compose: asks once', () => expect(pull(99, false)).toEqual({ said: 'all here\n', asked: ['all'] }));
});

describe('run in the wrong place', () => {
  const run = (uname: string) => {
    const bin = dir();
    writeFileSync(join(bin, 'uname'), `#!/bin/sh\necho ${uname}\n`);
    chmodSync(join(bin, 'uname'), 0o755);
    return spawnSync('bash', [], { input: readFileSync(INSTALL), encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  };
  it('a Mac: says it needs Linux', () => {
    const r = run('Darwin');
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('This is a Mac');
  });
  it('Git Bash on Windows: gives the PowerShell line', () => {
    const r = run('MINGW64_NT-10.0-26100');
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/PowerShell[\s\S]*irm https:\/\/\S+install\.ps1 \| iex/);
  });
});
