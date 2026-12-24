#!/usr/bin/env node
// Run a command on a TV box running the Android TV app, or press a remote key in it, while its viewer has test mode on
// (Settings > About > Test mode, at most an hour; shared/testmode.ts). The command runs as the app, the output comes back
// as a "shell" diagnostics report. Admin session only.
//
//   BASE=http://<server>:8473 SESSION=<admin session> node scripts/box-shell.mjs 'getprop | grep -i adb'
//   BASE=... SESSION=... node scripts/box-shell.mjs --key down
//   BASE=... SESSION=... node scripts/box-shell.mjs --probe          (the ADB / developer checks in one go)
//   BASE=... SESSION=... node scripts/box-shell.mjs --bench          (the open page scrolls and measures itself for about two minutes; result: client log "bench")
//   DEVICE=<test mode device id> picks one box when several are in test mode (default: the newest).
const BASE = (process.env.BASE ?? '').replace(/\/$/, '');
const SESSION = process.env.SESSION ?? '';
if (!BASE || !SESSION) {
  console.error('set BASE and SESSION (an admin profile session)');
  process.exit(2);
}
const h = { 'x-evsiu-session': SESSION, 'content-type': 'application/json' };
const api = async (path, init = {}) => {
  const r = await fetch(BASE + path, { ...init, headers: { ...h, ...(init.headers ?? {}) } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path}: ${r.status} ${body.message ?? body.error ?? ''}`);
  return body;
};

// what an ADB-less box can tell its own app about debugging (each line runs even if another fails)
const PROBE = [
  'id', 'getprop ro.product.model', 'getprop ro.build.fingerprint', 'getprop ro.build.type', 'getprop ro.debuggable', 'getprop ro.secure',
  'getprop ro.adb.secure', 'getprop persist.sys.usb.config', 'getprop sys.usb.config', 'getprop service.adb.tcp.port', 'getprop persist.adb.tcp.port',
  'getprop init.svc.adbd', 'getprop | grep -iE "adb|debug|usb|zidoo" | head -60', 'settings get global adb_enabled', 'settings get global development_settings_enabled',
  'settings get global adb_wifi_enabled', 'ls -la /apex | grep -i adbd', 'ls -la /system/bin/adbd /apex/com.android.adbd/bin/adbd 2>&1',
  'cat /proc/net/tcp /proc/net/tcp6 2>/dev/null | awk \'NR>1 && $4=="0A" {print $2}\' | sort -u',
  'pm list packages 2>&1 | grep -iE "zidoo|adb|debug|setting" | head -40', 'ls /sdcard 2>&1 | head', 'uname -a', 'cat /proc/cpuinfo | grep -iE "hardware|model name" | head -3',
].map((c) => `echo "== ${c.replace(/"/g, '\\"')}"; ${c} 2>&1`).join('; ');

async function main() {
  const args = process.argv.slice(2);
  const { devices } = await api('/api/testmode/devices');
  const dev = process.env.DEVICE ? devices.find((d) => d.id === process.env.DEVICE) : [...devices].sort((a, b) => b.until - a.until)[0];
  if (!dev) throw new Error('no device is in test mode: turn it on on the box (Settings > About > Test mode)');
  if (args[0] === '--key') {
    for (const key of args.slice(1)) {
      await api('/api/testmode/send', { method: 'POST', body: JSON.stringify({ device: dev.id, cmd: { kind: 'key', key } }) });
      await new Promise((r) => setTimeout(r, 4500)); // the box asks every 4 s
    }
    console.log(`pressed ${args.slice(1).join(' ')} on ${dev.name}`);
    return;
  }
  if (args[0] === '--bench') {
    await api('/api/testmode/send', { method: 'POST', body: JSON.stringify({ device: dev.id, cmd: { kind: 'bench' } }) });
    console.log(`${dev.name} measures itself now; its "bench" line is in the server log in about two minutes`);
    return;
  }
  const cmd = args[0] === '--probe' ? PROBE : args.join(' ');
  if (!cmd.trim()) throw new Error('give a command, --key <names>, or --probe');
  const id = `c${Date.now().toString(36)}`;
  const since = Date.now() - 1000;
  await api('/api/testmode/send', { method: 'POST', body: JSON.stringify({ device: dev.id, cmd: { kind: 'shell', id, cmd } }) });
  process.stderr.write(`sent to ${dev.name}, waiting for the answer`);
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    process.stderr.write('.');
    const { reports } = await api(`/api/diag?kind=shell&since=${since}&limit=50`);
    const r = reports.find((x) => x.body?.id === id);
    if (!r) continue;
    const b = r.body;
    process.stderr.write(`\n${r.app} ${r.version}: exit ${b.exit ?? '-'}${b.timedOut ? ' (timed out)' : ''}, ${b.ms} ms\n`);
    process.stdout.write(String(b.out ?? '') + '\n');
    return;
  }
  throw new Error('no answer in 60 s (is the app open on the box, and test mode still on?)');
}

main().catch((e) => {
  console.error(`\n${e.message}`);
  process.exit(1);
});
