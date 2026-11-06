// local runner for the zk8 specs against an already-running mock server (no build / webServer): E2E_PORT=6083 npx playwright test -c playwright.zk8.config.ts
import { defineConfig, devices } from '@playwright/test';
const PORT = Number(process.env.E2E_PORT ?? 6083);
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/artifacts-zk8',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } },
  projects: [{ name: 'mock', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } }],
});
