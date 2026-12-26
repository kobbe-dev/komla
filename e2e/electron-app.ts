import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  test as base,
  expect,
  type ElectronApplication,
  type Page,
  _electron,
} from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * A directory under /tmp (the temp folder on Windows) that only this checkout uses, so e2e runs
 * in other worktrees can't wipe it mid-test. Resolved, since Komla stores real paths
 * (/private/tmp on macOS).
 */
export function e2eSandboxDir(name: string): string {
  const checkout = createHash('sha256')
    .update(path.join(__dirname, '..'))
    .digest('hex')
    .slice(0, 8);
  const tmp = process.platform === 'win32' ? os.tmpdir() : fs.realpathSync('/tmp');
  return path.join(tmp, `${name}-${checkout}`);
}

export const SANDBOX_DIR = e2eSandboxDir('komla-e2e');
/**
 * Points the app's shells' history into the sandbox, so what a test types into a terminal stays
 * out of the user's own. A startup file that sets HISTFILE itself still wins: many a .zshrc, and
 * macOS's /etc/zshrc for zsh, unless ZDOTDIR points into the sandbox as the video fixtures do.
 */
export function sandboxShellHistory(dataDir: string): { HISTFILE: string } {
  return { HISTFILE: path.join(dataDir, 'shell-history') };
}

const REPO_ROOT = path.join(__dirname, '..');
export const ELECTRON_ENTRY = path.join(REPO_ROOT, 'out', 'main', 'index.js');
/** Launch arguments with an Electron profile of this checkout's own, which runs would otherwise
 *  share with every unpackaged Electron app on the machine. */
/**
 * After an app quits unexpectedly, macOS asks at its next launch whether to reopen its windows,
 * in a modal alert that holds up startup and, with windows hidden, that no one sees. After the
 * entry script, as Electron takes the first argument that isn't a switch as the app to run.
 */
const NO_RESTORE_PROMPT = ['-ApplePersistenceIgnoreState', 'YES'];
export const ELECTRON_ARGS = [
  `--user-data-dir=${e2eSandboxDir('komla-e2e-profile')}`,
  ELECTRON_ENTRY,
  ...NO_RESTORE_PROMPT,
];
/** Renderer localStorage key of the one-time pane menu hint. */
const PANE_MENU_HINT_STORAGE_KEY = 'komla:pane-menu-hint';

/** A git name and email for launched apps, so tests don't depend on the host's git config. */
export const E2E_GIT_IDENTITY_ENV = {
  GIT_AUTHOR_NAME: 'E2E',
  GIT_AUTHOR_EMAIL: 'e2e@test.local',
  GIT_COMMITTER_NAME: 'E2E',
  GIT_COMMITTER_EMAIL: 'e2e@test.local',
};

export interface SeedDefaultProjectOptions {
  projectId?: string;
  projectName?: string;
  branchPrefix?: string;
  /** Optional file committed to the seed repo's initial commit. */
  initialFile?: { name: string; content: string };
  /** The app's data directory to seed; SANDBOX_DIR by default. */
  sandboxDir?: string;
}

export interface SeedDefaultProjectResult {
  repoDir: string;
  projectId: string;
}

/**
 * Seeds SANDBOX_DIR (or `sandboxDir`) with a config.json (agentSetupComplete=true), an initialized
 * git repo, and a single project entry pointing at it. Called inside a
 * `seedSandbox` fixture override so it runs after cleanup but before app launch.
 */
export function seedDefaultProject(
  options: SeedDefaultProjectOptions = {}
): SeedDefaultProjectResult {
  const projectId = options.projectId ?? 'e2e-project';
  const projectName = options.projectName ?? 'seed-repo';
  const branchPrefix = options.branchPrefix ?? 'test/';
  const sandboxDir = options.sandboxDir ?? SANDBOX_DIR;

  fs.writeFileSync(
    path.join(sandboxDir, 'config.json'),
    JSON.stringify({
      agentSetupComplete: true,
      usageTelemetryConsentAnswered: true,
      aiHelpersOffDismissed: true,
    })
  );

  const repoDir = path.join(sandboxDir, projectName);
  fs.mkdirSync(repoDir, { recursive: true });

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'E2E',
    GIT_AUTHOR_EMAIL: 'e2e@test.local',
    GIT_COMMITTER_NAME: 'E2E',
    GIT_COMMITTER_EMAIL: 'e2e@test.local',
  };

  const git = (args: string[]): void => {
    execFileSync('git', args, { cwd: repoDir, env: gitEnv });
  };

  git(['init', '-b', 'main']);
  if (options.initialFile) {
    fs.writeFileSync(path.join(repoDir, options.initialFile.name), options.initialFile.content);
    git(['add', '--', options.initialFile.name]);
    git(['commit', '-m', 'init']);
  } else {
    git(['commit', '--allow-empty', '-m', 'init']);
  }

  fs.mkdirSync(path.join(sandboxDir, 'settings'), { recursive: true });
  fs.writeFileSync(
    path.join(sandboxDir, 'settings', 'projects.json'),
    JSON.stringify({
      _version: 1,
      projects: [
        {
          id: projectId,
          name: projectName,
          repositoryPath: repoDir,
          defaultBranchPrefix: branchPrefix,
          createdAt: Date.now(),
          order: 0,
          managed: false,
        },
      ],
    })
  );

  return { repoDir, projectId };
}

/**
 * Launches the built app with this checkout's Electron profile (or `profileDir`), with this
 * process's environment and `env` over it (an undefined value removes a variable), always in test
 * mode on `dataDir`.
 * The fixtures of the *.test.ts files launch through this, so their apps open no native menus,
 * counting them instead: Playwright can't reach one, and an open one holds macOS in its own
 * event loop, so the app couldn't close after the test and its teardown hung. Read the count
 * with nativeMenuCount(). The screenshot, demo and video fixtures still launch on their own.
 * `appRoot` is another checkout whose build to launch instead, as app:screenshot does for a shot
 * of the app before a change.
 */
export async function launchElectronApp(
  env: Record<string, string | undefined> = {},
  dataDir = SANDBOX_DIR,
  profileDir?: string,
  appRoot = REPO_ROOT
): Promise<ElectronApplication> {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...sandboxShellHistory(dataDir),
    ...env,
    KOMLA_DATA_DIR: dataDir,
    NODE_ENV: 'test',
  };
  const launchEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) launchEnv[key] = value;
  }
  const args = profileDir
    ? [
        `--user-data-dir=${profileDir}`,
        path.join(appRoot, 'out', 'main', 'index.js'),
        ...NO_RESTORE_PROMPT,
      ]
    : ELECTRON_ARGS;
  const app = await _electron.launch({
    args,
    env: launchEnv,
    // The app finds its web files from the folder it runs in.
    ...(appRoot === REPO_ROOT ? {} : { cwd: appRoot }),
  });
  try {
    await app.evaluate(({ Menu }) => {
      const state = globalThis as unknown as { komlaE2eNativeMenus: number };
      state.komlaE2eNativeMenus = 0;
      Menu.prototype.popup = () => {
        state.komlaE2eNativeMenus += 1;
      };
    });
  } catch (error) {
    // The caller never gets the app, so nothing else would close it.
    await app.close().catch(() => {});
    throw error;
  }
  return app;
}

/** Playwright quits through app.quit(). Accept the native agent warning only during teardown. */
export async function closeElectronApp(app: ElectronApplication): Promise<void> {
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = new Proxy(dialog.showMessageBoxSync, {
        apply(show, receiver, args) {
          const options = args.at(-1);
          if (options.message === 'Quit Komla?' && options.buttons?.[0] === 'Quit') return 0;
          return Reflect.apply(show, receiver, args);
        },
      });
    });
  } finally {
    await app.close();
  }
}

/** How many native menus, such as a text field's, the app would have opened since it launched. */
export function nativeMenuCount(app: ElectronApplication): Promise<number> {
  return app.evaluate(
    () => (globalThis as unknown as { komlaE2eNativeMenus: number }).komlaE2eNativeMenus
  );
}

/** Launch the Electron app pointed at SANDBOX_DIR. Use for tests that need to
 *  restart the app within a single test (e.g. settings-persistence). */
export async function launchApp(): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await launchElectronApp();
  const window = await firstRendererWindow(app);
  return { app, window };
}

/** The first window once Komla's renderer page has loaded. Since Electron 44,
 *  `firstWindow()` can resolve while the window still shows its blank initial
 *  document; that document's load state is already reached, so the renderer
 *  navigation would then destroy the page under the test. */
export async function firstRendererWindow(app: ElectronApplication): Promise<Page> {
  const window = await app.firstWindow();
  await window.waitForURL(/\/renderer\/index\.html/, { waitUntil: 'domcontentloaded' });
  // The one-time pane menu hint stays until closed, so it would land in screenshots and demos.
  // It is remembered in the Electron profile, which outlives a run, so without this only the
  // profile's first run would show it.
  await window.evaluate((key) => localStorage.setItem(key, 'shown'), PANE_MENU_HINT_STORAGE_KEY);
  return window;
}

interface ElectronAppFixtures {
  /** Extra environment for the launched app; an undefined value removes the variable. */
  appEnv: Record<string, string | undefined>;
  cleanSandbox: void;
  seedSandbox: void;
  electronApp: ElectronApplication;
  appWindow: Page;
}

export const test = base.extend<ElectronAppFixtures>({
  appEnv: [E2E_GIT_IDENTITY_ENV, { option: true }],

  // eslint-disable-next-line no-empty-pattern
  cleanSandbox: async ({}, provide) => {
    fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
    fs.mkdirSync(SANDBOX_DIR, { recursive: true });
    await provide();
  },

  // Override-point: tests that need a pre-launch project seed override this
  // fixture and call seedDefaultProject() inside it. Default is a no-op so
  // tests like app-launch get a truly empty sandbox.
  seedSandbox: async ({ cleanSandbox: _cleanSandbox }, provide) => {
    await provide();
  },

  electronApp: async ({ seedSandbox: _seedSandbox, appEnv }, provide) => {
    const app = await launchElectronApp(appEnv);
    await provide(app);
    await closeElectronApp(app);
  },

  appWindow: async ({ electronApp }, provide) => {
    const window = await firstRendererWindow(electronApp);
    await provide(window);
  },
});

/** Runs git in `cwd` with the E2E git identity env and returns trimmed stdout. */
export function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, ...E2E_GIT_IDENTITY_ENV },
    encoding: 'utf8',
  }).trim();
}

/** Waits for the app's HTTP server to write its port file and returns the port number. */
export async function readServerPort(sandboxDir = SANDBOX_DIR): Promise<number> {
  const portFile = path.join(sandboxDir, 'port');
  for (let attempt = 0; attempt < 40; attempt++) {
    if (fs.existsSync(portFile)) {
      const port = Number(fs.readFileSync(portFile, 'utf8').trim());
      if (Number.isFinite(port) && port > 0) return port;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('HTTP server port file never appeared');
}

/** Waits for the main UI's New Workspace button to appear, optionally dismissing Setup first. */
export async function waitForMainUi(
  page: Page,
  opts: { dismissSetup?: boolean } = {}
): Promise<void> {
  if (opts.dismissSetup) {
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.waitForTimeout(250);
      const setupDialog = page.getByRole('dialog').filter({ hasText: 'Setup' }).first();
      if (await setupDialog.isVisible().catch(() => false)) {
        const doneButton = setupDialog.getByRole('button', { name: 'Done' });
        if (await doneButton.isVisible().catch(() => false)) {
          await doneButton.click();
        }
      }
    }
  }
  await expect(page.getByRole('button', { name: 'New Workspace' }).first()).toBeVisible({
    timeout: 15_000,
  });
}

/** Waits for the main UI and expands the sidebar if it is currently collapsed. */
export async function showSidebar(page: Page): Promise<void> {
  await waitForMainUi(page);
  const expand = page.getByRole('button', { name: 'Expand sidebar' });
  if (await expand.isVisible()) await expand.click();
}

/** Opens the Settings dialog on the Appearance tab (retrying until lazy settings mount). */
export async function openAppearanceTab(page: Page): Promise<void> {
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('open-settings', { detail: 'appearance' }))
    );
    await expect(page.getByRole('dialog').filter({ hasText: 'Theme' }).first()).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 15_000 });
}

export interface CreateWorkspaceOptions {
  /** What readiness condition to wait for after submitting the dialog. Defaults to `'terminal'`. */
  waitFor?: 'terminal' | 'file-panel' | 'workspace-count' | 'provisioned' | 'none';
  /** When `waitFor` is `'file-panel'`, also click `Toggle file panel` to open it. */
  openFilePanel?: boolean;
}

/**
 * Creates a workspace through the New Workspace dialog.
 * Returns the workspace's `workingDirectory` when `waitFor` is `'terminal'` or `'provisioned'`
 * (empty string otherwise).
 */
export async function createWorkspace(
  page: Page,
  branch: string,
  opts: CreateWorkspaceOptions = {}
): Promise<string> {
  const waitFor = opts.waitFor ?? 'terminal';
  const beforeCount =
    waitFor === 'workspace-count'
      ? await page.evaluate(async () => (await window.api.getWorkspaces()).length)
      : 0;

  const newWorkspace = page.getByRole('button', { name: 'New Workspace' }).first();
  await expect(newWorkspace).toBeVisible({ timeout: 15_000 });
  await newWorkspace.click();
  const dialog = page.getByRole('dialog', { name: 'Create Workspace' });
  await dialog.locator('input[placeholder$="swift-fox"]').fill(branch);
  // The sandbox seeds no agent preset, so the submit button reads "Create" rather than "Launch".
  await dialog.getByRole('button', { name: /^(Launch|Create)/ }).click();

  if (waitFor === 'none') return '';

  if (waitFor === 'file-panel') {
    const toggle = page.getByRole('button', { name: 'Toggle file panel' });
    if (opts.openFilePanel) {
      await toggle.click({ timeout: 20_000 });
    } else {
      await expect(toggle).toBeVisible({ timeout: 20_000 });
    }
    return '';
  }

  if (waitFor === 'workspace-count') {
    await expect
      .poll(async () => page.evaluate(async () => (await window.api.getWorkspaces()).length))
      .toBe(beforeCount + 1);
    return '';
  }

  if (waitFor === 'provisioned') {
    await expect(dialog).toBeHidden();
    let dir = '';
    await expect
      .poll(async () => {
        const ws = await page.evaluate(
          async (name) => (await window.api.getWorkspaces()).find((w) => w.branchName === name),
          branch
        );
        dir = ws && !ws.provisioning && !ws.provisionError ? ws.workingDirectory : '';
        return dir !== '';
      })
      .toBe(true);
    return dir;
  }

  // Default: 'terminal'
  await expect(page.locator('.xterm').filter({ visible: true })).toHaveCount(1, {
    timeout: 10_000,
  });
  return page.evaluate(
    async (name) =>
      (await window.api.getWorkspaces()).find((w) => w.branchName === name)?.workingDirectory ?? '',
    branch
  );
}

/** Creates a worktree workspace via `window.api.createWorkspace` and waits until provisioned. */
export async function createWorkspaceViaApi(
  page: Page,
  branchName: string,
  extra: { projectId?: string; startFromOrigin?: boolean } = {}
): Promise<{ id: string; dir: string }> {
  const { projectId = 'e2e-project', ...options } = extra;
  const created = await page.evaluate(
    async ({ name, projId, opts }) =>
      window.api.createWorkspace({
        mode: 'worktree',
        projectId: projId,
        branchName: name,
        useExactBranchName: true,
        ...opts,
      }),
    { name: branchName, projId: projectId, opts: options }
  );
  expect(created).not.toHaveProperty('__workspaceCreateError');
  let workspace: { id: string; dir: string } | undefined;
  await expect
    .poll(async () => {
      const state = await page.evaluate(async (name) => {
        const ws = (await window.api.getWorkspaces()).find((w) => w.branchName === name);
        return ws
          ? {
              id: ws.id,
              dir: ws.workingDirectory,
              provisioning: ws.provisioning ?? false,
              provisionError: ws.provisionError ?? null,
            }
          : null;
      }, branchName);
      if (state && !state.provisioning && !state.provisionError) {
        workspace = { id: state.id, dir: state.dir };
      }
      return state && { provisioning: state.provisioning, provisionError: state.provisionError };
    })
    .toEqual({ provisioning: false, provisionError: null });
  return workspace!;
}

export { expect, type Page };
