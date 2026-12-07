import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['full-flow.spec.ts', 'pages.spec.ts'],
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  retries: 0,
  timeout: 180_000,
  use: {
    actionTimeout: 15_000,
    browserName: 'chromium',
    viewport: { width: 1280, height: 844 },
    ignoreHTTPSErrors: true,
    trace: 'off',
  },
});
