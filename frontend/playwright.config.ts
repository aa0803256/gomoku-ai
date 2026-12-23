import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: '../.test-data-frontend/p2c-browser',
  timeout: 180_000,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.GOMOKU_E2E_APP_URL,
    channel: process.env.GOMOKU_CHROME_CHANNEL ?? 'chrome',
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  metadata: {
    backendUrl: process.env.GOMOKU_E2E_BACKEND_URL,
    data: process.env.GOMOKU_E2E_DATA,
  },
});
