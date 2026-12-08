import { getWorkspaceDisplayTitle } from '../../shared/lib/workspace-title';

import { settingsApprovalService } from './settings-approval.service';
import { SettingsManagementError } from './settings-management.service';
import { workspaceService } from './workspace.service';

import type { HostLaunchApprovalRequest } from './komla-operation/operation';
import type { SettingsApprovalDetail } from '../../shared/types';

/**
 * Asks the user, in the window showing the calling workspace, to let an agent on an SSH host start
 * a workspace on another machine. `always` when they allow that host to act on that target from
 * now on; `unanswered` when the prompt ended without their choice, or no window could show it.
 */
export async function approveHostLaunch(
  request: HostLaunchApprovalRequest,
  signal: AbortSignal
): Promise<'apply' | 'always' | 'cancel' | 'unanswered'> {
  const caller = request.callerWorkspaceId
    ? workspaceService.get(request.callerWorkspaceId)
    : undefined;
  const isMove = request.action === 'move';
  const details: SettingsApprovalDetail[] = [
    { label: 'From', value: request.fromHost.name },
    { label: isMove ? 'To' : 'On', value: request.target },
    ...(request.scratch
      ? [{ label: 'Workspace', value: 'Scratch (no project)' }]
      : request.project
        ? [{ label: 'Project', value: request.project }]
        : []),
    ...(request.branch ? [{ label: 'Branch', value: request.branch }] : []),
    ...(request.agent ? [{ label: 'Agent', value: request.agent }] : []),
    ...(caller ? [{ label: 'Asked in', value: getWorkspaceDisplayTitle(caller) }] : []),
  ];
  // A command always asks, so it offers no Always allow.
  const decide = (prompt: Parameters<typeof settingsApprovalService.decide>[0]) =>
    request.command
      ? settingsApprovalService.decide(prompt, signal)
      : settingsApprovalService.decideOrAlways(
          {
            ...prompt,
            alwaysLabel: `Always allow from ${request.fromHost.name} to ${request.target}`,
          },
          signal
        );
  try {
    return await decide({
      resource: isMove ? 'host-move' : 'host-launch',
      ...(caller
        ? {
            workspace: caller,
            ...(request.callerTerminalId ? { terminalId: request.callerTerminalId } : {}),
          }
        : {}),
      description: isMove
        ? `A program on the SSH host ${request.fromHost.name} wants to move this workspace to ${request.target}. Agents on an SSH host act only on that host unless you allow it.`
        : `A program on the SSH host ${request.fromHost.name} wants to start a new workspace on ${request.target}. Agents on an SSH host act only on that host unless you allow it.`,
      changes: [
        {
          operation: isMove ? 'move' : 'start',
          kind: isMove ? 'workspace-move' : 'workspace-launch',
          title:
            request.name ?? (isMove && caller ? getWorkspaceDisplayTitle(caller) : 'New workspace'),
          ...(request.command
            ? { contentLabel: 'Command' as const, content: request.command }
            : request.prompt
              ? { contentLabel: 'Prompt' as const, content: request.prompt }
              : {}),
          details,
        },
      ],
    });
  } catch (error) {
    if (error instanceof SettingsManagementError && error.code === 'NO_APPROVAL_WINDOW') {
      return 'unanswered';
    }
    throw error;
  }
}
