import { defineConfig, devices } from '@playwright/test';
import './e2e/support/engineFaults';

// The player and every page on each browser family people use (e2e/*xbrowser.spec.ts), on the production build in MODE=mock.
// Safari = WebKit at Mac, iPhone and iPad size; Chrome and Edge = the real, branded browsers (they decode H.264, Chromium doesn't).
// Samsung = the TV app on the very Chromium its 2022 TVs run (85, Tizen 6.5), from Google's archive (CHROMIUM_85=its path).
// Run one: npx playwright test -c playwright.xbrowser.config.ts --project=iphone   (npx playwright install webkit first)
const PORT = Number(process.env.E2E_PORT ?? 4318);
const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 4321);
const autoplay = { args: ['--autoplay-policy=no-user-gesture-required'] };
// (a machine without a mouse makes Firefox say "no hover, no pointer", as a touch screen does: this is the desktop one. 6 = fine + hover)
export const desktopFirefox = { launchOptions: { firefoxUserPrefs: { 'ui.primaryPointerCapabilities': 6, 'ui.allPointerCapabilities': 6 } } };
// (the user agent goes in as a launch flag: Playwright's own override is not understood by a browser this old)
const samsung = '--user-agent=Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36';
// the D-pad walk is for screens with a remote or a keyboard
const touch = { testIgnore: /b7-xbrowser/ };

export default defineConfig({
  testDir: 'e2e',
  testMatch: /xbrowser\.spec/,
  outputDir: 'test-results/xbrowser',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, serviceWorkers: 'block' },
  projects: [
    { name: 'safari', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
    { name: 'iphone', ...touch, use: { ...devices['iPhone 15'] } },
    { name: 'ipad', ...touch, use: { ...devices['iPad Pro 11'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'], ...desktopFirefox, viewport: { width: 1920, height: 1080 } } },
    { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1920, height: 1080 }, launchOptions: autoplay } },
    { name: 'edge', use: { ...devices['Desktop Edge'], channel: 'msedge', viewport: { width: 1440, height: 900 }, launchOptions: autoplay } },
    { name: 'android', ...touch, use: { ...devices['Pixel 7'], channel: 'chrome', launchOptions: autoplay } },
    {
      name: 'samsung',
      use: { browserName: 'chromium', viewport: { width: 1920, height: 1080 }, launchOptions: { executablePath: process.env.CHROMIUM_85, args: [...autoplay.args, '--no-sandbox', samsung] } },
    },
  ],
  webServer: [{
    command: `npm run build && MODE=mock PORT=${PORT} HOST=127.0.0.1 WEB_DIR=dist/web node server/dist/index.js`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  }, {
    // the real server code with fake upstreams: e2e/tracks.xbrowser.spec.ts plays a real film through it (starts once the build above is there)
    command: `until curl -fs http://127.0.0.1:${PORT}/healthz >/dev/null; do sleep 1; done; STREAM_AVAILABLE_ONLY=0 LIVE_PORT=${LIVE_PORT} NODE_ENV=test npx tsx tests/live-fake/run.ts`,
    url: `http://127.0.0.1:${LIVE_PORT}/healthz`,
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
  }],
});
