import { defineConfig } from '@playwright/test';

import { clearOuterKomla } from '../../scripts/outer-komla-env.mjs';

// So the app it launches doesn't reach the Komla around this run.
clearOuterKomla();

// For scripts/app-screenshot.mjs only: the e2e suite's config doesn't match *.shot.ts.
export default defineConfig({
  testDir: '.',
  testMatch: /\.shot\.ts$/,
  workers: 1,
  retries: 0,
  reporter: [['line']],
  outputDir: '../results/app-screenshot',
});
