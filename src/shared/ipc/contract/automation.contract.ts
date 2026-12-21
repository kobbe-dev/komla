import { z } from 'zod';

import { IPC } from '../../constants/ipc-channels';
import { terminalScheduleRequest, type TerminalScheduleResult } from '../../terminal-schedule';
import {
  automationListArgsSchema,
  automationSaveArgsSchema,
  automationSetEnabledArgsSchema,
  automationDeleteArgsSchema,
  automationRunNowArgsSchema,
  automationPreviewCommandArgsSchema,
} from '../schemas/automation-ipc.schemas';

import { invoke } from './define';

import type {
  Automation,
  AutomationCommandPreview,
  AutomationRun,
  AutomationTargetSnapshot,
} from '../../types/automation';

export const automationContract = {
  [IPC.TERMINAL_SCHEDULE]: invoke(
    z.tuple([z.string().min(1).max(128), terminalScheduleRequest, z.boolean()])
  ).returns<TerminalScheduleResult>(),
  [IPC.AUTOMATION_LIST]: invoke(automationListArgsSchema).returns<AutomationTargetSnapshot[]>(),
  [IPC.AUTOMATION_SAVE]: invoke(automationSaveArgsSchema).returns<Automation>(),
  [IPC.AUTOMATION_SET_ENABLED]: invoke(automationSetEnabledArgsSchema).returns<void>(),
  [IPC.AUTOMATION_DELETE]: invoke(automationDeleteArgsSchema).returns<void>(),
  [IPC.AUTOMATION_RUN_NOW]: invoke(automationRunNowArgsSchema).returns<AutomationRun>(),
  [IPC.AUTOMATION_PREVIEW_COMMAND]: invoke(
    automationPreviewCommandArgsSchema
  ).returns<AutomationCommandPreview>(),
} as const;
