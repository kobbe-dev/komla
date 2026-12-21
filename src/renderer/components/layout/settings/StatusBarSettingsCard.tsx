import { AgentSetupButton } from '@/components/layout/settings/AgentSetupButton';
import { SettingsCard } from '@/components/layout/settings/SettingsCard';
import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import {
  RESOURCE_USAGE_BAR_CHOICES,
  RESOURCE_USAGE_HOST_CHOICES,
  hostChoice,
  resourceUsageBarChoice,
  resourceUsageBarChoiceUpdate,
  useResourceUsageBarSource,
} from '@/components/layout/status-bar/ResourceUsageSegment';
import {
  isStatusBarItemShown,
  statusBarItemVisibilityUpdate,
} from '@/components/layout/status-bar/status-bar-items';
import { StatusBarPositionControl } from '@/components/layout/status-bar/StatusBarPositionControl';
import { StatusBarSizeControl } from '@/components/layout/status-bar/StatusBarSizeControl';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useConfigStore } from '@/stores/config.store';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';

import {
  ASK_FOR_STATUS_ITEM,
  buildCustomizePrompt,
} from '../../../../shared/constants/customize-prompt';

/**
 * Turns the status bar back on once its own menu has hidden it. The bar's menu picks its items;
 * Resource usage shows here too, as it is off by default and has a choice of its own.
 */
export function StatusBarSettingsCard() {
  const showStatusBar = useConfigStore((s) => s.config?.showStatusBar !== false);
  const showAgentsInMenuBar = useConfigStore((s) => s.config?.showAgentsInMenuBar === true);
  const inBackgroundOnly = useConfigStore((s) => s.config?.agentsMenuBarInBackgroundOnly === true);
  const config = useConfigStore((s) => s.config);
  const showsResourceUsage = isStatusBarItemShown(config, 'system-metrics');
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const sshHosts = useSshHostsStore((s) => s.hosts);
  const resourceUsageBarSource = useResourceUsageBarSource();
  return (
    <SettingsCard
      title="Status bar"
      action={
        <AgentSetupButton
          prompt={buildCustomizePrompt(ASK_FOR_STATUS_ITEM)}
          label="Add an item with an agent"
          description="An agent makes a status bar item of your own, such as the last test run or whether staging answers, through the komla CLI."
        />
      }
    >
      <SettingsRow
        label="Show status bar"
        description="Right-click the bar to choose what it shows"
      >
        <Switch
          checked={showStatusBar}
          onCheckedChange={(checked) => void updateConfig({ showStatusBar: checked })}
        />
      </SettingsRow>
      <SettingsRow label="Status bar size">
        <StatusBarSizeControl disabled={!showStatusBar} />
      </SettingsRow>
      <SettingsRow label="Status bar position" disabled={!showStatusBar}>
        <StatusBarPositionControl disabled={!showStatusBar} />
      </SettingsRow>
      <SettingsRow
        label="Resource usage"
        description="CPU and memory; click it for each workspace"
        disabled={!showStatusBar}
      >
        <Switch
          checked={showsResourceUsage}
          disabled={!showStatusBar}
          onCheckedChange={(checked) =>
            void updateConfig(statusBarItemVisibilityUpdate(config, 'system-metrics', checked))
          }
        />
      </SettingsRow>
      {showsResourceUsage && (
        <SettingsRow label="Status bar shows" disabled={!showStatusBar}>
          <Select
            aria-label="Status bar shows"
            disabled={!showStatusBar}
            value={resourceUsageBarChoice(resourceUsageBarSource)}
            onChange={(e) => void updateConfig(resourceUsageBarChoiceUpdate(e.target.value))}
            className="w-56"
          >
            {RESOURCE_USAGE_BAR_CHOICES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {sshHosts.map((host) => (
              <optgroup key={host.id} label={host.name}>
                {RESOURCE_USAGE_HOST_CHOICES.map((option) => (
                  // A closed select shows only the option, so it names the host.
                  <option key={option.value} value={hostChoice(option.value, host)}>
                    {host.name}: {option.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </SettingsRow>
      )}
      {window.api.platform === 'darwin' && (
        <SettingsRow
          label="Show agents in the menu bar"
          description="Agents that need you, failed, finished or work"
        >
          <Switch
            checked={showAgentsInMenuBar}
            onCheckedChange={(checked) => void updateConfig({ showAgentsInMenuBar: checked })}
          />
        </SettingsRow>
      )}
      {window.api.platform === 'darwin' && (
        <SettingsRow
          label="Only while Komla is in the background"
          description="Hidden while a Komla window is in front"
        >
          <Switch
            checked={inBackgroundOnly}
            disabled={!showAgentsInMenuBar}
            onCheckedChange={(checked) =>
              void updateConfig({ agentsMenuBarInBackgroundOnly: checked })
            }
          />
        </SettingsRow>
      )}
    </SettingsCard>
  );
}
