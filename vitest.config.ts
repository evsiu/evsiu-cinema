import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/contract/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    // the fixtures list titles that are not on the NAS; tests/unit/r19-available.test.ts covers the default (on)
    env: { STREAM_AVAILABLE_ONLY: '0', ENFORCE_2FA: 'true' },
  },
});
