import './env-first';
import { buildApp } from './app';
import { lastHang, watchHangs, HANG_WAIT_S } from './hang-watch';
import { loadConfigWithSetup } from './setup/boot';
import { dirname, join } from 'node:path';

// keys saved on Settings > Setup win over the environment (names only are logged, never a value)
const { cfg, fromSetup, fallback } = loadConfigWithSetup();
const { app } = await buildApp(cfg);
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`evsiu Media BFF (${cfg.mode}) on :${cfg.port}, web from ${cfg.webDir}`);
if (fromSetup.length) app.log.info({ setup: fromSetup }, 'settings from Settings > Setup');
if (fallback) app.log.warn({ problem: fallback }, 'a value saved on Settings > Setup kept the server from starting: started with the server values instead');

// stuck for a minute and a half: say where, and start again (hang-watch.ts)
const hangFile = join(dirname(cfg.stateFile), 'hang.json');
const hung = lastHang(hangFile);
if (hung) app.log.error({ hung }, 'the last run was stuck and restarted itself');
// (not under a debugger: a breakpoint looks exactly like it)
const debugged = process.execArgv.some((a) => a.startsWith('--inspect'));
const stopWatch = watchHangs({ file: hangFile, waitMs: debugged ? 0 : Number(process.env.HANG_WATCH_S || HANG_WAIT_S) * 1000, url: `http://127.0.0.1:${cfg.port}/healthz`, onError: (e) => app.log.warn({ err: e.message }, 'the watch for a stuck server is off') });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopWatch();
    void app.close().then(() => process.exit(0));
  });
}
