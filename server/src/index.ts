import './env-first';
import { buildApp } from './app';
import { loadConfigWithSetup } from './setup/boot';

// keys saved on Settings > Setup win over the environment (names only are logged, never a value)
const { cfg, fromSetup, fallback } = loadConfigWithSetup();
const { app } = await buildApp(cfg);
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`evsiu Media BFF (${cfg.mode}) on :${cfg.port}, web from ${cfg.webDir}`);
if (fromSetup.length) app.log.info({ setup: fromSetup }, 'settings from Settings > Setup');
if (fallback) app.log.warn({ problem: fallback }, 'a value saved on Settings > Setup kept the server from starting: started with the server values instead');

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
