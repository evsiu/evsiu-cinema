// `evsiu-setup monitors` — the Uptime Kuma monitor list for this stack (Uptime Kuma runs on TrueNAS, next to NPM).
// Uptime Kuma 2.x manages monitors only through its Socket.IO UI protocol (its REST surface is push monitors, badges,
// status pages and /metrics), so the CLI does not create them: it prints the exact list to click in once, from .env
// (LXC_IP, USENET_BACKEND). --json emits the same list for scripting (e.g. with the third-party uptime-kuma-api).
import type { EnvFile } from './env.js';
import { get } from './env.js';
import { backendName } from './backend.js';
import { out } from './log.js';

export interface Monitor {
  name: string;
  type: 'http' | 'keyword' | 'dns' | 'push';
  target: string;
  /** keyword monitors: text that must appear; http: accepted status codes */
  expect?: string;
  intervalSec: number;
  note?: string;
}

export function monitorList(env: EnvFile): Monitor[] {
  const ip = get(env, 'LXC_IP', '192.168.12.91');
  const npm = get(env, 'NPM_IP', '192.168.12.90');
  const http = (name: string, port: number, path: string, expect = '200-299', intervalSec = 60): Monitor => ({ name, type: 'http', target: `http://${ip}:${port}${path}`, expect, intervalSec });
  const usenet: Monitor = backendName(env) === 'altmount' ? http('AltMount', 3000, '/live') : http('NzbDav', 3000, '/health');
  return [
    http('evsiu Cinema (BFF)', 8095, '/healthz', '200-299', 30),
    { name: 'evsiu Cinema via NPM (LAN name, TLS)', type: 'keyword', target: 'https://cinema.evsiu.com/api/config', expect: '"mode":"live"', intervalSec: 60, note: 'also catches an expired NPM certificate' },
    { name: 'Jellyfin', type: 'keyword', target: `http://${ip}:8096/health`, expect: 'Healthy', intervalSec: 60 },
    usenet,
    http('Seerr', 5055, '/api/v1/status'),
    http('Radarr', 7878, '/ping'),
    http('Radarr 4K', 7879, '/ping'),
    http('Sonarr', 8989, '/ping'),
    http('Sonarr 4K', 8990, '/ping'),
    http('Prowlarr', 9696, '/ping'),
    http('Sportarr', 1867, '/ping', '200-299', 120),
    http('Bazarr', 6767, '/api/system/ping', '200-299', 120),
    http('Cleanuparr', 11011, '/health', '200-299', 120),
    http('Maintainerr', 6246, '/', '200-299', 300),
    { ...http('qBittorrent (via Gluetun)', 8080, '/api/v2/app/version', '200-299, 403'), note: '403 = up but not signed in' },
    { name: 'AdGuard answers cinema.evsiu.com with the LAN path', type: 'dns', target: `cinema.evsiu.com @ ${npm}`, expect: npm, intervalSec: 300, note: 'resolver = AdGuard (TrueNAS); record type A' },
    { name: 'watchdog heartbeat', type: 'push', target: 'KUMA_PUSH_WATCHDOG', intervalSec: 120, note: 'Heartbeat Interval 120 s, Retries 2: the media LXC (or the watchdog) is down when it stops' },
    { name: 'ledger backup fresh', type: 'push', target: 'KUMA_PUSH_BACKUP', intervalSec: 600, note: 'the watchdog pushes only while the newest nightly backup is < BACKUP_MAX_AGE_H old' },
  ];
}

export function monitorsMain(env: EnvFile, argv: string[]): number {
  const list = monitorList(env);
  if (argv.includes('--json')) {
    out(JSON.stringify(list, null, 2));
    return 0;
  }
  out('Uptime Kuma → Add New Monitor, one per line (Notifications: the ntfy notification, RUNBOOK §11):');
  for (const m of list) {
    const what = m.type === 'push' ? `Push → copy its URL into .env ${m.target}` : `${m.type.toUpperCase().padEnd(7)} ${m.target}`;
    out(`  ${m.name.padEnd(48)} ${what}${m.expect ? `   expect ${m.expect}` : ''}   every ${m.intervalSec}s${m.note ? `   (${m.note})` : ''}`);
  }
  return 0;
}
