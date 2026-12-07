import type { AppearanceSettings } from './customization';

export type SettingsApprovalOperation =
  | 'add'
  | 'edit'
  | 'delete'
  | 'change'
  | 'send'
  | 'start'
  | 'move';

export type SettingsApprovalChangeKind =
  | 'action'
  | 'setup-step'
  | 'agent-placement'
  | 'trash-cleanup'
  | 'theme'
  | 'custom-theme'
  | 'accent-color'
  | 'corner-radius'
  | 'status-item'
  | 'hook'
  | 'sidebar-panel'
  | 'plugin'
  | 'shortcut'
  | 'terminal-setting'
  | 'agent-preset'
  | 'automation'
  | 'project-setting'
  | 'terminal-message'
  | 'workspace-launch'
  | 'agent-tab-launch'
  | 'workspace-move';

export interface SettingsApprovalDetail {
  label: string;
  value: string;
  /** What an edit changes the value from. */
  previous?: string;
}

/** A user-facing description of the resulting settings value being proposed. */
export interface SettingsApprovalChange {
  operation: SettingsApprovalOperation;
  kind: SettingsApprovalChangeKind;
  title: string;
  contentLabel?: 'Command' | 'Prompt' | 'Script';
  content?: string;
  /** What an edit changes `content` from, shown as a diff against `content`. */
  previousContent?: string;
  /** Further commands the change runs, each shown in full under its label, or with `previous`,
   * what an edit changes it from (or a placeholder such as "Not set"), shown as the lines it
   * removes and adds. */
  moreContent?: { label: string; content: string; previous?: string }[];
  details: SettingsApprovalDetail[];
}

/** Settings files an agent reads and changes whole with `komla settings`. */
export const SETTINGS_FILE_RESOURCES = [
  'status-items',
  'sidebar-panels',
  'plugins',
  'hooks',
  'shortcuts',
  'terminal',
  'agents',
] as const;
export type SettingsFileResource = (typeof SETTINGS_FILE_RESOURCES)[number];

export interface SettingsApprovalPrompt {
  id: string;
  resource:
    | 'actions'
    | 'workspace-setup'
    | 'automations'
    | 'appearance'
    | 'project-settings'
    /** Not settings: a message `komla send` would type into a terminal. */
    | 'terminal-send'
    /** Not settings: a workspace an agent on an SSH host would start on another machine. */
    | 'host-launch'
    /** Not settings: a launch mode that skips permission prompts outside an isolated SSH host. */
    | 'launch-mode'
    /** Not settings: a workspace an agent on an SSH host would move to another machine. */
    | 'host-move'
    | SettingsFileResource;
  target: string;
  /** Who proposes the change and why, in place of saying an agent wants it. */
  description?: string;
  changes: SettingsApprovalChange[];
  warning?: string;
  /** Appearance the window shows while the user decides, and keeps if they apply it. */
  preview?: AppearanceSettings;
  /** The workspace the request came from, and its terminal when a managed one sent it. */
  source?: { workspaceId: string; terminalId?: string };
  /** A third button, which applies it and allows the like from now on (`always`). */
  alwaysLabel?: string;
}

/** `always` only answers a prompt with an `alwaysLabel`. */
export type SettingsApprovalDecision = 'apply' | 'always' | 'cancel';
