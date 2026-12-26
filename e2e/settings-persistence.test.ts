import fs from 'fs';
import path from 'path';

import {
  test as base,
  expect,
  launchApp,
  openAppearanceTab,
  SANDBOX_DIR,
  seedDefaultProject,
  waitForMainUi,
} from './electron-app';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({});
    await provide();
  },
});

test.describe('Settings persistence', () => {
  test.describe.configure({ timeout: 90_000 });

  test('zoom level survives an app restart', async ({ seedSandbox: _seedSandbox }) => {
    // First launch: change zoom from 0 (Default, 100%) to 1 (120%) via the UI.
    {
      const { app, window } = await launchApp();
      try {
        await waitForMainUi(window);
        await openAppearanceTab(window);

        // The terminal font picker above it also has a "Default" option.
        const zoomSelect = window
          .getByRole('combobox')
          .filter({ hasText: 'Default (100%)' })
          .first();
        await expect(zoomSelect).toBeVisible();
        await zoomSelect.selectOption('1');

        // Wait for the config write to land on disk.
        await expect
          .poll(() => {
            const raw = fs.readFileSync(path.join(SANDBOX_DIR, 'config.json'), 'utf8');
            return JSON.parse(raw).zoomLevel;
          })
          .toBe(1);
      } finally {
        await app.close();
      }
    }

    // Second launch: same sandbox, expect Appearance to reflect zoomLevel 1.
    {
      const { app, window } = await launchApp();
      try {
        await waitForMainUi(window);
        await openAppearanceTab(window);
        const zoomSelectAfter = window
          .getByRole('combobox')
          .filter({ hasText: 'Default (100%)' })
          .first();
        await expect(zoomSelectAfter).toBeVisible();
        await expect(zoomSelectAfter).toHaveValue('1');
      } finally {
        await app.close();
      }
    }
  });
});
