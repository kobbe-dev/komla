import { Switch } from '@/components/ui/switch';
import { agentStatusReportsWork } from '@/lib/agent-status-reports';
import { useConfigStore } from '@/stores/config.store';

import { NotificationSoundsBlock } from './NotificationSoundsBlock';
import { settingsCardId } from './settings-search';
import { SettingsCard } from './SettingsCard';
import { SettingsRow } from './SettingsRow';
import { SpinnerSettingsBlock } from './SpinnerSettingsBlock';

export function AgentNotificationsCard() {
  const config = useConfigStore((s) => s.config);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const endpointOn = config?.disableNotificationEndpoint !== true;
  // Agents that report their own status drive the spinner and sounds without the endpoint.
  const statusReports = agentStatusReportsWork();

  return (
    <SettingsCard id={settingsCardId('Notifications')}>
      <SettingsRow
        label="Hooks endpoint"
        description={
          statusReports
            ? 'Needed for titles that follow the chat'
            : 'Needed for the spinner, sounds and live titles'
        }
      >
        <Switch
          checked={endpointOn}
          onCheckedChange={(checked) =>
            void updateConfig({ disableNotificationEndpoint: !checked })
          }
        />
      </SettingsRow>
      {/* A disabled fieldset turns off every control inside these blocks while leaving their
          text readable. */}
      <fieldset disabled={!endpointOn && !statusReports} className="min-w-0">
        <SpinnerSettingsBlock
          config={config}
          onToggle={(checked) => void updateConfig({ showAgentSpinner: checked })}
          onStyleChange={(style) => void updateConfig({ activitySpinner: style })}
        />
      </fieldset>
      <fieldset disabled={!endpointOn && !statusReports} className="min-w-0">
        <NotificationSoundsBlock
          config={config}
          onUpdate={(sounds) => void updateConfig({ notificationSounds: sounds })}
        />
      </fieldset>
    </SettingsCard>
  );
}
