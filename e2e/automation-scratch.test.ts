import fs from 'fs';
import path from 'path';

import { test as base, expect, SANDBOX_DIR, seedDefaultProject } from './electron-app';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'automation-scratch/' });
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

test.describe('Automations in Scratch workspaces', () => {
  for (const count of [1, 2])
    test(`${count} agent(s) in one Scratch workspace`, async ({ appWindow }) => {
      await expect(appWindow.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
        timeout: 15_000,
      });
      // Settings loads lazily on first open; re-dispatch until it renders.
      await expect(async () => {
        await appWindow.evaluate(() =>
          window.dispatchEvent(new CustomEvent('open-settings', { detail: 'automations' }))
        );
        await expect(appWindow.getByRole('button', { name: 'New automation' }).first()).toBeVisible(
          {
            timeout: 2_000,
          }
        );
      }).toPass({ timeout: 15_000 });

      await appWindow.getByRole('button', { name: 'New automation' }).first().click();
      const editor = appWindow.getByRole('dialog', { name: 'New automation' });
      await editor.getByLabel('Name').fill('Daily summary');
      await editor.getByLabel('Prompt').fill('Summarize what happened yesterday.');
      if (count === 2) {
        await editor.getByRole('button', { name: 'Add agent' }).click();
        await editor.getByLabel('Agent 1 name').fill('Activation');
        await editor.getByLabel('Agent 2 name').fill('Demand');
        await editor.getByLabel('Prompt', { exact: true }).nth(1).fill('Find demand gaps.');
      }
      await editor.getByLabel('Project').click();
      await appWindow.getByRole('menuitem', { name: 'Scratch workspace' }).click();
      await expect(editor.getByLabel('Project')).toHaveText('Scratch workspace');
      await editor.getByRole('button', { name: /^Create/ }).click();
      await expect(editor).toHaveCount(0);

      await appWindow.getByRole('button', { name: 'Run Daily summary now' }).click();

      await expect
        .poll(async () =>
          appWindow.evaluate(async () =>
            (await window.api.getWorkspaces()).filter((w) => w.scratch)
          )
        )
        .toHaveLength(1);
      const [workspace] = await appWindow.evaluate(async () =>
        (await window.api.getWorkspaces()).filter((w) => w.scratch)
      );
      expect(workspace).toMatchObject({ customName: 'Daily summary', projectId: null });
      if (count === 2) {
        await expect(appWindow.getByText(/2 of 2 launched/).first()).toBeVisible();
        expect(workspace!.terminals.map((t) => t.name)).toEqual(['Activation', 'Demand']);
        expect(new Set(workspace!.terminals.map((t) => t.id)).size).toBe(2);
        expect(workspace!.primaryTerminalId).toBe(workspace!.terminals[0]!.id);
      }
      expect(path.dirname(workspace!.workingDirectory)).toBe(path.join(SANDBOX_DIR, 'scratch'));
    });
});
