// Runs the tile-page browser audit (e2e/r44-tile-pages.spec.ts) against a RUNNING server - the NAS, or any BFF - and starts / builds nothing:
//   EVSIU_URL=http://nas:8080 EVSIU_PROFILE_TESTID=profile-<id> npm run audit:tiles:browser
// (a profile with a PIN is not supported by the spec's sign-in: use a PIN-less audit profile). Read-only: it only opens pages.
import { defineConfig, devices } from '@playwright/test';

const url = process.env.EVSIU_URL;
if (!url) throw new Error('set EVSIU_URL (e.g. http://nas:8080)');
export default defineConfig({
  testDir: 'e2e',
  testMatch: /r44-tile-pages\.spec/,
  outputDir: 'test-results/audit-artifacts',
  timeout: 150_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: url.replace(/\/$/, ''), viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block', launchOptions: { args: ['--autoplay-policy=no-user-gesture-required'], ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) } },
  projects: [{ name: 'audit', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 1080 } } }],
});
