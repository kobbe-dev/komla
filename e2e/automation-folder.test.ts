import fs from 'fs';
import path from 'path';

import { test as base, expect, SANDBOX_DIR, seedDefaultProject } from './electron-app';

const FOLDER = path.join(SANDBOX_DIR, 'notes');

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'automation-folder/' });
    fs.mkdirSync(FOLDER, { recursive: true });
    fs.writeFileSync(path.join(FOLDER, 'todo.md'), 'keep me');
    fs.writeFileSync(
      path.join(SANDBOX_DIR, 'settings', 'agent-presets.json'),
      JSON.stringify({
        presets: [
          {
            id: 'echo',
            name: 'Echo',
            openCommand: 'echo',
            promptCommand: 'echo {{prompt}}',
            launchModes: [],
          },
        ],
        activePresets: [{ presetId: 'echo', lastUsedAt: Date.now() }],
      })
    );
    await provide();
  },
});

test.describe('Automations in a folder', () => {
  test('each run starts in the chosen folder, which stays as it was', async ({
    appWindow,
    electronApp,
  }) => {
    // The system's folder picker answers with the folder, as if the user chose it.
    await electronApp.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = (async () => ({
        canceled: false,
        filePaths: [folder],
      })) as typeof dialog.showOpenDialog;
    }, FOLDER);
    await expect(appWindow.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
      timeout: 15_000,
    });
    // Settings loads lazily on first open; re-dispatch until it renders.
    await expect(async () => {
      await appWindow.evaluate(() =>
        window.dispatchEvent(new CustomEvent('open-settings', { detail: 'automations' }))
      );
      await expect(appWindow.getByRole('button', { name: 'New automation' }).first()).toBeVisible({
        timeout: 2_000,
      });
    }).toPass({ timeout: 15_000 });

    await appWindow.getByRole('button', { name: 'New automation' }).first().click();
    const editor = appWindow.getByRole('dialog', { name: 'New automation' });
    await editor.getByLabel('Name').fill('Tidy notes');
    await editor.getByLabel('Prompt').fill('Tidy the notes.');
    await editor.getByLabel('Project').click();
    await appWindow.getByRole('menuitem', { name: 'Folder…' }).click();
    await expect(editor.getByLabel('Folder path')).toHaveValue(FOLDER);
    await expect(editor.getByLabel('Project')).toHaveText('notes');
    await editor.getByRole('button', { name: /^Create/ }).click();
    await expect(editor).toHaveCount(0);

    await appWindow.getByRole('button', { name: 'Run Tidy notes now' }).click();

    const runs = () =>
      appWindow.evaluate(async () =>
        (await window.api.getWorkspaces()).filter((w) => w.customName === 'Tidy notes')
      );
    await expect.poll(async () => (await runs()).length).toBe(1);
    const [workspace] = await runs();
    expect(workspace).toMatchObject({ workingDirectory: FOLDER, isWorktree: false });
    expect(workspace!.scratch).toBeFalsy();
    expect(fs.readdirSync(FOLDER)).toContain('todo.md');
  });
});
