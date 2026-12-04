import { defineConfig } from '@playwright/test';

// For scripts/app-screenshot.mjs only: the e2e suite's config doesn't match *.shot.ts.
export default defineConfig({
  testDir: '.',
  testMatch: /\.shot\.ts$/,
  workers: 1,
  retries: 0,
  reporter: [['line']],
  outputDir: '../results/app-screenshot',
});
