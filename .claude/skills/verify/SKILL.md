---
name: verify
description: Run Komla from this checkout and check a change in it, end to end. Use whenever you need to launch, click through or screenshot the desktop app or the phone web app (remote-web), try the native CLI or companion, reproduce a bug, choose which tests to run, or take before/after shots, while building and as the final proof. `npm run verify` is only its checks part.
---

# Verify a change in Komla

Two halves, and a change usually needs both:

- **Checks:** `npm run verify` runs what CI would for the files you changed and prints the slower
  ones left to run by hand. It never opens the app.
  - Locally (when `CI` is unset), it auto-formats (`npm run format` / `npm run format:native`)
    instead of failing on `format:check` — if you already committed, amend or commit any formatting
    changes it wrote. In CI, or with `--check` / `--no-fix`, it runs strict format checks (`--fix`
    forces auto-formatting).
  - A code change runs all of `npm test`, several minutes, so while building use
    `npm run verify -- --quick`: only the tests that import what changed.
  - Base-ref resolution automatically picks the closer of `main` and `origin/main` (or whichever
    exists in a worktree); pass `--base <ref>` to compare against another ref, or `--dry-run` to
    list the commands without running them.
- **Seeing it:** `npm run app:screenshot` launches the built app on a throwaway sandbox, drives it
  and saves PNGs. Open them and look; a run that passes only means the clicks worked.

## Before you start

You are probably inside a Komla terminal. The commands here clear the environment that leads back to
the user's running app (`scripts/outer-komla-env.mjs`); a script of your own that starts Komla must too.

A worktree gets its `node_modules` from a store its siblings share, on the first npm script. If that
says there is none for this lockfile, run `npm install`.

## See the desktop app

```bash
npm run app:screenshot -- --workspace --click Settings --click Settings --out <temp folder>/settings.png
```

The first click opens the gear's menu, the second picks Settings in it.

- It builds when sources changed, needs no display (`xvfb` on Linux), and closes the app and deletes
  the sandbox itself. Each run has its own, so worktrees can run at once. `--help` lists the options.
- **Seeded:** a project `seed-repo` with one commit; `--workspace` opens a worktree workspace with a
  shell. `--empty` gives the first-run setup wizard. The desktop app has no sign-in.
- **Any other state:** write a `--steps` file, outside the repo unless it's worth keeping. Its API and
  an example are in `e2e/app-screenshot/steps.ts`. Click as a user would, edit files in
  `workspaceDir`, or call `window.api` in `page.evaluate()` to set things up, as
  `e2e/app-screenshot/performance.ts` does to open many workspaces, with a `page.reload()` after.
  For agent states such as "needs input", post to the notify API as `e2e/http-notify.test.ts` does,
  on the port in the `port` file beside `repoDir`; no agent has to run.
- **When a step fails,** look at the `<out>-failed.png` it saves.
- **Behaviour, not looks:** use `expect` in the steps file, and turn what's worth keeping into an e2e
  test (`e2e/README.md`).

To use the app by hand, `HOME=$(mktemp -d) npm run dev:fresh` starts it on empty throwaway data until
Ctrl+C (`kill -INT -- -<process group>` from a script). Keep the `HOME`: setting up an agent in the
app writes hooks into `~/.claude` and the like. On a Linux host without a display, put `xvfb-run -a`
before `npm`, or see `docs/LINUX-TESTING.md` to view it.

## See the phone web app (`remote-web/`)

```bash
npm run app:screenshot -- --workspace --steps e2e/app-screenshot/remote-web.ts --out <temp folder>/remote.png
```

This pairs a phone-sized Chromium with the sandboxed app, signs in with a virtual passkey, and saves
`remote-phone.png`. No phone, Tailscale or real passkey is needed. For another view, call
`openPhone()` from that file in your own steps file. If Chromium is missing, run
`npx playwright install chromium --only-shell`.

## Which checks

| Change | Besides `npm run verify` |
| --- | --- |
| `src/renderer/`, `src/preload/` | Screenshots, and the e2e tests of that area |
| `src/main/` | The e2e tests of that area, or a steps file that uses the feature |
| `remote-web/` | Phone screenshots |
| `packages/remote-protocol/` | Phone screenshots, which use the real protocol |
| `native/` (CLI and SSH companion) | `npm run build:native`, then `e2e/terminal-run.test.ts`, `e2e/setup-panes.test.ts` and `e2e/launch-command.test.ts`, which skip without that build |
| SSH workspaces | `npm run test:integration`; needs Docker and the build above (`tests/integration/ssh-workspace/README.md`) |
| `package-lock.json` | All of `npm run test:e2e` |
| Terminal or switching speed | `docs/PERFORMANCE-DIAGNOSTICS.md` |
| Only docs | Nothing to run |

One e2e file, after `npm run build`; drop `xvfb-run -a` on macOS:

```bash
KOMLA_E2E_HIDE_WINDOWS=1 xvfb-run -a npx playwright test --config e2e/playwright.config.ts e2e/git-diff.test.ts
```

Always name `e2e/*.test.ts` files: a bare run also records the marketing videos and screenshots.
Run one e2e command at a time per checkout, since its tests share a sandbox, and nothing heavy beside
it: a timeout under load isn't a failure until it also fails alone.

If a check fails, run it in a temporary worktree of the base, beside this one, before calling the
failure old or the host's fault.

## Before/after shots

Add `--before main` to any `app:screenshot` command, or `--before HEAD` for only uncommitted edits:

```bash
npm run app:screenshot -- --workspace --before main --out <temp folder>/sidebar.png
```

It saves `sidebar.png` as usual, then builds the app as it was where the branch left `main`, in a
temporary worktree beside this one, and saves the same shots of it as `sidebar-before.png` (and
`sidebar-before-<name>.png` for a named one). This checkout's steps file drives both, and both use its
built CLI, so a `native/` change doesn't show. Compare them
yourself, or with the `before-after` skill if you have it. Without a change they match pixel for pixel.

## Don't touch, don't spend

- **The user's Komla:** never stop it, or read or write `~/.komla` (`~/.komla-dev` is their dev copy,
  which `npm run dev` uses). Kill only processes you started, by pid.
- **A `komla` CLI you built finds the running app** through its port file, even with the environment
  cleared. Outside a sandboxed app's terminal, run only `--help` and `version`; prove the rest with
  the Rust tests (`npm run test:native`) and the e2e tests above.
- **Agents cost money:** don't start a real one or copy logins into a sandbox unless the user asks.
  `e2e/videos/scripted-agent.mjs` is a free look-alike.
- **Not for verifying:** `npm run release`, `screenshots*`, `videos`, `demo`. They make release and
  marketing files, some over tracked ones.
