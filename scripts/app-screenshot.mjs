#!/usr/bin/env node
// Screenshots the app as this checkout builds it, to see a change working:
//
//   npm run app:screenshot -- [--workspace] [--click <name>]... [--steps <file.ts>]
//                             [--theme light|dark] [--size 1280x800] [--empty] [--out <file.png>]
//                             [--before <ref>]
//
// It launches the built app on a sandbox of its own with a seeded project (or, with --empty, the
// setup wizard), opens a workspace with --workspace, clicks each --click target by accessible name
// or text, runs a --steps file (see e2e/app-screenshot/steps.ts), and saves the window. It builds
// first when what the build reads (sources, resources, config, dependencies) changed since it last
// finished, and uses xvfb-run on Linux with no display. --build forces a build; --no-build skips it.
// --before <ref> takes the same shots of the app as it was where this branch left <ref>, too.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** One file of each part of the build; the oldest is when it last finished. */
const OUTPUTS = ['out/main/index.js', 'out/preload/index.cjs', 'out/renderer/index.html'];
/**
 * What `npm run build` reads: the sources (src/ also imports packages/sdk/src), the resources it
 * copies, its configs and the scripts they run, .env, and the dependencies.
 */
const INPUTS = [
  'src',
  'packages/remote-protocol/src',
  'packages/sdk/src',
  'remote-web/web',
  'remote-web/vite.web.config.ts',
  'resources',
  'electron.vite.config.ts',
  'scripts/third-party-licenses.mjs',
  '.env',
  'package.json',
  'package-lock.json',
];

const USAGE = `usage: npm run app:screenshot -- [options]
  --workspace          open a worktree workspace on the seeded project first
  --click <name>       click a button, menu item, tab or link with this name, else this exact
                       text; repeat for several, in order
  --steps <file.ts>    run this file's default export ({ app, page, shot, ... }) to get to the
                       state to capture; shot('name') saves extra screenshots (e2e/app-screenshot/steps.ts)
  --theme light|dark   dark by default
  --size <W>x<H>       the window's size, 1280x800 by default
  --empty              start on an empty data folder (the setup wizard) instead of a project
  --before <ref>       also take the same shots of the app before this branch's changes: where it
                       left <ref>, such as main, or HEAD for only the uncommitted ones. They are
                       saved as <out>-before.png and <out>-before-<name>.png
  --out <file.png>     where to save it; a new file in the temp folder by default
  --build, --no-build  always or never build first; by default, build when sources are newer`;

/**
 * Options from the command line, or `{ error }`. `now` names the default output file, and paths
 * resolve against `cwd`: where the command was typed, which npm passes in INIT_CWD.
 * @param {string[]} argv
 * @param {Date} now
 * @param {string} cwd
 */
export function parseArgs(argv, now = new Date(), cwd = process.env.INIT_CWD ?? process.cwd()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const options = {
    out: join(tmpdir(), 'komla-app-screenshots', `${stamp}.png`),
    theme: 'dark',
    size: [1280, 800],
    empty: false,
    workspace: false,
    clicks: [],
    steps: null,
    before: null,
    build: 'auto',
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const value = () => {
      const next = argv[++index];
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`);
      return next;
    };
    try {
      switch (flag) {
        case '--workspace':
          options.workspace = true;
          break;
        case '--empty':
          options.empty = true;
          break;
        case '--click':
          options.clicks.push(value());
          break;
        case '--steps':
          options.steps = resolve(cwd, value());
          break;
        case '--before':
          options.before = value();
          break;
        case '--out':
          options.out = resolve(cwd, value());
          if (!/\.png$/i.test(options.out)) throw new Error('--out must name a .png file');
          break;
        case '--theme': {
          const theme = value();
          if (theme !== 'light' && theme !== 'dark') throw new Error('--theme is light or dark');
          options.theme = theme;
          break;
        }
        case '--size': {
          const match = /^(\d+)x(\d+)$/.exec(value());
          const [width, height] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
          // Up to the virtual screen xvfb-run gets below.
          if (width < 400 || height < 300 || width > 3840 || height > 2400) {
            throw new Error(
              '--size is <width>x<height> from 400x300 to 3840x2400, such as 1280x800'
            );
          }
          options.size = [width, height];
          break;
        }
        case '--build':
          options.build = 'always';
          break;
        case '--no-build':
          options.build = 'never';
          break;
        case '--help':
        case '-h':
          return { help: true };
        default:
          throw new Error(`unknown option ${flag}`);
      }
    } catch (error) {
      return { error: error.message };
    }
  }
  if (options.empty && options.workspace) {
    return { error: '--workspace needs the seeded project, so it cannot go with --empty' };
  }
  return options;
}

/**
 * Whether to build before launching: always, never, or when a source is newer than the build.
 * @param {'auto' | 'always' | 'never'} mode
 * @param {number | null} builtAt the build's modification time, or null when there is none
 * @param {number} newestSource the newest source file's modification time
 */
export function needsBuild(mode, builtAt, newestSource) {
  if (mode === 'never') return false;
  return mode === 'always' || builtAt === null || newestSource > builtAt;
}

/**
 * The newest modification time under `path`, counting folders too, since deleting or renaming a
 * file changes only its folder's.
 */
function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of readdirSync(path)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    newest = Math.max(newest, newestMtime(join(path, entry)));
  }
  return newest;
}

/** When the build last finished, or null when a part of it is missing. */
function builtAt() {
  const times = OUTPUTS.map((file) => join(ROOT, file)).map((file) =>
    existsSync(file) ? lstatSync(file).mtimeMs : null
  );
  return times.includes(null) ? null : Math.min(...times);
}

/** The command run() has started, and the signal that asked this process to stop, if any. */
let running = null;
let stoppedBy = null;
/** Whether each command gets a process group of its own, which Windows has no such thing as. */
const GROUPS = process.platform !== 'win32';

/** Sends a signal to the running command and all it started; false when none of them is left. */
function signalRunning(signal) {
  try {
    return GROUPS ? process.kill(-running.pid, signal) : running.kill(signal);
  } catch {
    return false;
  }
}

/**
 * Asked to stop, ends the running command as Ctrl+C would. A signal to this process alone would
 * otherwise leave the app, or the display xvfb-run started for it, running with nothing to end it.
 */
function stop(signal) {
  if (stoppedBy) return;
  stoppedBy = signal;
  if (running) signalRunning('SIGINT');
}

/** Waits until all the stopped command started is gone, insisting on it after a few seconds. */
async function untilGone() {
  const started = Date.now();
  while (GROUPS && signalRunning(0)) {
    const waited = Date.now() - started;
    if (waited > 10_000) return;
    if (waited > 3_000) signalRunning(waited > 6_000 ? 'SIGKILL' : 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Resolves with a command's exit status, or null when this process was asked to stop. */
async function run(command, args, env = process.env, cwd = ROOT) {
  if (stoppedBy) return null;
  const status = await new Promise((done) => {
    running = spawn(command, args, {
      cwd,
      env,
      stdio: 'inherit',
      detached: GROUPS,
      // npm and npx are .cmd files on Windows, which need a shell. It joins the arguments
      // unquoted, so a command given a path, which can hold a space, runs without one.
      shell: process.platform === 'win32' && (command === 'npm' || command === 'npx'),
    });
    running.on('error', () => done(1));
    running.on('close', done);
  });
  if (stoppedBy) await untilGone();
  running = null;
  return stoppedBy ? null : status;
}

async function main(argv) {
  const options = parseArgs(argv);
  if ('help' in options) {
    console.log(USAGE);
    return 0;
  }
  if ('error' in options) {
    console.error(`app:screenshot: ${options.error}\n\n${USAGE}`);
    return 2;
  }
  if (options.steps && !existsSync(options.steps)) {
    console.error(`app:screenshot: no steps file at ${options.steps}`);
    return 2;
  }

  const built = builtAt();
  const newestInput = Math.max(...INPUTS.map((path) => newestMtime(join(ROOT, path))));
  if (needsBuild(options.build, built, newestInput)) {
    console.log(
      options.build === 'always'
        ? 'app:screenshot: building, as --build asks'
        : 'app:screenshot: building, as the sources changed since the last build'
    );
    if ((await run('npm', ['run', 'build'])) !== 0) return 1;
  } else if (built === null) {
    console.error('app:screenshot: there is no build to launch; drop --no-build');
    return 1;
  }

  if (!options.before) return shoot(options, ROOT);
  let base;
  try {
    base = execFileSync('git', ['merge-base', options.before, 'HEAD'], {
      cwd: ROOT,
      encoding: 'utf8',
    }).trim();
  } catch {
    console.error(`app:screenshot: --before found no commit this branch shares with it`);
    return 2;
  }
  return (await shoot(options, ROOT)) || shootBefore(options, base);
}

/**
 * Takes the same shots of the app as `base` builds it, in a temporary worktree. Only the app is
 * the old one: this checkout's tooling and steps file drive it, so a new steps file works too.
 */
async function shootBefore(options, base) {
  // Beside this checkout, where scripts/worktree-deps.cjs finds the node_modules they share.
  const root = mkdtempSync(join(dirname(ROOT), `before-${basename(ROOT)}-`));
  // npm hands its settings to the scripts it runs, and refuses this one for an install.
  const env = { ...process.env };
  delete env.npm_config_allow_scripts;
  try {
    console.log(`app:screenshot: building the app as of ${base.slice(0, 8)}, for the before shots`);
    if ((await run('git', ['worktree', 'add', '--quiet', '--detach', root, base])) !== 0) return 1;
    // What git ignores but this checkout's app uses: the build's settings and the built CLI. The
    // CLI is this checkout's on both sides, as building the old one takes minutes.
    for (const path of ['.env', 'native/artifacts']) {
      if (existsSync(join(ROOT, path))) {
        cpSync(join(ROOT, path), join(root, path), { recursive: true });
      }
    }
    const deps = await run('node', ['scripts/worktree-deps.cjs', 'setup'], env, root);
    if (deps !== 0 && (await run('npm', ['install'], env, root)) !== 0) return 1;
    if ((await run('npm', ['run', 'build'], env, root)) !== 0) return 1;
    return await shoot({ ...options, out: options.out.replace(/\.png$/i, '-before.png') }, root);
  } finally {
    const git = (...args) => spawnSync('git', args, { cwd: ROOT, stdio: 'inherit' });
    if (git('worktree', 'remove', '--force', root).status !== 0) {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 });
      git('worktree', 'prune');
    }
  }
}

/** Launches the app built in `appRoot`, takes the shots and prints them; returns an exit status. */
async function shoot(options, appRoot) {
  const resultFile = join(mkdtempSync(join(tmpdir(), 'komla-app-screenshot-')), 'taken.json');
  const env = {
    ...process.env,
    KOMLA_APP_SCREENSHOT: JSON.stringify({ ...options, appRoot, resultFile }),
    // Its native modules are built for its own Electron. Set here, as Playwright's executablePath
    // would drop the Chromium flags it launches this checkout's with, and change the rendering.
    ...(appRoot === ROOT
      ? {}
      : { ELECTRON_OVERRIDE_DIST_PATH: join(appRoot, 'node_modules', 'electron', 'dist') }),
  };
  const playwright = ['playwright', 'test', '--config', 'e2e/app-screenshot/playwright.config.ts'];
  const headless =
    process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  let status;
  if (headless) {
    if (spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' }).error) {
      console.error(
        'app:screenshot: no display and no xvfb-run; install xvfb, or run with a display'
      );
      return 1;
    }
    // Big enough for a 2x window, so nothing is cut off.
    status = await run(
      'xvfb-run',
      ['-a', '-s', '-screen 0 3840x2400x24', 'npx', ...playwright],
      env
    );
  } else {
    status = await run('npx', playwright, env);
  }

  const taken = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : [];
  rmSync(dirname(resultFile), { recursive: true, force: true });
  for (const file of taken) console.log(`app:screenshot: saved ${file}`);
  if (headless && taken.length > 0) {
    console.log('app:screenshot: running under Xvfb. WebGL may use software rendering.');
  }
  return status === 0 ? 0 : 1;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, stop);
  process.exit(await main(process.argv.slice(2)));
}
