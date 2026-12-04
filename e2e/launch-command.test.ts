import fs from 'node:fs';
import path from 'node:path';

import { connectKomla } from '../packages/sdk/src/index';
import { test as base, expect, SANDBOX_DIR, seedDefaultProject } from './electron-app';

// `komla launch -- <command>` starts the agent from the caller's own command line, quoted as typed,
// in a tab or a new workspace, and `--host local` names the machine. As in terminal-run, the
// workspace's shell gets the CLI that `npm run build:native` built for this computer.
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
    seedDefaultProject({ branchPrefix: 'launch/' });
    const previous = process.env.KOMLA_CLI;
    process.env.KOMLA_CLI = BUILT_CLI;
    await provide();
    if (previous === undefined) delete process.env.KOMLA_CLI;
    else process.env.KOMLA_CLI = previous;
  },
});

test.describe('komla launch -- <command>', () => {
  test.describe.configure({ timeout: 120_000 });

  test('starts an agent tab and a workspace from the command as typed', async ({ appWindow }) => {
    test.skip(
      process.platform !== 'linux' || !fs.existsSync(BUILT_CLI),
      'Needs the Linux CLI from npm run build:native'
    );
    await expect(appWindow.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
      timeout: 15_000,
    });
    await appWindow.getByRole('button', { name: 'New Workspace' }).first().click();
    const dialog = appWindow.getByRole('dialog', { name: 'Create Workspace' });
    await dialog.locator('input[placeholder$="swift-fox"]').fill('launch/caller');
    await dialog.getByRole('button', { name: /^(Launch|Create)/ }).click();
    const panes = appWindow.locator('.xterm').filter({ visible: true });
    await expect(panes).toHaveCount(1, { timeout: 10_000 });

    // As an agent in the workspace's shell would run it, by KOMLA_CLI as Komla's skill says. The
    // braces stay as typed: Komla fills in no variable in a command's words.
    await panes.first().locator('.xterm-screen').click();
    await appWindow.keyboard.type(
      `"$KOMLA_CLI" launch --here -- sh -c 'echo "tab {{branchName}} $0"; exec sleep 600' it; ` +
        `"$KOMLA_CLI" launch --host local --branch launch/started -- sh -c 'echo "workspace $0"; exec sleep 600' it`
    );
    await appWindow.keyboard.press('Enter');

    const reader = connectKomla({
      env: { KOMLA_DATA_DIR: SANDBOX_DIR },
      cwd: SANDBOX_DIR,
      capabilities: ['terminal.read'],
    });
    const workspaces = () => appWindow.evaluate(async () => window.api.getWorkspaces());
    const caller = (await workspaces()).find((w) => w.branchName === 'launch/caller')!.id;
    const terminals = async (workspace: string) =>
      (await reader.terminal.list({}, { workspace })).terminals;
    const read = async (workspace: string, terminal: string) =>
      (await reader.terminal.read({ terminal }, { workspace })).text;

    // The tab runs the command, braces and all, as an agent tab.
    await expect.poll(async () => (await terminals(caller)).length, { timeout: 30_000 }).toBe(2);
    const tab = (await terminals(caller))[1];
    await expect
      .poll(() => read(caller, tab.id), { timeout: 30_000 })
      .toContain('tab {{branchName}} it');
    const stored = await appWindow.evaluate(
      async ({ caller, tab }) =>
        (await window.api.getWorkspaces())
          .find((w) => w.id === caller)!
          .terminals.find((t) => t.id === tab)!,
      { caller, tab: tab.id }
    );
    expect(stored).toMatchObject({ agentCommand: ['sh', '-c', expect.any(String), 'it'] });

    // The workspace on this computer starts from the command too, on the branch asked for.
    await expect
      .poll(async () => (await workspaces()).find((w) => w.branchName === 'launch/started')?.id, {
        timeout: 30_000,
      })
      .toBeTruthy();
    const started = (await workspaces()).find((w) => w.branchName === 'launch/started')!;
    expect(started).toMatchObject({
      presetId: null,
      agentCommand: ['sh', '-c', expect.any(String), 'it'],
    });
    expect(started.backend?.kind ?? 'local').not.toBe('ssh');
    await expect
      .poll(
        async () => {
          const [primary] = await terminals(started.id);
          return primary ? read(started.id, primary.id) : '';
        },
        { timeout: 30_000 }
      )
      .toContain('workspace it');
  });
});
