import type { BrowserType, ElectronApplication, Page, expect } from '@playwright/test';

/** What a `--steps` file's default export gets. */
export interface StepContext {
  app: ElectronApplication;
  /** Playwright's expect, to wait on state; a steps file outside the repo can't import it. */
  expect: typeof expect;
  /** Playwright's Chromium, for a page outside the app. Not to be imported either: a steps file
   *  from another checkout would load a second Playwright, which refuses to run. */
  chromium: BrowserType;
  /** The app's window. Not `window`, which would hide the renderer's own in `page.evaluate()`. */
  page: Page;
  /** The seeded project's repository, or undefined with `--empty`. */
  repoDir: string | undefined;
  /** The workspace's folder with `--workspace`, or undefined. */
  workspaceDir: string | undefined;
  /** Saves a screenshot of the window now, or of `of`, another page such as the remote web app's
   *  (remote-web.ts), as `<out>-<name>.png`, and returns its path. `failed` is kept for the shot
   *  taken when a step fails, and with --before, `before` and `before-…` for the old app's. */
  shot: (name: string, of?: Page) => Promise<string>;
}

/**
 * A `--steps` file default-exports one of these, to bring the app to the state to capture:
 *
 * ```ts
 * import type { Steps } from './e2e/app-screenshot/steps';
 *
 * const steps: Steps = async ({ page, expect, shot }) => {
 *   await page.getByRole('button', { name: 'Settings' }).click();
 *   await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
 *   await shot('menu');
 * };
 * export default steps;
 * ```
 *
 * Wait for what a click opens with `expect` before a shot: the tool waits only until the page has
 * stopped changing for half a second. The final state is always captured after it returns. Find controls by role and name
 * (`getByRole('treeitem', { name: 'README.md' })`): text can be split across elements or hidden.
 *
 * The app runs with a home folder of its own. To run a logged-in agent there, copy its login files
 * in rather than symlinking a folder such as `~/.claude`: the app writes its hooks into that
 * folder, and through a symlink they'd land in the real one, pointing at a sandbox about to go.
 */
export type Steps = (context: StepContext) => Promise<void>;
