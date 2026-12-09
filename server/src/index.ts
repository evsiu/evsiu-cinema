import './env-first';
import { buildApp } from './app';
import { loadConfig } from './config';
import { applySavedKeys } from './setup/store';

// keys saved on Settings > Setup win over the environment (names only are logged, never a value)
const fromSetup = applySavedKeys();
const cfg = loadConfig();
const { app } = await buildApp(cfg);
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`evsiu Media BFF (${cfg.mode}) on :${cfg.port}, web from ${cfg.webDir}`);
if (fromSetup.length) app.log.info({ setup: fromSetup }, 'settings from Settings > Setup');

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
