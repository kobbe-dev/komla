import fs from 'node:fs';
import path from 'node:path';

import { connectKomla } from '../packages/sdk/src/index';
import { test as base, expect, SANDBOX_DIR, seedDefaultProject } from './electron-app';

// `komla run` opens a terminal the user can watch that runs a command through `komla notify --`,
// and with `--wait` exits as the command did. An unpackaged app finds no CLI to install, so its
// terminals get the one `npm run build:native` built for this computer, as in setup-panes.
const BUILT_CLI = path.join(
  import.meta.dirname,
  '..',
  'native',
  'artifacts',
  `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-musl`,
  'komla'
);
const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject({ branchPrefix: 'run/' });
    const previous = process.env.KOMLA_CLI;
    process.env.KOMLA_CLI = BUILT_CLI;
    await provide();
    if (previous === undefined) delete process.env.KOMLA_CLI;
    else process.env.KOMLA_CLI = previous;
  },
});

test.describe('komla run', () => {
  test.describe.configure({ timeout: 90_000 });

  test('runs a command in a pane below the caller’s and exits as it did', async ({
    appWindow,
  }) => {
    test.skip(
      process.platform !== 'linux' || !fs.existsSync(BUILT_CLI),
      'Needs the Linux CLI from npm run build:native'
    );
    await expect(appWindow.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await appWindow.getByRole('button', { name: 'New Workspace' }).first().click();
    const dialog = appWindow.getByRole('dialog', { name: 'Create Workspace' });
    await dialog.locator('input[placeholder$="swift-fox"]').fill('run/tests');
    // The sandbox seeds no agent preset, so the submit button reads "Create" rather than "Launch".
    await dialog.getByRole('button', { name: /^(Launch|Create)/ }).click();
    const panes = appWindow.locator('.xterm').filter({ visible: true });
    await expect(panes).toHaveCount(1, { timeout: 10_000 });

    // As an agent in the workspace's shell would run it. Some login profiles, such as Debian's, set
    // PATH again without Komla's folder, so it goes by KOMLA_CLI, as Komla's skill says.
    await panes.first().locator('.xterm-screen').click();
    await appWindow.keyboard.type(
      `"$KOMLA_CLI" run --name tests --split below --wait -- sh -c 'echo "checked $0"; exit 3' it; echo "run exited $?"`
    );
    await appWindow.keyboard.press('Enter');

    const reader = connectKomla({
      env: { KOMLA_DATA_DIR: SANDBOX_DIR },
      cwd: SANDBOX_DIR,
      capabilities: ['terminal.read'],
    });
    const workspace = await appWindow.evaluate(
      async () => (await window.api.getWorkspaces()).find((w) => w.branchName === 'run/tests')!.id
    );
    const terminals = async () => (await reader.terminal.list({}, { workspace })).terminals;
    await expect.poll(async () => (await terminals()).length).toBe(2);
    const [lead, run] = await terminals();
    expect(run.name).toBe('tests');

    // The caller sees the command's own exit code, and the command ran in the new pane.
    await expect
      .poll(async () => (await reader.terminal.read({ terminal: lead.id }, { workspace })).text, {
        timeout: 30_000,
      })
      .toContain('run exited 3');
    expect((await reader.terminal.read({ terminal: run.id }, { workspace })).text).toContain(
      'checked it'
    );
    expect((await terminals())[1]).toMatchObject({ state: 'error' });
    // A split of the caller's pane, in the same tab, rather than a tab of its own.
    await expect(panes).toHaveCount(2);
    const [above, below] = [await panes.nth(0).boundingBox(), await panes.nth(1).boundingBox()];
    expect(below!.y).toBeGreaterThan(above!.y + above!.height / 2);
    // Only the tab says it failed: no done, notification or agent working for a command.
    await expect(appWindow.locator('[data-command-run="failed"]')).toHaveAttribute(
      'title',
      /exit code 3/
    );
    await appWindow.screenshot({ path: test.info().outputPath('terminal-run-split.png') });

    // A command that never ends, such as a dev server, never shows as working.
    await panes.first().locator('.xterm-screen').click();
    await appWindow.keyboard.type(`"$KOMLA_CLI" run --name server -- sleep 600`);
    await appWindow.keyboard.press('Enter');
    await expect(appWindow.locator('[data-command-run="running"]')).toBeVisible({
      timeout: 15_000,
    });
    const server = (await terminals()).find(({ name }) => name === 'server')!;
    expect(server).toMatchObject({ state: 'working' });
    expect(
      await appWindow.evaluate(
        async (id) => (await window.api.getWorkspaces()).find((w) => w.id === id)!.agentActive,
        workspace
      )
    ).toBeFalsy();
    await appWindow.screenshot({ path: test.info().outputPath('terminal-run-server.png') });
  });
});
