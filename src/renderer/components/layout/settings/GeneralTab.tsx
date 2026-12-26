import { Warning } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import { AI_UTILITIES_CARD } from '@/components/layout/settings/settings-search';
import { SettingsCard } from '@/components/layout/settings/SettingsCard';
import { SettingsHistoryCard } from '@/components/layout/settings/SettingsHistoryCard';
import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import { TELEMETRY_LEVEL_OPTIONS } from '@/components/layout/settings/telemetry-level-options';
import { UtilityPromptEditor } from '@/components/layout/settings/UtilityPromptEditor';
import { WorkspaceTagsCard } from '@/components/layout/settings/WorkspaceTagsCard';
import { KEEP_AWAKE_MODES } from '@/components/layout/status-bar/KeepAwakeStatusSegment';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useConfigStore } from '@/stores/config.store';
import { formatShortcutForDisplay } from '@/stores/shortcuts.store';
import { useToastStore } from '@/stores/toast.store';
import { useWorkspacesStore } from '@/stores/workspaces.store';

import {
  DEFAULT_COMMIT_MESSAGE_PROMPT,
  DEFAULT_WORKSPACE_NAMING_PROMPT,
} from '../../../../shared/constants/utility-prompts';
import { getTelemetryLevel, telemetryLevelUpdates } from '../../../../shared/lib/telemetry-level';

import { DangerZoneCard } from './DangerZoneCard';

import type { TelemetryLevel } from '../../../../shared/lib/telemetry-level';
import type { AppConfig } from '@/types';

interface GeneralTabProps {
  onClose: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

type RestoreRunningWorkspacesMode = NonNullable<AppConfig['restoreRunningWorkspaces']>;

const RESTORE_RUNNING_WORKSPACES_OPTIONS: ReadonlyArray<{
  value: RestoreRunningWorkspacesMode;
  label: string;
}> = [
  { value: 'ask', label: 'Ask' },
  { value: 'always', label: 'Always' },
  { value: 'never', label: 'Never' },
];

export function GeneralTab({ onClose: _onClose, onDirtyChange: _onDirtyChange }: GeneralTabProps) {
  const defaultOpenRouterModel = 'anthropic/claude-haiku-5.5';
  const defaultOpenRouterBaseUrl = 'https://openrouter.ai/api/v1';
  const loadWorkspaces = useWorkspacesStore((s) => s.loadWorkspaces);
  const selectWorkspace = useWorkspacesStore((s) => s.selectWorkspace);
  const {
    config,
    updateConfig,
    openRouterKeyStatus,
    openRouterKeyStatusLoading,
    openRouterKeyStatusError,
    loadOpenRouterKeyStatus,
    saveOpenRouterApiKey,
    clearOpenRouterApiKey,
  } = useConfigStore();
  const addToast = useToastStore((s) => s.addToast);
  const quitShortcut = formatShortcutForDisplay('Cmd+Q');
  const telemetryLevel = getTelemetryLevel(config);
  const telemetryOption =
    TELEMETRY_LEVEL_OPTIONS.find((option) => option.value === telemetryLevel) ??
    TELEMETRY_LEVEL_OPTIONS[1];

  // Surface the active data dir name (.komla, .komla-dev, .komla-staging,
  // …KOMLA_DATA_DIR) in the reset hint so users in dev/staging don't get
  // pointed at the prod directory.
  const [komlaDirName, setKomlaDirName] = useState<string>('.komla');
  useEffect(() => {
    void window.api.getBasePath().then((path) => {
      const segment = path.split(/[\\/]/).filter(Boolean).pop();
      if (segment) setKomlaDirName(segment);
    });
  }, []);

  const [deleteAllDialogOpen, setDeleteAllDialogOpen] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [clearLogsDialogOpen, setClearLogsDialogOpen] = useState(false);
  const [isClearingLogs, setIsClearingLogs] = useState(false);
  const [openRouterApiKeyInput, setOpenRouterApiKeyInput] = useState('');
  const [openRouterModelInput, setOpenRouterModelInput] = useState(defaultOpenRouterModel);
  const [openRouterBaseUrlInput, setOpenRouterBaseUrlInput] = useState(defaultOpenRouterBaseUrl);
  const [isSavingOpenRouterModel, setIsSavingOpenRouterModel] = useState(false);
  const [isSavingOpenRouterBaseUrl, setIsSavingOpenRouterBaseUrl] = useState(false);
  const [isSavingOpenRouterKey, setIsSavingOpenRouterKey] = useState(false);
  const [isClearingOpenRouterKey, setIsClearingOpenRouterKey] = useState(false);
  const [isTestingEndpoint, setIsTestingEndpoint] = useState(false);

  useEffect(() => {
    if (openRouterKeyStatus || openRouterKeyStatusLoading) {
      return;
    }
    void loadOpenRouterKeyStatus();
  }, [loadOpenRouterKeyStatus, openRouterKeyStatus, openRouterKeyStatusLoading]);

  useEffect(() => {
    setOpenRouterModelInput(config?.openRouterModel ?? defaultOpenRouterModel);
  }, [config?.openRouterModel]);

  useEffect(() => {
    setOpenRouterBaseUrlInput(config?.openRouterBaseUrl ?? defaultOpenRouterBaseUrl);
  }, [config?.openRouterBaseUrl]);

  const handleDeleteAllWorkspaces = async () => {
    setIsDeletingAll(true);
    try {
      await window.api.deleteAllWorkspaces();
      await loadWorkspaces();
      void selectWorkspace(null);
      addToast('All workspaces deleted', 'success');
    } catch {
      addToast('Failed to delete workspaces', 'error');
    } finally {
      setIsDeletingAll(false);
      setDeleteAllDialogOpen(false);
    }
  };

  const handleClearLogs = async () => {
    setIsClearingLogs(true);
    try {
      await window.api.clearLogs();
      addToast('Logs cleared', 'success');
    } catch {
      addToast('Failed to clear logs', 'error');
    } finally {
      setIsClearingLogs(false);
      setClearLogsDialogOpen(false);
    }
  };

  const handleSaveOpenRouterApiKey = async () => {
    const apiKey = openRouterApiKeyInput.trim();
    if (!apiKey) {
      addToast('Enter an API key', 'error');
      return;
    }

    setIsSavingOpenRouterKey(true);
    try {
      const success = await saveOpenRouterApiKey(apiKey);
      if (success) {
        setOpenRouterApiKeyInput('');
        addToast('API key saved', 'success');
      } else {
        addToast('Failed to save API key', 'error');
      }
    } finally {
      setIsSavingOpenRouterKey(false);
    }
  };

  const handleClearOpenRouterApiKey = async () => {
    setIsClearingOpenRouterKey(true);
    try {
      const success = await clearOpenRouterApiKey();
      if (success) {
        setOpenRouterApiKeyInput('');
        addToast('API key cleared', 'success');
      } else {
        addToast('Failed to clear API key', 'error');
      }
    } finally {
      setIsClearingOpenRouterKey(false);
    }
  };

  const handleSaveOpenRouterModel = async () => {
    const normalizedModel = openRouterModelInput.trim() || defaultOpenRouterModel;
    const persistedModel = config?.openRouterModel ?? defaultOpenRouterModel;

    if (normalizedModel === persistedModel) {
      setOpenRouterModelInput(normalizedModel);
      return;
    }

    setIsSavingOpenRouterModel(true);
    try {
      const { ok } = await updateConfig({ openRouterModel: normalizedModel });
      if (ok) {
        setOpenRouterModelInput(normalizedModel);
      } else {
        setOpenRouterModelInput(persistedModel);
        addToast('Failed to save model', 'error');
      }
    } catch {
      setOpenRouterModelInput(persistedModel);
      addToast('Failed to save model', 'error');
    } finally {
      setIsSavingOpenRouterModel(false);
    }
  };

  const handleSaveOpenRouterBaseUrl = async () => {
    const normalizedUrl = openRouterBaseUrlInput.trim() || defaultOpenRouterBaseUrl;
    const persistedUrl = config?.openRouterBaseUrl ?? defaultOpenRouterBaseUrl;

    if (normalizedUrl === persistedUrl) {
      setOpenRouterBaseUrlInput(normalizedUrl);
      return;
    }

    setIsSavingOpenRouterBaseUrl(true);
    try {
      const { ok } = await updateConfig({ openRouterBaseUrl: normalizedUrl });
      if (ok) {
        setOpenRouterBaseUrlInput(normalizedUrl);
      } else {
        setOpenRouterBaseUrlInput(persistedUrl);
        addToast('Failed to save base URL', 'error');
      }
    } catch {
      setOpenRouterBaseUrlInput(persistedUrl);
      addToast('Failed to save base URL', 'error');
    } finally {
      setIsSavingOpenRouterBaseUrl(false);
    }
  };

  const utilityProvider = config?.utilityProvider ?? 'komla-managed';
  const isCustomProvider = utilityProvider === 'custom';
  const managedUnavailable = window.api.managedAiHelpers === false;
  const apiKeyStatusText = getApiKeyStatusText({
    loading: openRouterKeyStatusLoading,
    error: openRouterKeyStatusError,
    status: openRouterKeyStatus,
  });

  const handleTestEndpoint = async () => {
    setIsTestingEndpoint(true);
    try {
      // Save any unsaved draft values so the test uses what the user sees
      const normalizedUrl = openRouterBaseUrlInput.trim() || defaultOpenRouterBaseUrl;
      const normalizedModel = openRouterModelInput.trim() || defaultOpenRouterModel;
      const persistedUrl = config?.openRouterBaseUrl ?? defaultOpenRouterBaseUrl;
      const persistedModel = config?.openRouterModel ?? defaultOpenRouterModel;

      if (normalizedUrl !== persistedUrl) {
        const { ok } = await updateConfig({ openRouterBaseUrl: normalizedUrl });
        if (!ok) {
          addToast('Failed to save base URL before testing', 'error');
          return;
        }
        setOpenRouterBaseUrlInput(normalizedUrl);
      }
      if (normalizedModel !== persistedModel) {
        const { ok } = await updateConfig({ openRouterModel: normalizedModel });
        if (!ok) {
          addToast('Failed to save model before testing', 'error');
          return;
        }
        setOpenRouterModelInput(normalizedModel);
      }
      if (openRouterApiKeyInput.trim()) {
        const saved = await saveOpenRouterApiKey(openRouterApiKeyInput.trim());
        if (!saved) {
          addToast('Failed to save API key before testing', 'error');
          return;
        }
        setOpenRouterApiKeyInput('');
      }

      const result = await window.api.testCustomEndpoint();
      // The test reads the stored key, so a key that no longer decrypts shows up now.
      void loadOpenRouterKeyStatus();
      if (result.ok) {
        addToast('Custom endpoint is working', 'success');
      } else {
        addToast(result.error, 'error');
      }
    } catch {
      addToast('Failed to test endpoint', 'error');
    } finally {
      setIsTestingEndpoint(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* AI Utilities */}
      <SettingsCard title={AI_UTILITIES_CARD}>
        <SettingsRow
          label="Auto-name workspaces"
          description="From your prompts, kept up to date as the work changes"
        >
          <Switch
            checked={(config?.autoNameWorkspaces ?? 'first-prompt') !== 'off'}
            onCheckedChange={(checked) =>
              void updateConfig({ autoNameWorkspaces: checked ? 'first-prompt' : 'off' })
            }
          />
        </SettingsRow>
        <SettingsRow
          label="Auto-name branches"
          description="Generate a branch name from the first prompt"
        >
          <Switch
            checked={config?.autoNameBranches === true}
            onCheckedChange={(checked) => void updateConfig({ autoNameBranches: checked })}
          />
        </SettingsRow>
        <SettingsRow
          label="Provider"
          description={
            isCustomProvider ? (
              'Your own OpenAI-compatible endpoint and key'
            ) : managedUnavailable ? (
              <span className="text-warning">Only in official builds: choose Custom endpoint</span>
            ) : (
              "Free. Via OpenRouter to providers that don't train on it"
            )
          }
        >
          <Select
            value={utilityProvider}
            onChange={(e) =>
              void updateConfig({
                utilityProvider: e.target.value as 'komla-managed' | 'custom',
              })
            }
            className={managedUnavailable && !isCustomProvider ? 'w-56 border-warning' : 'w-56'}
          >
            <option value="komla-managed" disabled={managedUnavailable}>
              Komla managed
            </option>
            <option value="custom">Custom endpoint</option>
          </Select>
        </SettingsRow>

        {isCustomProvider && (
          <>
            <SettingsRow
              label="Base URL"
              description="Any OpenAI-compatible endpoint, like Ollama or Groq"
            >
              <Input
                value={openRouterBaseUrlInput}
                onChange={(e) => setOpenRouterBaseUrlInput(e.target.value)}
                onBlur={() => void handleSaveOpenRouterBaseUrl()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleSaveOpenRouterBaseUrl();
                  }
                }}
                placeholder={defaultOpenRouterBaseUrl}
                className="w-72"
                disabled={isSavingOpenRouterBaseUrl}
              />
            </SettingsRow>

            <SettingsRow label="Model" description="Used for naming and commit messages">
              <Input
                value={openRouterModelInput}
                onChange={(e) => setOpenRouterModelInput(e.target.value)}
                onBlur={() => void handleSaveOpenRouterModel()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleSaveOpenRouterModel();
                  }
                }}
                placeholder={defaultOpenRouterModel}
                className="w-72"
                disabled={isSavingOpenRouterModel}
              />
            </SettingsRow>

            <UtilityPromptEditor
              label="Workspace naming prompt"
              description='The system prompt that names workspaces and branches from your prompts. Replies must stay a JSON object with "title", "description" and "branchName".'
              configKey="workspaceNamingPrompt"
              defaultPrompt={DEFAULT_WORKSPACE_NAMING_PROMPT}
            />

            <UtilityPromptEditor
              label="Commit message prompt"
              description='The system prompt that writes commit messages from your diff. Replies must stay a JSON object with "subject" (at most 72 characters) and "body".'
              configKey="commitMessagePrompt"
              defaultPrompt={DEFAULT_COMMIT_MESSAGE_PROMPT}
            />

            <SettingsRow
              label="API key"
              description={
                <span
                  className={
                    openRouterKeyStatus?.hasOpenRouterKey &&
                    openRouterKeyStatus.isUsingFallbackStorage
                      ? 'text-warning'
                      : undefined
                  }
                >
                  {apiKeyStatusText}
                </span>
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  aria-label="API key"
                  value={openRouterApiKeyInput}
                  onChange={(e) => setOpenRouterApiKeyInput(e.target.value)}
                  placeholder={
                    openRouterKeyStatus?.hasOpenRouterKey
                      ? 'Enter a new key to replace it'
                      : 'sk-or-v1-...'
                  }
                  className="w-56"
                />
                <Button
                  size="sm"
                  onClick={() => void handleSaveOpenRouterApiKey()}
                  disabled={isSavingOpenRouterKey || openRouterApiKeyInput.trim().length === 0}
                >
                  {isSavingOpenRouterKey ? (
                    <>
                      <Spinner size="sm" className="mr-1.5" />
                      Saving...
                    </>
                  ) : (
                    'Save'
                  )}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleClearOpenRouterApiKey()}
                  disabled={isClearingOpenRouterKey || !openRouterKeyStatus?.hasOpenRouterKey}
                >
                  {isClearingOpenRouterKey ? (
                    <>
                      <Spinner size="sm" className="mr-1.5" />
                      Clearing...
                    </>
                  ) : (
                    'Clear'
                  )}
                </Button>
              </div>
            </SettingsRow>

            <SettingsRow
              label="Test connection"
              description="Checks the endpoint, model and API key"
            >
              <Button
                size="sm"
                variant="outline"
                disabled={
                  isTestingEndpoint ||
                  isSavingOpenRouterBaseUrl ||
                  isSavingOpenRouterModel ||
                  isSavingOpenRouterKey ||
                  isClearingOpenRouterKey
                }
                onClick={() => void handleTestEndpoint()}
              >
                {isTestingEndpoint ? (
                  <>
                    <Spinner size="sm" className="mr-1.5" />
                    Testing...
                  </>
                ) : (
                  'Test'
                )}
              </Button>
            </SettingsRow>
          </>
        )}
      </SettingsCard>

      <WorkspaceTagsCard />

      <SettingsCard title="Startup & power">
        <SettingsRow
          label="Restart running workspaces"
          description="Local workspaces running at last quit; agents resume"
        >
          <Select
            value={config?.restoreRunningWorkspaces ?? 'ask'}
            onChange={(e) =>
              void updateConfig({
                restoreRunningWorkspaces: e.target.value as RestoreRunningWorkspacesMode,
              })
            }
            className="w-44"
          >
            {RESTORE_RUNNING_WORKSPACES_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </SettingsRow>
        <SettingsRow
          label="Keep computer awake"
          description="The display can still sleep; SSH hosts never need it"
        >
          <Select
            value={config?.keepAwakeMode ?? 'off'}
            onChange={(e) =>
              void updateConfig({
                keepAwakeMode: e.target.value as 'off' | 'agents' | 'always',
              })
            }
            className="w-44"
          >
            {KEEP_AWAKE_MODES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </SettingsRow>
        <SettingsRow
          label="Confirm before quitting"
          description="Ask when an agent is working on this computer"
        >
          <Switch
            checked={config?.warnOnQuit !== false}
            onCheckedChange={(checked) => void updateConfig({ warnOnQuit: checked })}
          />
        </SettingsRow>
        {/* Windows quits on its own shortcut, with nothing to hold. */}
        {(window.api.platform === 'darwin' || window.api.platform === 'linux') && (
          <SettingsRow
            label={`Hold ${quitShortcut} to quit`}
            description="So a press meant for another app doesn’t stop agents"
          >
            <Switch
              checked={config?.holdToQuit === true}
              onCheckedChange={(checked) => void updateConfig({ holdToQuit: checked })}
            />
          </SettingsRow>
        )}
      </SettingsCard>

      {/* Privacy */}
      <SettingsCard
        title="Privacy"
        action={
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <button
              type="button"
              onClick={() => window.api.openExternal(`${window.api.websiteUrl}/privacy`)}
              className="transition-colors hover:text-foreground hover:underline"
            >
              Privacy Policy
            </button>
            <span aria-hidden="true" className="text-muted-foreground-40">
              ·
            </span>
            <button
              type="button"
              onClick={() => window.api.openExternal(`${window.api.websiteUrl}/terms`)}
              className="transition-colors hover:text-foreground hover:underline"
            >
              Terms of Service
            </button>
          </div>
        }
      >
        {window.api.buildFromSource ? (
          <p className="text-ui text-muted-foreground">
            This build from source sends no usage data or crash reports.
          </p>
        ) : (
          <>
            <SettingsRow label="Usage data" description={telemetryOption.description}>
              <Select
                value={telemetryLevel}
                onChange={(e) =>
                  void updateConfig(telemetryLevelUpdates(e.target.value as TelemetryLevel))
                }
                className="w-44"
              >
                {TELEMETRY_LEVEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </SettingsRow>
            <SettingsRow label="Crash reports">
              <Switch
                checked={config?.errorReportingEnabled !== false}
                onCheckedChange={async (checked) => {
                  await updateConfig({ errorReportingEnabled: checked });
                }}
              />
            </SettingsRow>
          </>
        )}
      </SettingsCard>

      <SettingsHistoryCard />

      <DangerZoneCard>
        <SettingsRow label="Delete all workspaces" description="And their git worktrees">
          <Button variant="destructive" size="sm" onClick={() => setDeleteAllDialogOpen(true)}>
            Delete all
          </Button>
        </SettingsRow>
        <SettingsRow label="Clear logs">
          <Button variant="outline" size="sm" onClick={() => setClearLogsDialogOpen(true)}>
            Clear logs
          </Button>
        </SettingsRow>
        <div>
          <p className="text-ui text-muted-foreground">
            To reset Komla fully, quit it and delete <code>~/{komlaDirName}</code>.
          </p>
        </div>
      </DangerZoneCard>

      {/* Delete All Workspaces Confirmation */}
      <Dialog open={deleteAllDialogOpen} onOpenChange={setDeleteAllDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Warning className="size-5 text-error" />
              Delete all workspaces
            </DialogTitle>
            <DialogDescription>
              This will permanently delete all workspaces and their git worktrees. This action
              cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteAllDialogOpen(false)}
              disabled={isDeletingAll}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDeleteAllWorkspaces}
              disabled={isDeletingAll}
            >
              {isDeletingAll ? (
                <>
                  <Spinner size="md" className="mr-2" />
                  Deleting...
                </>
              ) : (
                'Delete all'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Clear Logs Confirmation */}
      <Dialog open={clearLogsDialogOpen} onOpenChange={setClearLogsDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Clear logs</DialogTitle>
            <DialogDescription>
              This will delete all application log files. New logs will be created as needed.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setClearLogsDialogOpen(false)}
              disabled={isClearingLogs}
            >
              Cancel
            </Button>
            <Button onClick={handleClearLogs} disabled={isClearingLogs}>
              {isClearingLogs ? (
                <>
                  <Spinner size="md" className="mr-2" />
                  Clearing...
                </>
              ) : (
                'Clear logs'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface OpenRouterKeyStatus {
  hasOpenRouterKey: boolean;
  isUsingFallbackStorage?: boolean;
}

function getApiKeyStatusText(params: {
  loading: boolean;
  error: string | null;
  status: OpenRouterKeyStatus | null | undefined;
}): string {
  if (params.loading) return 'Checking API key status...';
  if (params.error) return 'Unable to load API key status right now.';
  if (!params.status?.hasOpenRouterKey) return 'No API key saved.';
  if (params.status.isUsingFallbackStorage) {
    return 'API key saved on-device in fallback storage because secure storage is unavailable.';
  }
  return 'API key stored securely on this device.';
}
