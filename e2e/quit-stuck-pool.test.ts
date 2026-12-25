import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import {
  test as base,
  expect,
  firstRendererWindow,
  launchElectronApp,
  SANDBOX_DIR,
  seedDefaultProject,
} from './electron-app';

const test = base.extend({
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    seedDefaultProject();
    await provide();
  },
});

/** More than Komla's worker pool has threads. */
const BLOCKED_OPENS = 64;

test.describe('Quitting with a stuck worker pool', () => {
  // Opening a named pipe holds a worker until someone writes to it. Windows has none.
  test.skip(process.platform === 'win32', 'needs named pipes');

  test('saves the workspaces and ends', async ({ seedSandbox: _seedSandbox }) => {
    const app = await launchElectronApp();
    const child = app.process();
    try {
      const window = await firstRendererWindow(app);
      await expect(window.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible();
      const directoryPath = path.join(SANDBOX_DIR, 'folder');
      fs.mkdirSync(directoryPath);
      const id = await window.evaluate(async (directoryPath) => {
        const created = await window.api.createWorkspace({ mode: 'directory', directoryPath });
        return (created as { id: string }).id;
      }, directoryPath);

      const pipe = path.join(SANDBOX_DIR, 'pipe');
      execFileSync('mkfifo', [pipe]);
      await app.evaluate(
        (_main, { pipe, count }) => {
          const { open } = process.getBuiltinModule('fs');
          for (let i = 0; i < count; i++) open(pipe, 'r', () => {});
        },
        { pipe, count: BLOCKED_OPENS }
      );
      // Only in memory now: the save that follows waits for a worker.
      await window.evaluate((id) => window.api.updateWorkspace(id, { customName: 'Renamed while stuck' }), id);

      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      await app.evaluate(({ app }) => {
        setTimeout(() => app.quit(), 0);
      });
      await Promise.race([
        exited,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Komla was still running after 20 s')), 20_000)
        ),
      ]);

      const saved = fs.readFileSync(path.join(SANDBOX_DIR, 'workspaces.json'), 'utf-8');
      expect(saved).toContain('Renamed while stuck');
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });
});
