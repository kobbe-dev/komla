// Run by scripts/app-screenshot.mjs (`npm run app:screenshot`), which builds the app when its
// sources are newer than out/ and passes its options in KOMLA_APP_SCREENSHOT. Not part of the e2e
// suite.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

import {
  chromium,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from '@playwright/test';

import {
  E2E_GIT_IDENTITY_ENV,
  closeElectronApp,
  firstRendererWindow,
  launchElectronApp,
  seedDefaultProject,
} from '../electron-app';
import { restoreHookFiles, snapshotHookFiles } from './sandbox-hooks';
import type { Steps } from './steps';

interface Options {
  /** Where the final screenshot goes; shots from steps go next to it as `<out>-<name>.png`. */
  out: string;
  theme: 'dark' | 'light';
  size: [number, number];
  /** Launch on an empty data folder (the setup wizard) instead of one with a project. */
  empty: boolean;
  /** Open a worktree workspace on the seeded project before the steps. */
  workspace: boolean;
  /** Accessible names or texts to click, in order, before the steps. */
  clicks: string[];
  /** Absolute path of a module default-exporting a Steps function. */
  steps: string | null;
  /** Where to write the JSON list of screenshots taken, for the CLI to print. */
  resultFile: string;
}

const options = JSON.parse(process.env.KOMLA_APP_SCREENSHOT ?? 'null') as Options | null;
const PROJECT_ID = 'e2e-project';
const WORKSPACE_BRANCH = 'shot/preview';
/** The name of the shot saved when something fails, so a step can't take it. */
const FAILED = 'failed';

/**
 * Clicks the visible control with this accessible name: an exact name before a partial one, and
 * among those what opens on top (a menu item, then an option or tab) before a button or link, with
 * exact text last. Waits for one to show up, as long as Playwright's action timeout.
 */
async function clickByName(page: Page, name: string): Promise<void> {
  const roles = ['menuitem', 'option', 'tab', 'button', 'link'] as const;
  const candidates: Locator[] = [
    ...roles.map((role) => page.getByRole(role, { name, exact: true })),
    page.getByText(name, { exact: true }),
    ...roles.map((role) => page.getByRole(role, { name })),
  ].map((locator) => locator.filter({ visible: true }));
  const any = candidates.reduce((all, locator) => all.or(locator));
  // What matched can go before it's clicked (a menu re-rendering), so wait for one again then.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await any.first().waitFor();
    } catch (error) {
      throw new Error(`--click: found nothing visible named "${name}" to click`, { cause: error });
    }
    for (const locator of candidates) {
      if ((await locator.count()) > 0) {
        await locator.first().click();
        return;
      }
    }
  }
  throw new Error(`--click: "${name}" kept going away before it could be clicked`);
}

/**
 * How long the page must go without a DOM change or request to count as settled. The Settings
 * dialog, for one, changes nothing for about 330ms between loading its code and rendering, while
 * it reads the settings.
 */
const QUIET_MS = 500;

/** Resolves once the page's DOM hasn't changed for `QUIET_MS`, or after 5s. */
async function domQuiet(page: Page): Promise<void> {
  await page.evaluate(
    (quietMs) =>
      new Promise<void>((resolve) => {
        let timer = setTimeout(done, quietMs);
        const observer = new MutationObserver(() => {
          clearTimeout(timer);
          timer = setTimeout(done, quietMs);
        });
        const limit = setTimeout(done, 5_000);
        function done(): void {
          observer.disconnect();
          clearTimeout(timer);
          clearTimeout(limit);
          resolve();
        }
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      }),
    QUIET_MS
  );
}

/**
 * Tracks the page's requests, to wait until it has nothing loading and its DOM has stopped
 * changing, so a view a click opens has rendered. Work it can't see, such as a slow IPC call,
 * can outlast that: a --steps file waits for such a view with `expect`.
 */
function quietWatcher(page: Page): () => Promise<void> {
  let inFlight = 0;
  let lastActivity = Date.now();
  page.on('request', () => {
    inFlight++;
    lastActivity = Date.now();
  });
  const settled = (): void => {
    inFlight = Math.max(0, inFlight - 1);
    lastActivity = Date.now();
  };
  page.on('requestfinished', settled);
  page.on('requestfailed', settled);
  return async () => {
    const deadline = Date.now() + 10_000;
    do {
      await domQuiet(page);
    } while ((inFlight > 0 || Date.now() - lastActivity < QUIET_MS) && Date.now() < deadline);
  };
}

/** Waits until web fonts have loaded and two frames have painted, so text and layout are final. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

/**
 * This process's environment without what ties it to a Komla it may be running inside, such as
 * an agent's pane: its API, MCP and notify addresses, workspace and terminal, and tmux.
 */
function detachedFromOuterKomla(): Record<string, undefined> {
  return Object.fromEntries(
    Object.keys(process.env)
      .filter((key) => key.startsWith('KOMLA_') || key === 'TMUX' || key === 'TMUX_PANE')
      .map((key) => [key, undefined])
  );
}

test.skip(!options, 'run through `npm run app:screenshot`');

test('app screenshot', async () => {
  test.setTimeout(120_000);
  const { out, theme, size, empty, workspace, clicks, steps, resultFile } = options!;
  const named = (name: string): string =>
    name ? out.replace(/\.png$/i, () => `-${name}.png`) : out;

  // A sandbox and Electron profile of each run's own, so runs at once, and the e2e suite, never
  // share state.
  const sandbox = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'komla-app-screenshot-'));
  // The app installs agent hooks that call into the sandbox. A steps file can let them reach the
  // real home, as by symlinking ~/.claude in for a logged-in agent, where they'd replace the real
  // Komla's hooks and fail every agent session once the sandbox goes; put those files back after.
  const hookFiles = snapshotHookFiles(os.homedir());
  const taken: string[] = [];
  let app: ElectronApplication | undefined;
  let page: Page | undefined;
  try {
    const repoDir = empty
      ? undefined
      : seedDefaultProject({
          sandboxDir: sandbox,
          projectId: PROJECT_ID,
          branchPrefix: 'shot/',
          initialFile: { name: 'README.md', content: '# seed-repo\n' },
        }).repoDir;

    // theme.json's palette decides the colors; frost is the light one in palette-presets.ts.
    fs.mkdirSync(path.join(sandbox, 'settings'), { recursive: true });
    fs.writeFileSync(
      path.join(sandbox, 'settings', 'theme.json'),
      JSON.stringify({ mode: 'dark', palette: theme === 'light' ? 'frost' : 'default' })
    );

    // A home of its own, so the shot doesn't depend on this machine's agents, shell setup or name.
    const home = path.join(sandbox, 'home');
    fs.mkdirSync(home, { recursive: true });
    // The system's startup files set a prompt over PS1 below, with the computer's name and this
    // run's sandbox path in it, which would make every pair of shots differ.
    for (const [file, line] of [
      ['.bashrc', "PS1='$ '"],
      ['.bash_profile', "PS1='$ '"],
      ['.zshrc', "PROMPT='$ '"],
    ]) {
      fs.writeFileSync(path.join(home, file), `${line}\n`);
    }
    app = await launchElectronApp(
      {
        ...detachedFromOuterKomla(),
        ...E2E_GIT_IDENTITY_ENV,
        // Off screen and without taking focus where the OS allows it (not Linux, which has no
        // display under xvfb-run anyway), so a run doesn't take the keyboard from the user.
        KOMLA_E2E_HIDE_WINDOWS: '1',
        HOME: home,
        USERPROFILE: home,
        PS1: '$ ',
        ZDOTDIR: home,
      },
      sandbox,
      path.join(sandbox, 'electron-profile')
    );
    page = await firstRendererWindow(app);
    // A step waiting on something that never shows fails in seconds, with its -failed.png, rather
    // than at the test's timeout. (The config's actionTimeout doesn't reach an Electron window.)
    page.setDefaultTimeout(10_000);
    const quiet = quietWatcher(page);
    await app.evaluate(({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0].setSize(width, height);
    }, size);
    // The app has mounted once it shows a control: the start view, or the setup wizard.
    const ready = empty
      ? page.getByRole('button').filter({ visible: true }).first()
      : page.getByRole('button', { name: 'New Workspace' }).first();
    await expect(ready).toBeVisible({ timeout: 30_000 });

    let workspaceDir: string | undefined;
    if (workspace) {
      // As a person would: open the sidebar, then create the workspace from its dialog.
      const expand = page.getByRole('button', { name: 'Expand sidebar' });
      if (await expand.isVisible()) await expand.click();
      await page.getByRole('button', { name: 'New Workspace' }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Create Workspace' });
      await dialog.locator('input[placeholder$="swift-fox"]').fill(WORKSPACE_BRANCH);
      await dialog.getByRole('button', { name: /^(Launch|Create)/ }).click();
      await expect(page.getByRole('button', { name: 'Toggle file panel' })).toBeVisible({
        timeout: 30_000,
      });
      workspaceDir = await page.evaluate(
        async (branch) =>
          (await window.api.getWorkspaces()).find((each) => each.branchName === branch)
            ?.workingDirectory,
        WORKSPACE_BRANCH
      );
    }

    const shown = page;
    const shot = async (name: string, of: Page = shown): Promise<string> => {
      if (name === FAILED) throw new Error(`shot('${FAILED}') is kept for when a step fails`);
      const file = named(name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await settle(of);
      await of.screenshot({ path: file, animations: 'disabled' });
      taken.push(file);
      return file;
    };

    for (const name of clicks) {
      await clickByName(page, name);
      // Let what the click opens, such as a menu, render before the next click looks for it.
      await quiet();
    }
    if (steps) {
      // A file outside e2e/ loads as CommonJS, so its default export can arrive one level down.
      const module = (await import(pathToFileURL(steps).href)) as {
        default?: Steps | { default?: Steps };
      };
      const run = typeof module.default === 'function' ? module.default : module.default?.default;
      if (typeof run !== 'function') {
        throw new Error(`--steps: ${steps} has no default export to run`);
      }
      await run({ app, chromium, expect, page, repoDir, workspaceDir, shot });
    }
    await shot('');
  } catch (error) {
    // What the window showed when it went wrong, to see why.
    if (page) {
      const file = named(FAILED);
      await page.screenshot({ path: file }).then(
        () => taken.push(file),
        () => {}
      );
    }
    throw error;
  } finally {
    try {
      fs.writeFileSync(resultFile, JSON.stringify(taken));
      if (app) await closeElectronApp(app);
    } finally {
      for (const file of restoreHookFiles(hookFiles, sandbox)) {
        console.warn(`app:screenshot: put back ${file}, which this run's hooks reached`);
      }
      // Windows can hold the profile's or worktree's files a moment after the app exits; a
      // sandbox left behind in the temp folder isn't worth failing a run that took its shots.
      try {
        fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (error) {
        console.warn(`app:screenshot: couldn't remove ${sandbox}: ${String(error)}`);
      }
    }
  }
});
