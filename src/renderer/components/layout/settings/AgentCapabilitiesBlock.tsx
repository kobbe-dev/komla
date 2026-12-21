import { CaretRight } from '@phosphor-icons/react';
import { useState } from 'react';

import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';

import {
  AGENT_CAPABILITIES,
  getAgentCapability,
  isAgentCapabilityEnabled,
  type AgentCapabilityId,
} from '../../../../shared/constants/agent-capabilities';

import { SettingsRow } from './SettingsRow';

import type { AppConfig } from '@/types';

interface AgentCapabilitiesBlockProps {
  config: AppConfig | null;
  /** Turns these actions on or off together. */
  onToggle: (capabilityIds: AgentCapabilityId[], enabled: boolean) => void;
  onSetServerDisabled: (disabled: boolean) => void;
  onRecurringChange?: (allowed: boolean) => void;
  onSetAlwaysAllowTerminalSend?: (alwaysAllow: boolean) => void;
  /** Shows a switch per command first, rather than the groups. */
  startOneByOne?: boolean;
}

/** The agent actions, grouped by what they let an agent touch, from least to most. */
export const AGENT_CAPABILITY_GROUPS: ReadonlyArray<{
  label: string;
  /** Shown beside the label, for a group where Komla asks before some of it. */
  note?: string;
  ids: readonly AgentCapabilityId[];
}> = [
  {
    label: 'Start agents, commands and previews',
    ids: [
      'agent.launch.workspace',
      'agent.launch.tab',
      'terminal.run',
      'preview.open',
      'folder.open',
    ],
  },
  {
    label: 'Title, tag, status and snooze',
    ids: ['workspace.title', 'workspace.tag', 'status.set', 'workspace.snooze'],
  },
  {
    label: 'Read and type in other terminals',
    note: 'Typing asks first',
    ids: ['terminal.read', 'terminal.send'],
  },
  {
    label: 'Trash, delete, move and link workspaces',
    ids: ['workspace.trash', 'workspace.delete', 'workspace.move', 'workspace.link'],
  },
  { label: 'Ask you for secrets', ids: ['secret.ask'] },
];

export function AgentCapabilitiesBlock({
  config,
  onToggle,
  onSetServerDisabled,
  onRecurringChange,
  onSetAlwaysAllowTerminalSend,
  startOneByOne = false,
}: AgentCapabilitiesBlockProps) {
  const mcpServerDisabled = config?.disableMcpServer === true;
  const alwaysAllowTerminalSend = config?.alwaysAllowTerminalSend === true;
  const [oneByOne, setOneByOne] = useState(startOneByOne);
  // What a partly-on group had on when switched off, so switching it back on restores just that,
  // and an action turned off one by one isn't turned back on with the rest.
  const [partlyOn, setPartlyOn] = useState<Record<string, AgentCapabilityId[]>>({});
  const toggleGroup = (label: string, ids: readonly AgentCapabilityId[], checked: boolean) => {
    if (!checked) {
      const wereOn = ids.filter(enabled);
      setPartlyOn((current) => {
        const { [label]: _previous, ...rest } = current;
        return wereOn.length < ids.length ? { ...rest, [label]: wereOn } : rest;
      });
      onToggle([...ids], false);
      return;
    }
    const restore = partlyOn[label];
    onToggle(restore && restore.length > 0 ? restore : [...ids], true);
    setPartlyOn((current) => {
      const { [label]: _restored, ...rest } = current;
      return rest;
    });
  };
  const enabled = (id: AgentCapabilityId) => isAgentCapabilityEnabled(id, config ?? {});

  return (
    <>
      <SettingsRow label="Komla MCP server" description="The komla CLI works either way">
        <Switch
          checked={!mcpServerDisabled}
          onCheckedChange={(checked) => onSetServerDisabled(!checked)}
        />
      </SettingsRow>
      <div className="space-y-1">
        <div className="pb-1">
          <div className="text-sm font-medium">Agents may</div>
          <p className="mt-0.5 text-xs leading-normal text-muted-foreground">
            Off blocks it in both the CLI and MCP
          </p>
        </div>
        {oneByOne
          ? AGENT_CAPABILITIES.map((capability) => (
              <div
                key={capability.id}
                className="flex items-center justify-between gap-3 py-1"
                title={capability.description}
              >
                <div className="min-w-0 truncate font-mono text-xs">{capability.command}</div>
                <Switch
                  aria-label={capability.command}
                  checked={enabled(capability.id)}
                  onCheckedChange={(checked) => onToggle([capability.id], checked)}
                />
              </div>
            ))
          : AGENT_CAPABILITY_GROUPS.map((group) => {
              const on = group.ids.filter(enabled).length;
              const commands = group.ids.map((id) => getAgentCapability(id)?.command ?? id);
              return (
                <div key={group.label} className="flex items-center justify-between gap-3 py-1">
                  <div className="min-w-0">
                    <div className="text-[13px]">
                      {group.label}
                      {group.note &&
                        !(alwaysAllowTerminalSend && group.ids.includes('terminal.send')) && (
                          <span className="ml-2 rounded-full bg-warning/10 px-1.5 py-px text-2xs text-warning">
                            {group.note}
                          </span>
                        )}
                    </div>
                    <p className="truncate font-mono text-2xs text-muted-foreground">
                      {on > 0 && on < group.ids.length
                        ? `${on} of ${group.ids.length} on · ${commands.join(' · ')}`
                        : commands.join(' · ')}
                    </p>
                  </div>
                  <Switch
                    aria-label={group.label}
                    checked={on > 0}
                    onCheckedChange={(checked) => toggleGroup(group.label, group.ids, checked)}
                  />
                </div>
              );
            })}
        <button
          type="button"
          aria-expanded={oneByOne}
          onClick={() => setOneByOne((current) => !current)}
          className="flex items-center gap-1 pt-1 text-ui text-muted-foreground transition-colors hover:text-foreground"
        >
          <CaretRight className={cn('size-3 transition-transform', oneByOne && 'rotate-90')} />
          {oneByOne ? 'Show groups' : 'One by one'}
        </button>
      </div>
      {onRecurringChange && enabled('terminal.send') && (
        <SettingsRow
          label="Recurring agent reminders"
          description="Allow agents to schedule repeated prompts for themselves. SSH changes apply to new terminals."
        >
          <Switch
            aria-label="Recurring agent reminders"
            checked={!config?.disableRecurringReminders}
            onCheckedChange={onRecurringChange}
          />
        </SettingsRow>
      )}
      {onSetAlwaysAllowTerminalSend && enabled('terminal.send') && (
        <SettingsRow
          label="Always allow komla send"
          description="Skip confirmation for same-host messages; still asks for --force and cross-host sends"
        >
          <Switch
            aria-label="Always allow komla send"
            checked={alwaysAllowTerminalSend}
            onCheckedChange={onSetAlwaysAllowTerminalSend}
          />
        </SettingsRow>
      )}
    </>
  );
}
