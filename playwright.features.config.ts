import { devices } from '@playwright/test';
import base, { desktopFirefox } from './playwright.xbrowser.config';

// Every everyday feature on Safari's and Firefox's engines too. These specs were written on Chromium (playwright.config.ts runs them there);
// until 24 Dec 2026 downloading, removing, cancelling, managing, watch parties, sports, the language picker and more had never run anywhere
// else, though the pages and the player had (playwright.xbrowser.config.ts). Left out: specs that measure layout or frames, need Chromium's
// own debugging protocol, or walk a TV with the remote (no TV runs these engines but the Zidoo: e2e-engines).
// Run one: npx playwright test -c playwright.features.config.ts --project=safari zk-manage
const MOCK = ['cinema', 'features', 'zk-manage', 'zk-download', 'r32-delete', 'b20-cancel', 'r9-avatar', 'r10-episodes', 'r38-customize', 'settings-calm', 'start-from-beginning', 'collections',
  'r13-brands', 'r14-ui', 'r16-quality', 'r21-sports', 'r30-ads', 'r33-autoplay', 'r35-mini-player', 'r39-record-game', 'round4', 'round5', 'zk-people', 'zk-search', 'click-target', 'b5-upnext-resume',
  'pause-resume', 'r10-volume', 'lang-picker', 'browse-grid', 'tab-history', 'b19-sports-v2', 'b20-league-games', 'b21-sports-recording', 'setup-progress', 'c8-recovery', 'resume-reliability', 'party-two-homes', 'party-together', 'fade-press', 'lost-part'];
const LIVE = ['downloads', 'player-seamless', 'language-switch', 'c8-player', 'live', 'r12-janitor', 'b14-clear'];
const mock = new RegExp(`/(${MOCK.join('|')})\\.spec\\.ts$`);
const live = new RegExp(`/(${LIVE.join('|')})\\.live\\.spec\\.ts$|/live\\.spec\\.ts$`);
const size = { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 };
const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 4319);
const LIVE_URL = `http://127.0.0.1:${LIVE_PORT}`;
const [pages] = base.webServer as Array<{ command: string; url: string; timeout: number; reuseExistingServer: boolean }>;

export default {
  ...base,
  testMatch: undefined,
  outputDir: 'test-results/features',
  webServer: [pages, {
    // the same live copy those specs get on Chromium (starts once the build above is there)
    command: `until curl -fs ${pages!.url} >/dev/null; do sleep 1; done; STREAM_AVAILABLE_ONLY=0 ENFORCE_2FA=true LIVE_PORT=${LIVE_PORT} NODE_ENV=test npx tsx tests/live-fake/run.ts`,
    url: `${LIVE_URL}/healthz`,
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
  }],
  projects: [
    { name: 'safari', testMatch: mock, use: { ...devices['Desktop Safari'], ...size } },
    { name: 'firefox', testMatch: mock, use: { ...devices['Desktop Firefox'], ...desktopFirefox, ...size } },
    { name: 'safari-live', testMatch: live, use: { ...devices['Desktop Safari'], ...size, baseURL: LIVE_URL } },
    { name: 'firefox-live', testMatch: live, use: { ...devices['Desktop Firefox'], ...desktopFirefox, ...size, baseURL: LIVE_URL } },
  ],
};
