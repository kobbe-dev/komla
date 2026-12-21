import { IPC } from '../../../shared/constants/ipc-channels';
import {
  hostTerminalSchedule,
  automationService,
  previewAutomationCommand,
} from '../../services/automation.service';
import { komlaOperationService } from '../../services/komla-operation.service';
import { workspaceService } from '../../services/workspace.service';
import { handleIpc } from '../validation/ipc-validators';

import type {
  Automation,
  AutomationCommandPreview,
  AutomationRun,
  AutomationTargetSnapshot,
} from '../../../shared/types/automation';

export function registerAutomationHandlers(): void {
  handleIpc(IPC.TERMINAL_SCHEDULE, async (_, [id, request, shell]) => {
    const workspace = workspaceService.findWorkspaceByTerminalId(id);
    const pane = workspace?.terminals.find((t) => t.id === id);
    if (!workspace || !pane || workspace.status === 'trashed')
      throw new Error('Terminal no longer exists.');
    if (workspace.backend?.kind === 'ssh' && pane.executionLocation !== 'local-copy')
      return hostTerminalSchedule(workspace.backend.hostId, id, request, shell);
    return komlaOperationService.schedulePane(id, request, '', shell);
  });
  handleIpc(IPC.AUTOMATION_LIST, async (_, [options]): Promise<AutomationTargetSnapshot[]> =>
    automationService.list(options)
  );

  handleIpc(IPC.AUTOMATION_SAVE, async (_, [params]): Promise<Automation> =>
    automationService.save(params)
  );

  handleIpc(IPC.AUTOMATION_SET_ENABLED, async (_, [target, id, enabled]): Promise<void> =>
    automationService.setEnabled(target, id, enabled)
  );

  handleIpc(IPC.AUTOMATION_DELETE, async (_, [target, id]): Promise<void> =>
    automationService.delete(target, id)
  );

  handleIpc(IPC.AUTOMATION_RUN_NOW, async (_, [target, id]): Promise<AutomationRun> =>
    automationService.runNow(target, id)
  );

  handleIpc(
    IPC.AUTOMATION_PREVIEW_COMMAND,
    async (_, [params]): Promise<AutomationCommandPreview> => previewAutomationCommand(params)
  );
}
