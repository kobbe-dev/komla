import { FolderOpen, GitDiff } from '@phosphor-icons/react';

import { SettingsCard } from '@/components/layout/settings/SettingsCard';
import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Switch } from '@/components/ui/switch';
import { useConfigStore } from '@/stores/config.store';

export function FilesTab() {
  const config = useConfigStore((s) => s.config);
  const updateConfig = useConfigStore((s) => s.updateConfig);

  return (
    <div className="space-y-6">
      <SettingsCard title="File tree">
        <SettingsRow label="Show file tree by default" description="In new workspaces">
          <Switch
            checked={config?.defaultFileTreeOpen === true}
            onCheckedChange={async (checked) => {
              await updateConfig({
                defaultFileTreeOpen: checked,
              });
            }}
          />
        </SettingsRow>
        <SettingsRow label="Default mode" description="Unless the project's tabs were arranged">
          <SegmentedControl
            aria-label="Default mode"
            size="md"
            value={config?.defaultFileTreeMode === 'browse' ? 'browse' : 'diff'}
            onValueChange={(mode) => updateConfig({ defaultFileTreeMode: mode })}
            options={[
              { value: 'diff', label: 'Diff', icon: <GitDiff className="size-3.5" /> },
              { value: 'browse', label: 'Browse', icon: <FolderOpen className="size-3.5" /> },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label="Compare with target branch"
          description="Show every change since the branch left its target"
        >
          <Switch
            checked={config?.defaultCompareTargetBranch === true}
            onCheckedChange={async (checked) => {
              await updateConfig({ defaultCompareTargetBranch: checked });
            }}
          />
        </SettingsRow>
      </SettingsCard>

      <SettingsCard title="Editor & preview">
        <SettingsRow label="Open search results in" description="Hold Shift for the other view">
          <SegmentedControl
            aria-label="Open search results in"
            size="md"
            value={config?.defaultSearchOpenMode || 'current'}
            onValueChange={(mode) => updateConfig({ defaultSearchOpenMode: mode })}
            options={[
              { value: 'current', label: 'Current view' },
              { value: 'viewer', label: 'Full screen' },
              { value: 'preview', label: 'Workspace view' },
            ]}
          />
        </SettingsRow>
        <SettingsRow label="Vim mode">
          <Switch
            checked={config?.vimModeEnabled === true}
            onCheckedChange={async (checked) => {
              await updateConfig({ vimModeEnabled: checked });
            }}
          />
        </SettingsRow>
        <SettingsRow label="Auto reload previews" description="When files in the workspace change">
          <Switch
            checked={config?.defaultDevServerPreviewAutoReload !== false}
            onCheckedChange={async (checked) => {
              await updateConfig({
                defaultDevServerPreviewAutoReload: checked,
              });
            }}
          />
        </SettingsRow>
      </SettingsCard>
    </div>
  );
}
