import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    pool: 'forks',
    env: { EVSIU_HTTP_TIMEOUT_MS: '5000', EVSIU_HTTP_RETRIES: '1', EVSIU_HTTP_RETRY_DELAY_MS: '50' },
  },
});
