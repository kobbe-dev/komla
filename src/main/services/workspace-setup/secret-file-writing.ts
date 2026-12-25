import { execFile } from 'child_process';

import { buildGitEnv } from '../git/git-exec';
import { getKomlaBasePath } from '../paths';
import { secretFileStore } from '../secret-files.service';
import { sshWorkspaceService } from '../ssh-workspace.service';

import {
  writeLocalSecretFile,
  writeSecretFile,
  type SecretFileWriteDependencies,
} from './secret-file-write';

import type { SetupStep, TerminalExecutionLocation, Workspace } from '../../../shared/types';

/** Whether Git ignores `file` in the repository at `cwd`, or undefined when Git can't say. */
export function gitIgnoresLocally(cwd: string, file: string): Promise<boolean | undefined> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['check-ignore', '-q', '--', file],
      // A Git that hangs only loses the warning.
      { cwd, env: buildGitEnv(), windowsHide: true, timeout: 10_000 },
      (error) => {
        if (!error) resolve(true);
        else resolve(error.code === 1 ? false : undefined);
      }
    );
  });
}

const writing: SecretFileWriteDependencies = {
  read: (projectId, stepId) => secretFileStore.read(projectId, stepId),
  writeLocal: (root, file, contents) =>
    writeLocalSecretFile(root, file, contents, getKomlaBasePath()),
  gitIgnoresLocally,
  runOnHost: (hostId, command, input) =>
    sshWorkspaceService.runWithInput(sshWorkspaceService.getHost(hostId), command, input),
};

/** Writes a Secret file step's contents where it runs, for Workspace Setup. */
export function writeWorkspaceSecretFile(
  workspace: Workspace,
  step: SetupStep,
  destination: { cwd: string; executionLocation: TerminalExecutionLocation }
): ReturnType<typeof writeSecretFile> {
  return writeSecretFile(writing, workspace, step, destination);
}
