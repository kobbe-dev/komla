import { settingsApprovalService } from './settings-approval.service';
import { SettingsManagementError } from './settings-management.service';

import type { ApprovalDecision } from './komla-operation/approval';
import type { SettingsApprovalRequest } from './settings-management.service';

/**
 * Shows the user what an agent asks for, with an Always allow button when `alwaysLabel` names it.
 * `unanswered` when the prompt ended without their choice, or no window could show it.
 */
export async function promptForAgentApproval(
  { alwaysLabel, ...prompt }: SettingsApprovalRequest & { alwaysLabel?: string },
  signal: AbortSignal
): Promise<ApprovalDecision> {
  try {
    return alwaysLabel === undefined
      ? await settingsApprovalService.decide(prompt, signal)
      : await settingsApprovalService.decideOrAlways({ ...prompt, alwaysLabel }, signal);
  } catch (error) {
    if (error instanceof SettingsManagementError && error.code === 'NO_APPROVAL_WINDOW') {
      return 'unanswered';
    }
    throw error;
  }
}
