#!/usr/bin/env node
// evsiu-setup — configure the evsiu Media media stack through each service's API.
//   evsiu-setup seed   [--env .env] [--appdata DIR]       first run only, before `docker compose up`
//   evsiu-setup plan   [--env .env] [--only a,b] [--skip a,b] [--detailed-exitcode] [--json]
//   evsiu-setup apply  [--env .env] [--only a,b] [--skip a,b] [--force-secrets]
//   evsiu-setup fetch-apk [--loop|--check]                 TV packages from GitHub Releases (env only, no .env needed)
//   evsiu-setup ledger-restore [--list|--from latest|FILE --yes]   put a nightly state backup back (app stopped)
//   evsiu-setup monitors [--json]                          the Uptime Kuma monitor list for this stack
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { loadEnv } from './env.js';
import { loadDesired } from './desired.js';
import { newState, defaultClientFactory } from './framework.js';
import { runAll, allServices, printNotes } from './runner.js';
import { seed } from './seed.js';
import { out, redact } from './log.js';
import { backend, profileMismatch } from './backend.js';
import { note } from './framework.js';
import { homeDesired, homeKeys, isHome } from './home.js';
import { markWaits } from './app-link.js';
import { Choices } from './choices.js';
import { fetchApkMain } from './fetch-apk.js';
import { monitorsMain } from './monitors.js';
const HERE = dirname(fileURLToPath(import.meta.url));
export function parseArgs(argv) {
    const a = {
        cmd: argv[0] ?? 'help',
        env: process.env.EVSIU_ENV ?? resolve(process.cwd(), '.env'),
        config: process.env.EVSIU_DESIRED ?? resolve(HERE, '../config/desired.json'),
        appdata: process.env.EVSIU_APPDATA ?? '/appdata',
        only: [],
        skip: [],
        forceSecrets: false,
        json: false,
        detailedExitcode: false,
    };
    for (let i = 1; i < argv.length; i++) {
        const k = argv[i];
        const v = () => {
            const x = argv[++i];
            if (x === undefined)
                throw new Error(`${k} needs a value`);
            return x;
        };
        if (k === '--env')
            a.env = resolve(v());
        else if (k === '--config')
            a.config = resolve(v());
        else if (k === '--appdata')
            a.appdata = resolve(v());
        else if (k === '--only')
            a.only = v().split(',').map((s) => s.trim()).filter(Boolean);
        else if (k === '--skip')
            a.skip = v().split(',').map((s) => s.trim()).filter(Boolean);
        else if (k === '--force-secrets')
            a.forceSecrets = true;
        else if (k === '--json')
            a.json = true;
        else if (k === '--detailed-exitcode')
            a.detailedExitcode = true;
        else
            throw new Error(`unknown option ${k}`);
    }
    return a;
}
const HELP = `evsiu-setup — idempotent configuration for the evsiu Media stack

  seed    fill empty secrets in .env, derive rclone's obscured password, pre-write qBittorrent.conf
          (run once before the first "docker compose up")
  plan    show what apply would change (read-only: GETs and sign-ins only)
  apply   make the changes, service by service, re-planning until each one reports no diff
  fetch-apk        download the TV packages from GitHub Releases, SHA256SUMS-verified (--loop, --check)
  ledger-restore   list / verify / restore the BFF's nightly state backups (--list, --from latest --yes)
  monitors         print the Uptime Kuma monitor list (--json)

options: --env FILE  --config desired.json  --appdata DIR  --only a,b  --skip a,b
         --force-secrets (re-send secrets the services mask)  --json  --detailed-exitcode (plan: 2 = changes)
services: nzbdav|altmount (USENET_BACKEND) qbittorrent jellyfin radarr radarr-4k sonarr sonarr-4k sportarr prowlarr bazarr cleanuparr seerr maintainerr evsiu-cinema`;
export async function main(argv) {
    // commands with their own options that work from the process environment alone (compose services)
    if (argv[0] === 'fetch-apk')
        return fetchApkMain(argv.slice(1));
    // node:sqlite is loaded only here (Node 22 prints an ExperimentalWarning on import)
    if (argv[0] === 'ledger-restore')
        return (await import('./ledger.js')).ledgerMain(argv.slice(1));
    if (argv[0] === 'monitors') {
        const rest = argv.slice(1).filter((a) => a !== '--json');
        const args = parseArgs(['monitors', ...rest]);
        return monitorsMain(loadEnv(existsSync(args.env) ? args.env : null), argv);
    }
    const args = parseArgs(argv);
    if (args.cmd === 'help' || args.cmd === '--help' || args.cmd === '-h') {
        out(HELP);
        return 0;
    }
    if (!existsSync(args.env)) {
        out(`no .env at ${args.env} — copy .env.example to .env first`);
        return 1;
    }
    const env = loadEnv(args.env);
    const base = loadDesired(existsSync(args.config) ? args.config : null);
    const home = isHome();
    const desired = home ? homeDesired(base) : base;
    if (home && args.cmd !== 'plan')
        for (const k of homeKeys(env))
            out(`  + ${k} generated (stored in .env, mode 600)`);
    if (args.cmd === 'seed') {
        out(`seed (${args.env})`);
        seed(env, args.appdata, { savePath: desired.qbittorrent.savePath, iface: desired.qbittorrent.interface, desired });
        return 0;
    }
    if (args.cmd !== 'plan' && args.cmd !== 'apply') {
        out(HELP);
        return 1;
    }
    const ctx = {
        env,
        desired,
        mode: args.cmd,
        forceSecrets: args.forceSecrets,
        skipped: args.skip,
        choices: home ? Choices.in(args.appdata) : undefined,
        state: newState(),
        notes: [],
        appdataDir: args.appdata,
        clientFactory: defaultClientFactory,
    };
    const mismatch = profileMismatch(env, backend(env, desired));
    if (mismatch)
        note(ctx, 'compose', 'warn', mismatch);
    let services = allServices(desired, env);
    if (args.only.length)
        services = services.filter((s) => args.only.includes(s.name));
    if (args.skip.length)
        services = services.filter((s) => !args.skip.includes(s.name));
    out(`${args.cmd} — ${services.length} services`);
    const reports = await runAll(ctx, services);
    if (home && args.cmd === 'apply' && !reports.some((r) => r.outcome === 'failed'))
        markWaits(ctx);
    printNotes(ctx);
    if (args.json)
        out(redact(JSON.stringify({ reports, notes: ctx.notes }, null, 2)));
    const failed = reports.some((r) => r.outcome === 'failed' || r.outcome === 'blocked');
    if (failed)
        return 1;
    if (args.cmd === 'plan' && args.detailedExitcode && reports.some((r) => r.changes.length))
        return 2;
    return 0;
}
const invoked = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invoked) {
    main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
        out(`error: ${e.message}`);
        process.exit(1);
    });
}
