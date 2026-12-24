import { defineConfig } from '@playwright/test';

import { clearOuterKomla } from '../scripts/outer-komla-env.mjs';

// Before any test or worker starts, so the apps they launch don't reach the Komla around this run.
clearOuterKomla();

export default defineConfig({
  testDir: '.',
  testMatch: /\.(test|spec|screenshot|demo|video)\.[tj]sx?$/,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { outputFolder: '../playwright-report', open: 'never' }]],
  outputDir: './results',
});
