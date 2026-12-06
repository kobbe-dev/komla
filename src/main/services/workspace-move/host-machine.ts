import { sshWorkspaceService } from '../ssh-workspace.service';

import { sshMachine, type MoveMachine } from './machines';

/** An SSH host as a move reaches it, through the connections Komla holds to it. */
export function hostMachine(hostId: string): MoveMachine {
  const host = sshWorkspaceService.getHost(hostId);
  const purpose = { kind: 'interactive' } as const;
  return sshMachine(host.name || host.hostname, {
    run: (command, timeout) => sshWorkspaceService.run(host, command, { timeout, purpose }),
    runWithFileInput: (command, localPath, timeout) =>
      sshWorkspaceService.runWithFileInput(host, command, localPath, { timeout }),
    runStreaming: (command, onData, signal) =>
      sshWorkspaceService.runStreaming(host, command, { onData, signal }),
  });
}
