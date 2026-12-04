# End-to-end tests

Playwright tests that launch the **built** Electron app (`out/main/index.js`) and drive its UI. `npm run test:e2e` builds first; a single file with `npx playwright test --config e2e/playwright.config.ts <file>` doesn't, so run `npm run build` after changing app code.

## Seeing a change

`npm run app:screenshot` saves a screenshot of the app as this checkout builds it, rebuilding first when the sources are newer than the build. Add `--workspace` to open a workspace, `--click <name>` (repeatable) to click through to a view, or `--steps <file.ts>` for anything more, with `shot('name')` for each state worth keeping; `--help` lists the rest. It runs `app-screenshot/app-screenshot.shot.ts` on a sandbox of its own, so it doesn't touch the suite's, and saves what the window showed if a step fails.

## Conventions

- **Fixtures:** import `test` and `expect` from `./electron-app`, which gives you `electronApp` and `appWindow` with the sandbox set up and torn down. A file that needs a fixture of its own launches the app with `launchElectronApp()`; `tests/repo/` rejects any other launch in a `*.test.ts` file.
- **Seeding:** override `seedSandbox` and call `seedDefaultProject()` when a test needs the standard project and git repository. Give each file a distinct `branchPrefix`; use `initialFile` when the seed commit needs a tracked file. `git-diff.test.ts` and the fixture are the examples to follow.
- **Sandbox:** `SANDBOX_DIR` is wiped before every test, so assume no prior state. Each checkout has its own sandbox and Electron profile, so parallel worktrees' runs don't collide; name other sandboxes with `e2eSandboxDir()`. The screenshot, demo and video fixtures still share sandboxes and the default profile, so run those one at a time, and keep the serial runner configuration.
- **Helpers:** `agent-profiles.ts`, `demo-fixtures.ts` and `screenshot-fixtures.ts`; use them rather than re-implementing setup.

## Reliable tests

The release runs the whole suite serially with `KOMLA_E2E_HIDE_WINDOWS=1` and stops at the first red run, so a test that passes alone but not under the full suite's load blocks it.

- **Wait on state, not time.** Use a retrying assertion (`expect(locator).toHaveCount()`, `toBeFocused()`, `expect.poll()`) instead of `waitForTimeout()` followed by a one-shot `count()`, `isVisible()` or `boundingBox()`. A fixed wait is only for checking that something *doesn't* happen, with a comment saying so.
- **Wait for data a menu or list loads** before acting on its items: the keyboard can land on an item that the loaded data removes or moves.
- **Keep the pointer off a menu in keyboard tests** (`mouse.move(0, 0)`): Radix focuses the item under the pointer, so items that move under it take the focus.
- **Wait for the render after a pointer gesture.** A drag's last moves can still be on their way when `mouse.up()` returns; poll the box you measure.
- **Native menus never open in `*.test.ts` runs**: count them with `nativeMenuCount()`. The screenshot, demo and video fixtures launch on their own, so a right-click in a plain text field there opens a real one.
- **Before landing a new or changed test,** run it several times (`--repeat-each=5`), then in a full `npm run test:e2e` run with `KOMLA_E2E_HIDE_WINDOWS=1`, as the release does.

Screenshots, demos and the README image: [`screenshots/README.md`](screenshots/README.md). Landing videos: [`videos/README.md`](videos/README.md).
