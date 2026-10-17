import './env-first';
import { buildApp } from './app';
import { loadConfig } from './config';

const cfg = loadConfig();
const { app } = await buildApp(cfg);
await app.listen({ port: cfg.port, host: cfg.host });
app.log.info(`evsiu Cinema BFF (${cfg.mode}) on :${cfg.port}, web from ${cfg.webDir}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
