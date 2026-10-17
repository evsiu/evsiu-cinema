// The bundle's static validators as tests: compose (schema + docker compose config + house rules) and shellcheck.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const deploy = resolve(__dirname, '../..');

function has(cmd: string, args: string[]): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe('compose.yml', async () => {
  const { run } = (await import(resolve(__dirname, '../scripts/validate-compose.mjs'))) as { run: () => any };
  const r = run();
  it('validates against the official compose-spec JSON schema', () => {
    expect(r.schemaErrors).toEqual([]);
    expect(r.interpolationErrors).toEqual([]);
  });
  it('follows the house rules (pinned tags, limits, healthchecks, log rotation, mount ordering)', () => {
    expect(r.rules).toEqual([]);
    expect(r.services).toBeGreaterThanOrEqual(22);
  });
  it.runIf(has('docker', ['compose', 'version']))('resolves with `docker compose config` for every profile set', () => {
    for (const c of r.cli) expect(c.ok, `${c.profiles}: ${c.error ?? ''}`).toBe(true);
    const direct = r.cli[0].model;
    expect(direct.services.qbittorrent.network_mode).toBe('service:gluetun');
    expect(direct.services.jellyfin.depends_on.rclone.condition).toBe('service_healthy');
    expect(direct.services.rclone.depends_on.nzbdav.required).toBe(false);
    expect(Object.keys(direct.services)).not.toContain('nzbdav-vpn');
    expect(Object.keys(r.cli[1].model.services)).toContain('nzbdav-vpn');
  });
  it.runIf(has('docker', ['compose', 'version']))('the raw .env.example parses the same in docker compose (inline comments, spaces)', () => {
    expect(r.rawEnv.problems).toEqual([]);
    expect(r.rawEnv.ok).toBe(true);
  });
});

describe('shell scripts', () => {
  const scripts = readdirSync(join(deploy, 'proxmox')).filter((f) => f.endsWith('.sh')).map((f) => join(deploy, 'proxmox', f)).concat(join(deploy, 'check-tags.sh'), join(deploy, 'seed.sh'));
  it.runIf(has('shellcheck', ['--version']))('pass shellcheck (all severities)', () => {
    const out = (() => {
      try {
        // + the round-8 ops scripts (no --dry-run: they are tested with a stub docker in ops-scripts.test.ts)
        return execFileSync('shellcheck', ['-x', '-S', 'style', ...scripts, join(deploy, 'app-update.sh'), join(deploy, 'ledger-restore.sh'), join(deploy, 'watchdog/watchdog.sh')], { encoding: 'utf8' });
      } catch (e) {
        return String((e as { stdout?: string }).stdout ?? e);
      }
    })();
    expect(out).toBe('');
    expect(scripts.length).toBeGreaterThanOrEqual(6);
  });
  it('lib.sh helpers are idempotent: a second run of write_file / ensure_line changes nothing', () => {
    const dir = execFileSync('mktemp', ['-d'], { encoding: 'utf8' }).trim();
    const script = `set -euo pipefail; . ${join(deploy, 'proxmox/lib.sh')}
      step() { write_file ${dir}/etc/x.conf 0644 <<'EOF2' || true
a=1
EOF2
        ensure_line ${dir}/fstab "nas:/media /mnt/m nfs4 noauto 0 0" || true; }
      step; first=$CHANGES; CHANGES=0; step; echo "$first $CHANGES"`;
    const out = execFileSync('bash', ['-c', script], { encoding: 'utf8' }).trim().split('\n').pop();
    expect(out).toBe('2 0');
  });
  it('the dry runs complete and change nothing on a non-Proxmox box', () => {
    for (const s of ['proxmox/host-tuning.sh', 'proxmox/create-lxc.sh']) {
      const out = execFileSync('bash', [join(deploy, s), '--dry-run'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      expect(out).toMatch(/dry run, nothing written/);
    }
  });
  it('support --dry-run and document it in --help', () => {
    for (const s of scripts.filter((x) => !x.endsWith('lib.sh'))) {
      const out = execFileSync('bash', [s, '--help'], { encoding: 'utf8' });
      expect(out, s).toMatch(/--dry-run/);
    }
  });
});
