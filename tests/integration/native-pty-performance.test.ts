import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { shellQuotePosix as quote } from '../../src/shared/lib/shell-quote';
import { NativePty } from '../../src/main/services/native-pty';
import type { SshHost } from '../../src/shared/types';

vi.mock('../../src/main/lib/wsl', () => ({ isWslMode: () => false }));
vi.mock('../../src/main/services/askpass.service', () => ({
  askpassService: { isRunning: () => false },
}));
vi.mock('../../src/main/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// Opt in with an SSH test host and an already-installed companion. The host
// runs a disposable shell, never a user's existing session.
const config = process.env.KOMLA_PERF_SSH_HOST;
const binary = process.env.KOMLA_PERF_SSH_BINARY;
it.skipIf(!config || !binary)(
  'measures native SSH attachment, echo and recovery under output load',
  async () => {
    const { sshConnectionService: ssh } =
      await import('../../src/main/services/ssh-connection.service');
    const id = randomUUID();
    const host: SshHost = { ...JSON.parse(config!), id, name: 'PTY benchmark' };
    const cli = quote(binary!) + ' __remote-pty';
    const program = [
      'stty raw -echo',
      'printf READY',
      'while IFS= read -r -n1 key; do',
      '  if [ "$key" = B ]; then',
      "    dd if=/dev/zero bs=16384 count=640 2>/dev/null | tr '\\000' z",
      '    printf FINISHED',
      '  else printf "%s" "$key"; fi',
      'done',
    ].join('\n');
    const times: number[] = [];
    const echoes: number[] = [];
    let run: string | undefined;
    try {
      ssh.readConfig(host);
      const reply = await ssh.run(host, `${cli} start ${id} bash -c ${quote(program)}`);
      run = JSON.parse(reply).run;
      for (let i = 0; i < 6; i++) {
        const start = performance.now();
        const pty = new NativePty(
          {
            hostId: id,
            open: (_, signal) =>
              ssh.openTerminalStream(host, `exec ${cli} follow ${id} current 80 24`, signal),
          },
          80,
          24
        );
        let tail = '';
        let recoveries = 0;
        let check: (() => void) | undefined;
        let exited = false;
        pty.onData((data) => {
          tail = (tail + data).slice(-256);
          if (data.includes('\x18\x1bc')) recoveries++;
          check?.();
        });
        pty.onExit(() => {
          exited = true;
          check?.();
        });
        function wait(marker: string) {
          return new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(
              () => reject(new Error('Timed out waiting for ' + marker)),
              15000
            );
            check = () => {
              if (!exited && !tail.includes(marker)) return;
              check = undefined;
              clearTimeout(timeout);
              if (exited) reject(new Error('Viewer exited before ' + marker));
              else resolve();
            };
            check();
          });
        }
        try {
          await wait('READY');
          times.push(performance.now() - start);
          for (let key = 0; key < 10; key++) {
            tail = '';
            const before = performance.now();
            pty.write('x');
            await wait('x');
            echoes.push(performance.now() - before);
          }
          if (i === 5) {
            tail = '';
            pty.write('B');
            pty.pause();
            await new Promise((resolve) => setTimeout(resolve, 300));
            pty.resume();
            await wait('FINISHED');
            tail = '';
            pty.write('q');
            await wait('q');
            console.log('Recovery snapshots', recoveries);
            expect(exited).toBe(false);
          }
        } finally {
          pty.kill();
        }
      }
      const percentile = (a: number[], p: number) =>
        a.slice().sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
      console.log('Native PTY milliseconds', {
        first: times[0],
        repeatMedian: percentile(times.slice(1), 0.5),
        echoMedian: percentile(echoes, 0.5),
        echoP95: percentile(echoes, 0.95),
      });
    } finally {
      try {
        if (run) await ssh.run(host, `${cli} stop ${id} ${quote(run)}`);
      } finally {
        await ssh.closeConnections(host);
      }
    }
  },
  120000
);
