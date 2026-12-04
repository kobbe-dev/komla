#!/usr/bin/env node
// Screenshots the app as this checkout builds it, to see a change working:
//
//   npm run app:screenshot -- [--workspace] [--click <name>]... [--steps <file.ts>]
//                             [--theme light|dark] [--size 1280x800] [--empty] [--out <file.png>]
//
// It launches the built app on a sandbox of its own with a seeded project (or, with --empty, the
// setup wizard), opens a workspace with --workspace, clicks each --click target by accessible name
// or text, runs a --steps file (see e2e/app-screenshot/steps.ts), and saves the window. It builds
// first when what the build reads (sources, resources, config, dependencies) changed since it last
// finished, and uses xvfb-run on Linux with no display. --build forces a build; --no-build skips it.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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

function run(command, args, env = process.env) {
  return spawnSync(command, args, {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }).status;
}

function main(argv) {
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
    if (run('npm', ['run', 'build']) !== 0) return 1;
  } else if (built === null) {
    console.error('app:screenshot: there is no build to launch; drop --no-build');
    return 1;
  }

  const resultFile = join(mkdtempSync(join(tmpdir(), 'komla-app-screenshot-')), 'taken.json');
  const env = {
    ...process.env,
    KOMLA_APP_SCREENSHOT: JSON.stringify({ ...options, resultFile }),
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
    status = run('xvfb-run', ['-a', '-s', '-screen 0 3840x2400x24', 'npx', ...playwright], env);
  } else {
    status = run('npx', playwright, env);
  }

  const taken = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : [];
  rmSync(dirname(resultFile), { recursive: true, force: true });
  for (const file of taken) console.log(`app:screenshot: saved ${file}`);
  if (headless && taken.length > 0) {
    console.log(
      "app:screenshot: under xvfb, terminals draw with xterm's DOM renderer (no WebGL); " +
        'they look the same but render differently'
    );
  }
  return status === 0 ? 0 : 1;
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
) {
  process.exit(main(process.argv.slice(2)));
}
