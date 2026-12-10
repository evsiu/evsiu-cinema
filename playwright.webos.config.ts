// The LG webOS launcher (clients/webos, built by `node clients/webos/build-webos.mjs`) from file:// with the LG TV user agent, framing the
// live-fake BFF's web app: e2e/webos.spec.ts. Needs `npm run build` first (the BFF serves dist/web). CI: .github/workflows/tv-emulators.yml.
import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_WEBOS_PORT ?? 4329);
export default defineConfig({
  testDir: 'e2e',
  testMatch: /webos\.spec/,
  outputDir: 'test-results/webos',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 1,
    // an LG C-series (webOS 22) as it introduces itself
    userAgent: 'Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager',
    serviceWorkers: 'block',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'], ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) },
  },
  webServer: {
    command: `STREAM_AVAILABLE_ONLY=0 LIVE_PORT=${PORT} NODE_ENV=test npx tsx tests/live-fake/run.ts`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    timeout: 120_000,
    reuseExistingServer: false,
  },
  metadata: { server: `http://127.0.0.1:${PORT}` },
});
