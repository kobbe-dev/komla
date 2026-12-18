import { spawn } from 'child_process';
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';

/** Captures kept in the logs folder; older ones are removed as new ones are written. */
const MAX_CAPTURES = 6;
const PREFIX = 'threads-';

/**
 * Records what each of the main process's threads is doing, into a file in `dir`, and returns its
 * name. It names the native call a stuck worker thread waits in, which the process can't see from
 * JavaScript. Nothing here may need the worker pool it is diagnosing: macOS's `sample` runs as its
 * own process, and Linux's thread list is read synchronously. Null where neither is available.
 * `sample` finishes a few seconds later; `onFailed` hears if it then hasn't written the file.
 */
export function captureThreads(
  dir: string,
  reason: string,
  onFailed: (file: string, exitCode: number | null) => void = () => undefined,
  date = new Date()
): string | null {
  const name = `${PREFIX}${date.toISOString().replace(/[:.]/g, '-')}-${reason}.txt`;
  const file = join(dir, name);
  if (process.platform === 'darwin') {
    pruneCaptures(dir, MAX_CAPTURES - 1);
    const child = spawn('/usr/bin/sample', [String(process.pid), '2', '-file', file], {
      stdio: 'ignore',
      detached: true,
    });
    let reported = false;
    const fail = (code: number | null): void => {
      if (!reported) onFailed(name, code);
      reported = true;
    };
    child.on('error', () => fail(null));
    child.on('exit', (code) => {
      if (code !== 0 || !existsSync(file)) fail(code);
    });
    child.unref();
    return name;
  }
  if (process.platform === 'linux') {
    pruneCaptures(dir, MAX_CAPTURES - 1);
    writeFileSync(file, linuxThreads());
    return name;
  }
  return null;
}

/** Each thread's name and the kernel function it waits in, as /proc shows them. */
function linuxThreads(): string {
  const lines: string[] = [];
  for (const tid of readdirSync('/proc/self/task')) {
    const read = (entry: string): string => {
      try {
        return readFileSync(`/proc/self/task/${tid}/${entry}`, 'utf8').trim();
      } catch {
        return '?';
      }
    };
    lines.push(`${tid}\t${read('comm')}\t${read('wchan')}\t${read('stat').split(' ')[2] ?? '?'}`);
  }
  return `tid\tname\twchan\tstate\n${lines.join('\n')}\n`;
}

function pruneCaptures(dir: string, keep: number): void {
  try {
    const captures = readdirSync(dir)
      .filter((file) => file.startsWith(PREFIX))
      .sort();
    for (const file of captures.slice(0, Math.max(0, captures.length - keep))) {
      unlinkSync(join(dir, file));
    }
  } catch {
    // A capture is a diagnostic; failing to tidy up must not stop it.
  }
}
