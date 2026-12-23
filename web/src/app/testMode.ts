// Test mode on this device (shared/testmode.ts): switched on in Settings > About for at most an hour, ends by itself.
// While on, the app asks the server every few seconds for an admin's "open this screen" / "play this title" and does it.
import { commandPath, TEST_MODE_MAX_MIN, type TestCommand } from '../../../shared/testmode';
import type { CinemaSource } from '../../../shared/types';
import { boxModel } from './deviceModel';

/** a remote key or a command line: only the Android TV app can (its output reaches the server as a diagnostics report) */
function onBox(c: TestCommand): void {
  if (c.kind === 'bench') return void import('./bench').then((b) => b.runBench());
  void import('../native/bridge').then((b) => {
    if (c.kind === 'key') b.nativeKey(c.key);
    else if (c.kind === 'shell') b.nativeShell(c.id, c.cmd);
  });
}

const KEY = 'evsiu-test-mode';
const DEVICE_KEY = 'evsiu-test-device';
const POLL_MS = 4000;

type Listener = (until: number | null) => void;
const listeners = new Set<Listener>();
let until: number | null = readUntil();
let timer: ReturnType<typeof setTimeout> | undefined;

function readUntil(): number | null {
  try {
    const v = Number(localStorage.getItem(KEY));
    return v > Date.now() ? v : null;
  } catch { return null; }
}

function set(u: number | null): void {
  until = u && u > Date.now() ? u : null;
  try { if (until) localStorage.setItem(KEY, String(until)); else localStorage.removeItem(KEY); } catch { /* ignore */ }
  for (const l of listeners) l(until);
  // App.tsx loads this module only when test mode is on (or turned on here, in Settings): tell it
  try { window.dispatchEvent(new Event('evsiu-test-mode')); } catch { /* ignore */ }
}

export function deviceId(): string {
  try {
    let d = localStorage.getItem(DEVICE_KEY);
    if (!d || !/^[A-Za-z0-9_-]{8,64}$/.test(d)) {
      d = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(DEVICE_KEY, d);
    }
    return d;
  } catch { return 'unknown-device'; }
}

/** a short name an admin recognises: the TV model from the user agent, else the browser */
export function deviceName(ua: string = navigator.userAgent): string {
  const box = boxModel(ua);
  if (box) return box;
  const android = /Android [\d.]+; ([^;)]+?)(?: Build|\))/.exec(ua);
  if (android) return android[1]!.trim();
  if (/Tizen/.test(ua)) return 'Samsung TV';
  if (/Web0S|webOS/.test(ua)) return 'LG TV';
  if (/iPad|iPhone|Macintosh/.test(ua)) return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : 'Mac';
  return /Firefox/.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : 'Browser';
}

export const testModeUntil = (): number | null => (until && until > Date.now() ? until : null);

export function onTestMode(l: Listener): () => void {
  listeners.add(l);
  return () => void listeners.delete(l);
}

/** runs while test mode is on; `go` opens a path in the app */
export function runTestMode(source: CinemaSource, go: (path: string, cmd: TestCommand) => void): () => void {
  let stopped = false;
  const tick = async () => {
    if (stopped) return;
    if (!testModeUntil()) { if (until) set(null); return; }
    try {
      const r = await source.testModeNext?.(deviceId());
      if (stopped) return;
      if (!r || !r.until) set(null); // the server forgot it (a restart, or it ended): off here too
      else {
        if (r.until !== until) set(r.until);
        if (r.cmd) {
          const path = commandPath(r.cmd);
          if (path) go(path, r.cmd);
          else onBox(r.cmd);
        }
      }
    } catch { /* offline for a moment: try again next turn */ }
    if (!stopped && testModeUntil()) timer = setTimeout(() => void tick(), POLL_MS);
  };
  const restart = () => { clearTimeout(timer); if (testModeUntil()) void tick(); };
  const off = onTestMode(restart);
  restart();
  return () => { stopped = true; clearTimeout(timer); off(); };
}

/** Settings row: on for an hour, or off */
export async function toggleTestMode(source: CinemaSource): Promise<number | null> {
  const on = !testModeUntil();
  if (!source.testModeArm) return null;
  const r = await source.testModeArm(deviceId(), deviceName(), on ? TEST_MODE_MAX_MIN : 0);
  set(on ? r.until : null);
  return testModeUntil();
}
