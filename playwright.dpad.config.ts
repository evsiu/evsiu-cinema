// the D-pad crawler / specs against a server that is already running (E2E_PORT, default 6883): no build, no live-fake server
import { defineConfig, devices } from '@playwright/test';
const PORT = Number(process.env.E2E_PORT ?? 6883);
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/dpad-artifacts',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] } },
  projects: [{ name: 'dpad', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } }],
});
