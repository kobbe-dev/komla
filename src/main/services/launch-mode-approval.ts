import { getWorkspaceDisplayTitle } from '../../shared/lib/workspace-title';

import { settingsApprovalService } from './settings-approval.service';
import { SettingsManagementError } from './settings-management.service';
import { workspaceService } from './workspace.service';

import type { LaunchModeApprovalRequest } from './komla-operation/operation';
import type { SettingsApprovalDetail } from '../../shared/types';

/**
 * Asks the user, in the window showing the calling workspace, to let an agent start a launch mode
 * that skips permission prompts outside an isolated SSH host. `always` when they allow that mode
 * anywhere from now on; `unanswered` when the prompt ended without their choice, or no window
 * could show it.
 */
export async function approveLaunchMode(
  request: LaunchModeApprovalRequest,
  signal: AbortSignal
): Promise<'apply' | 'always' | 'cancel' | 'unanswered'> {
  const caller = request.callerWorkspaceId
    ? workspaceService.get(request.callerWorkspaceId)
    : undefined;
  const targetWorkspace = request.targetWorkspaceId
    ? workspaceService.get(request.targetWorkspaceId)
    : undefined;
  const isTab = request.destination === 'tab';
  const modeLabel = `${request.preset.name} (${request.mode.name})`;
  const details: SettingsApprovalDetail[] = [
    ...(request.mode.arguments.trim()
      ? [{ label: 'Arguments', value: request.mode.arguments.trim() }]
      : []),
    ...(request.fromHost ? [{ label: 'From', value: request.fromHost.name }] : []),
    ...(targetWorkspace
      ? [{ label: 'Workspace', value: getWorkspaceDisplayTitle(targetWorkspace) }]
      : request.scratch
        ? [{ label: 'Workspace', value: 'Scratch (no project)' }]
        : []),
    ...(request.project && !request.scratch ? [{ label: 'Project', value: request.project }] : []),
    ...(request.branch ? [{ label: 'Branch', value: request.branch }] : []),
    ...(request.name ? [{ label: 'Name', value: request.name }] : []),
    ...(caller ? [{ label: 'Asked in', value: getWorkspaceDisplayTitle(caller) }] : []),
  ];
  const subject = request.fromHost ? `An agent on ${request.fromHost.name}` : 'An agent';
  const description = request.allowAlways
    ? `${subject} wants to start ${modeLabel} on ${request.target} (skips permission prompts). Always allow lets agents use this mode anywhere.`
    : `${subject} wants to start ${modeLabel} on ${request.target} (skips permission prompts).`;
  const decide = (prompt: Parameters<typeof settingsApprovalService.decide>[0]) =>
    request.allowAlways
      ? settingsApprovalService.decideOrAlways(
          { ...prompt, alwaysLabel: `Always allow ${request.preset.name} ${request.mode.name}` },
          signal
        )
      : settingsApprovalService.decide(prompt, signal);
  try {
    return await decide({
      resource: 'launch-mode',
      ...(caller
        ? {
            workspace: caller,
            ...(request.callerTerminalId ? { terminalId: request.callerTerminalId } : {}),
          }
        : {}),
      description,
      changes: [
        {
          operation: 'start',
          kind: isTab ? 'agent-tab-launch' : 'workspace-launch',
          title: modeLabel,
          ...(request.prompt ? { contentLabel: 'Prompt' as const, content: request.prompt } : {}),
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
