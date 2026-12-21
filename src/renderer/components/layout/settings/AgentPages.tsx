import { useEffect, useState } from 'react';

import { useConfigStore } from '@/stores/config.store';
import { useSettingsDialogStore } from '@/stores/settings-dialog.store';

import { agentCapabilitiesUpdate } from '../../../../shared/constants/agent-capabilities';
import { KomlaCliIntegration } from '../KomlaCliIntegration';

import { AgentCapabilitiesBlock } from './AgentCapabilitiesBlock';
import { AgentIntegrationsPanel } from './AgentIntegrations';
import { AgentLaunchDefaultsCard } from './AgentLaunchDefaultsCard';
import { AgentNotificationsCard } from './AgentNotificationsCard';
import { PluginsCard } from './PluginsCard';
import { SettingsCard } from './SettingsCard';

/** Under the presets on Settings → Agents: connecting agents to Komla, and launch defaults. */
export function AgentConnectSections() {
  const integrationSection = useSettingsDialogStore((s) => s.target.integrationSection);
  const selfSetupPresetId = useSettingsDialogStore((s) => s.target.selfSetupPresetId);
  return (
    <>
      <AgentIntegrationsPanel
        openSection={integrationSection}
        selfSetupPresetId={selfSetupPresetId}
      />
      <AgentLaunchDefaultsCard />
    </>
  );
}

/** Settings → Notifications. */
export function NotificationsTab() {
  return (
    <div className="space-y-6">
      <AgentNotificationsCard />
    </div>
  );
}

/** Settings → Plugins. */
export function PluginsTab() {
  return (
    <div className="space-y-6">
      <PluginsCard />
    </div>
  );
}

/** Settings → Agent access: what agents may do in Komla through the komla CLI and MCP. */
export function AgentAccessTab() {
  const config = useConfigStore((s) => s.config);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const [komlaBasePath, setKomlaBasePath] = useState<string | null>(null);

  useEffect(() => {
    void window.api.getBasePath().then(setKomlaBasePath);
  }, []);

  return (
    <div className="space-y-6">
      <SettingsCard title="MCP and CLI access">
        <KomlaCliIntegration komlaBasePath={komlaBasePath} compact />
        <AgentCapabilitiesBlock
          config={config}
          onToggle={(capabilityIds, enabled) => {
            void updateConfig(agentCapabilitiesUpdate(config ?? {}, capabilityIds, enabled));
          }}
          onSetServerDisabled={(disabled) => {
            void updateConfig({ disableMcpServer: disabled });
          }}
          onRecurringChange={(allowed) => {
            void updateConfig({ disableRecurringReminders: !allowed });
          }}
          onSetAlwaysAllowTerminalSend={(alwaysAllowTerminalSend) => {
            void updateConfig({ alwaysAllowTerminalSend });
          }}
        />
      </SettingsCard>
    </div>
  );
}
