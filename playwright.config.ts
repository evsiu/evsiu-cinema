import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4318);
const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 4319);
// the crawl presses every control (requests, offloads, settings, …) on the live stack: it gets its own copy, so the
// state it leaves behind (Quiet Harbor requested again, previews and images in odd states) never reaches another spec
const CRAWL_PORT = Number(process.env.E2E_CRAWL_PORT ?? 4320);
const liveCommand = (port: number) => `STREAM_AVAILABLE_ONLY=0 ENFORCE_2FA=true LIVE_PORT=${port} NODE_ENV=test npx tsx tests/live-fake/run.ts`;

// E2E runs the production build served by the real BFF in MODE=mock, so the SPA falls back to MockSource
// (exactly what `docker run -e MODE=mock` does). Chromium only; the preinstalled browser lives in /opt/pw-browsers.
export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results/artifacts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: 'test-results/report', open: 'never' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1920, height: 1080 },
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'] },
  },
  projects: [
    { name: 'mock', testIgnore: /(live|tizen|xbrowser|webos)\.spec/, use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 } },
    { name: 'live-fake', testMatch: /(live|tizen)\.spec/, testIgnore: /r11-crawl\.live\.spec/, use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, baseURL: `http://127.0.0.1:${LIVE_PORT}` } },
    { name: 'live-crawl', testMatch: /r11-crawl\.live\.spec/, use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, baseURL: `http://127.0.0.1:${CRAWL_PORT}` } },
    { name: 'firefox', testMatch: /xbrowser\.spec/, use: { ...devices['Desktop Firefox'], launchOptions: {} } },
    { name: 'webkit', testMatch: /xbrowser\.spec/, use: { ...devices['Desktop Safari'], launchOptions: {} } },
    { name: 'iphone', testMatch: /xbrowser\.spec/, use: { ...devices['iPhone 15'], launchOptions: {} } },
    { name: 'pixel', testMatch: /xbrowser\.spec/, use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      // production build served by the real BFF in MODE=mock (browser falls back to MockSource)
      command: `npm run build && npm run build:demo && npm run build:tizen && MODE=mock PORT=${PORT} HOST=127.0.0.1 WEB_DIR=dist/web node server/dist/index.js`,
      url: `http://127.0.0.1:${PORT}/healthz`,
      timeout: 240_000,
      reuseExistingServer: !process.env.CI,
    },
    {
      // the same build behind the BFF in MODE=live, talking to fake Jellyfin + Seerr
      command: liveCommand(LIVE_PORT),
      url: `http://127.0.0.1:${LIVE_PORT}/healthz`,
      timeout: 120_000,
      reuseExistingServer: false,
    },
    {
      command: liveCommand(CRAWL_PORT),
      url: `http://127.0.0.1:${CRAWL_PORT}/healthz`,
      timeout: 120_000,
      reuseExistingServer: false,
    },
  ],
});
