import { defineConfig, devices } from '@playwright/test';

// The player and every page on each browser family people use (e2e/*xbrowser.spec.ts), on the production build in MODE=mock.
// Safari = WebKit at Mac, iPhone and iPad size; Chrome and Edge = the real, branded browsers (they decode H.264, Chromium doesn't).
// Run one: npx playwright test -c playwright.xbrowser.config.ts --project=iphone   (npx playwright install webkit first)
const PORT = Number(process.env.E2E_PORT ?? 4318);
const autoplay = { args: ['--autoplay-policy=no-user-gesture-required'] };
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
    { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1920, height: 1080 } } },
    { name: 'chrome', use: { ...devices['Desktop Chrome'], channel: 'chrome', viewport: { width: 1920, height: 1080 }, launchOptions: autoplay } },
    { name: 'edge', use: { ...devices['Desktop Edge'], channel: 'msedge', viewport: { width: 1440, height: 900 }, launchOptions: autoplay } },
    { name: 'android', ...touch, use: { ...devices['Pixel 7'], channel: 'chrome', launchOptions: autoplay } },
  ],
  webServer: {
    command: `npm run build && MODE=mock PORT=${PORT} HOST=127.0.0.1 WEB_DIR=dist/web node server/dist/index.js`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  },
});
