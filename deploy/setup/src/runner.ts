import type { Ctx, Change, Service } from './framework.js';
import { MissingEnvError } from './env.js';
import { HttpError } from './http.js';
import { out } from './log.js';
import { jellyfinService } from './services/jellyfin.js';
import { servarrService } from './services/servarr.js';
import { sportarrService } from './services/sportarr.js';
import { prowlarrService } from './services/prowlarr.js';
import { qbittorrentService } from './services/qbittorrent.js';
import { nzbdavService } from './services/nzbdav.js';
import { seerrService } from './services/seerr.js';
import { maintainerrService } from './services/maintainerr.js';
import { bazarrService } from './services/bazarr.js';
import { cleanuparrService } from './services/cleanuparr.js';
import { evsiuService } from './services/evsiu.js';
import type { Desired } from './desired.js';
import type { EnvFile } from './env.js';
import { backendName } from './backend.js';
import { altmountService } from './services/altmount.js';

/** dependency order: download clients → media server → *arr → indexers → helpers → requests → eviction → app env */
export function allServices(d: Desired, env?: EnvFile): Service[] {
  return [
    env && backendName(env) === 'altmount' ? altmountService : nzbdavService,
    qbittorrentService,
    jellyfinService,
    ...d.arr.map(servarrService),
    sportarrService,
    prowlarrService,
    bazarrService,
    cleanuparrService,
    seerrService,
    maintainerrService,
    evsiuService,
  ];
}

export type Outcome = 'ok' | 'changed' | 'blocked' | 'failed';

export interface ServiceReport {
  service: string;
  outcome: Outcome;
  changes: { resource: string; action: string; details: string[] }[];
  error?: string;
  rounds: number;
}

const SIGN: Record<string, string> = { create: '+', update: '~', delete: '-', call: '»', 'write-env': '⇢' };

function printChanges(changes: Change[]): void {
  for (const ch of changes) {
    out(`    ${SIGN[ch.action] ?? '?'} ${ch.action.padEnd(9)} ${ch.resource}`);
    for (const d of ch.details) out(`        ${d}`);
  }
}

function classify(e: unknown): { outcome: Outcome; error: string } {
  if (e instanceof MissingEnvError) return { outcome: 'blocked', error: e.message };
  if (e instanceof HttpError) return { outcome: 'failed', error: e.message };
  return { outcome: 'failed', error: (e as Error)?.message ?? String(e) };
}

export async function runAll(ctx: Ctx, services: Service[], opts: { maxRounds?: number } = {}): Promise<ServiceReport[]> {
  const reports: ServiceReport[] = [];
  const maxRounds = opts.maxRounds ?? 4;
  // SETUP_PROGRESS=on (the updater): one "progress k/n" line per service done, for the bar on Settings > Setup
  const tick = process.env.SETUP_PROGRESS === 'on' && ctx.mode !== 'plan' ? (k: number) => out(`progress ${k}/${services.length}`) : () => undefined;
  tick(0);
  for (const svc of services) {
    const rep: ServiceReport = { service: svc.name, outcome: 'ok', changes: [], rounds: 0 };
    try {
      if (ctx.mode === 'plan') {
        const changes = await svc.plan(ctx);
        rep.rounds = 1;
        rep.changes = changes.map((c) => ({ resource: c.resource, action: c.action, details: c.details }));
        rep.outcome = changes.length ? 'changed' : 'ok';
        out(`  ${svc.name.padEnd(13)} ${changes.length ? `${changes.length} change${changes.length > 1 ? 's' : ''}` : 'up to date'}`);
        printChanges(changes);
      } else {
        let converged = false;
        for (let round = 1; round <= maxRounds; round++) {
          rep.rounds = round;
          const changes = await svc.plan(ctx);
          if (!changes.length) {
            converged = true;
            break;
          }
          out(`  ${svc.name.padEnd(13)} applying ${changes.length} change${changes.length > 1 ? 's' : ''} (round ${round})`);
          printChanges(changes);
          for (const ch of changes) {
            await ch.run();
            rep.changes.push({ resource: ch.resource, action: ch.action, details: ch.details });
          }
        }
        if (!converged) throw new Error(`${svc.name}: still has changes after ${maxRounds} rounds (not converging — check its notes)`);
        rep.outcome = rep.changes.length ? 'changed' : 'ok';
        out(`  ${svc.name.padEnd(13)} ${rep.changes.length ? `✓ applied ${rep.changes.length}` : 'up to date'}`);
      }
    } catch (e) {
      const c = classify(e);
      rep.outcome = c.outcome;
      rep.error = c.error;
      out(`  ${svc.name.padEnd(13)} ${c.outcome === 'blocked' ? '⏸ blocked' : '✗ failed'}: ${c.error}`);
    }
    reports.push(rep);
    tick(reports.length);
  }
  return reports;
}

export function printNotes(ctx: Ctx): void {
  if (!ctx.notes.length) return;
  out('');
  out('Notes');
  const order = ['blocked', 'manual', 'warn', 'info'];
  for (const lvl of order) {
    for (const n of ctx.notes.filter((x) => x.level === lvl)) out(`  [${lvl}] ${n.service}: ${n.text}`);
  }
}
