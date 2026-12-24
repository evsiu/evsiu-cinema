import { defineConfig, devices } from '@playwright/test';
import './e2e/support/engineFaults';

// The TV layout on Gecko (the gecko build of the TV app) and on Chromium 83 (the Zidoo Z9X 8K's system web view): e2e-engines/.
// CHROMIUM_83 = path to a Chromium 83 binary (CI: snapshot 756066 = 83.0.4103.0); without it that project is skipped.
const PORT = Number(process.env.E2E_PORT ?? 4318);
const c83 = process.env.CHROMIUM_83;

export default defineConfig({
  testDir: 'e2e-engines',
  outputDir: 'test-results/engines',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // a page group per worker (GitHub's runner has 4 cores)
  fullyParallel: true,
  workers: 3,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', trace: 'retain-on-failure' },
  projects: [
    { name: 'gecko-tv', use: { ...devices['Desktop Firefox'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
    ...(c83 ? [{ name: 'chromium83-tv', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, launchOptions: { executablePath: c83, args: ['--no-sandbox'] } } }] : []),
  ],
  webServer: {
    command: `npm run build && MODE=mock PORT=${PORT} HOST=127.0.0.1 WEB_DIR=dist/web node server/dist/index.js`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  },
});
