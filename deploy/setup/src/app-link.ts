// Radarr and Sonarr test a connection while they save it, and refuse one that doesn't answer (forceSave only skips warnings). On a new
// install the app can't run before setup has made its Jellyfin key, and after an update it only knows a new webhook token once it was
// started again. So setup asks the app first: until it answers, Radarr and Sonarr talk to AltMount directly, which works too, and the file
// below tells install.sh and updater.sh to run setup for them once more when the app is up.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { note, type Ctx } from './framework.js';

async function answers(url: string, init: RequestInit): Promise<boolean> {
  try {
    return (await fetch(url, { ...init, signal: AbortSignal.timeout(8000) })).ok;
  } catch {
    return false;
  }
}

/** NZBs can go through the app: it passes the SABnzbd calls on to AltMount */
export const appPassesNzbs = (ctx: Ctx, altmountKey: string): Promise<boolean> =>
  answers(`${ctx.desired.evsiu.url}/api/hooks/sab/api?${new URLSearchParams({ mode: 'version', output: 'json', apikey: altmountKey })}`, {});

/** the app runs with this webhook token */
export const appTakesEvents = (ctx: Ctx, token: string): Promise<boolean> =>
  answers(`${ctx.desired.evsiu.url}/api/hooks/arr`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-evsiu-hook': token }, body: JSON.stringify({ eventType: 'Test' }) });

export function putOff(ctx: Ctx, service: string, what: string): void {
  const key = `${service}: ${what}`;
  const waits = (ctx.state.waitsForApp ??= []);
  if (waits.includes(key)) return;
  waits.push(key);
  note(ctx, service, 'info', `${what}: as soon as the app runs`);
}

/** <appdata>/evsiu/updater/app-waits exists while something was put off. Not called after a run that failed: what it didn't reach still waits. */
export function markWaits(ctx: Ctx): void {
  const dir = `${ctx.appdataDir.replace(/\/+$/, '')}/evsiu/updater`;
  const waits = ctx.state.waitsForApp;
  if (!waits) return;
  if (waits.length) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${dir}/app-waits`, `${waits.join('\n')}\n`);
  } else if (existsSync(`${dir}/app-waits`)) rmSync(`${dir}/app-waits`);
}
