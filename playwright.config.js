import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4173/hips-multihazard/';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: { baseURL, viewport: { width: 1440, height: 900 } },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: baseURL,
  },
});
