import { execFile, spawn } from 'child_process';
import { promisify } from 'util';

import { createReadStream } from 'fs';

import type { SshMoveTransport } from '../../../../src/main/services/workspace-move/machines';

const execFileAsync = promisify(execFile);

/** Runs a host's commands in a local `sh`, so the scripts an SSH host gets run for real. */
export function shellTransport(env: NodeJS.ProcessEnv = process.env): SshMoveTransport {
  return {
    async run(command) {
      const { stdout } = await execFileAsync('sh', ['-c', command], {
        env,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    },
    runWithFileInput(command, localPath) {
      return new Promise((resolve, reject) => {
        const child = spawn('sh', ['-c', command], { env, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (data: Buffer) => (stdout += data.toString()));
        child.stderr.on('data', (data: Buffer) => (stderr += data.toString()));
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0 ? resolve(stdout) : reject(new Error(`exit ${code}: ${stderr}`))
        );
        createReadStream(localPath).pipe(child.stdin);
      });
    },
    runStreaming(command, onData) {
      return new Promise((resolve, reject) => {
        const child = spawn('sh', ['-c', command], { env, stdio: ['ignore', 'pipe', 'inherit'] });
        // Small pieces, split anywhere, as an ssh stream may hand them over.
        child.stdout.on('data', (data: Buffer) => {
          const text = data.toString();
          for (let i = 0; i < text.length; i += 37) onData(text.slice(i, i + 37));
        });
        child.on('error', reject);
        child.on('close', (code) => resolve(code ?? 1));
      });
    },
  };
}
