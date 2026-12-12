import { useState } from 'react';

import { AgentChatBetaBadge } from '@/components/terminal/surfaces/agent-chat/AgentChatBetaBadge';
import { Switch } from '@/components/ui/switch';
import { useConfigStore } from '@/stores/config.store';

import { FormError } from './FormError';
import { SettingsCard } from './SettingsCard';
import { SettingsRow } from './SettingsRow';

export function LabsTab() {
  const enabled = useConfigStore((s) => s.config?.agentChatEnabled === true);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const [error, setError] = useState<string | null>(null);

  return (
    <SettingsCard
      title="Agent Chat"
      badge={<AgentChatBetaBadge />}
      description="Run Claude Code, Codex or Antigravity in a chat pane. Some terminal features are unavailable in chat."
    >
      <SettingsRow
        label="Enable Agent Chat"
        description="Show chat options in pane menus and agent settings. Turning this off keeps open chats running."
      >
        <Switch
          checked={enabled}
          onCheckedChange={async (checked) => {
            const result = await updateConfig({ agentChatEnabled: checked });
            setError(result.error);
          }}
        />
      </SettingsRow>
      {error && <FormError message={error} />}
    </SettingsCard>
  );
}
