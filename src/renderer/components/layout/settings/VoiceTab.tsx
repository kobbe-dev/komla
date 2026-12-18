import { useEffect, useState } from 'react';

import { SettingsCard } from '@/components/layout/settings/SettingsCard';
import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useVoiceEngine } from '@/hooks/useVoiceEngine';
import { useConfigStore } from '@/stores/config.store';
import { getDoubleTapKey, isDoubleTapShortcut, useShortcutsStore } from '@/stores/shortcuts.store';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceStore } from '@/stores/voice.store';

import { HEX_DOWNLOAD_URL, type VoiceEngine } from '../../../../shared/types/hex';

/** The command that installs Hex here, if one does. */
function hexInstallCommand(platform: string): string | null {
  if (platform === 'darwin') return 'brew install --cask anomalyco/tap/hex';
  if (platform === 'linux') return 'curl -fsSL https://anoma.ly/hex/install-linux.sh | sh';
  return null;
}

export function VoiceTab() {
  const config = useConfigStore((s) => s.config);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const voiceShortcutRaw = useShortcutsStore((s) => s.getShortcut('voice.record'));
  const voiceShortcutDisplay = useShortcutsStore((s) => s.getDisplayShortcut('voice.record'));

  const {
    models,
    downloadingModelId,
    downloadProgress,
    loadModels,
    selectModel,
    downloadModel,
    deleteModel,
    cancelDownload,
  } = useVoiceStore();

  const { engine, offersBuiltin } = useVoiceEngine();
  // Phone dictation still runs on a built-in model, so its list stays a click away.
  const [showPhoneModels, setShowPhoneModels] = useState(false);
  const hexInstalled = useVoiceStore((s) => s.hexStatus?.installed ?? null);
  const loadHexStatus = useVoiceStore((s) => s.loadHexStatus);

  useEffect(() => {
    void loadModels();
  }, [loadModels]);

  // Check for Hex again on open and on coming back, as after installing it.
  useEffect(() => {
    const check = () => void loadHexStatus().catch(() => {});
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [loadHexStatus]);

  const updateVoice = (changes: Partial<NonNullable<NonNullable<typeof config>['voice']>>) =>
    void updateConfig({
      voice: {
        ...config?.voice,
        modelId: config?.voice?.modelId ?? 'parakeet-tdt-0.6b-v3-int8',
        modelPath: config?.voice?.modelPath ?? null,
        enabled: config?.voice?.enabled ?? false,
        autoRecord: config?.voice?.autoRecord ?? false,
        transcribeAction: 'fill',
        ...changes,
      },
    });

  // Dictation uses the current model, so another downloaded model doesn't make it ready.
  const hasReadyModel = models.some((model) => model.isCurrent && model.status === 'ready');

  return (
    <div className="space-y-6">
      <SettingsCard
        title="Voice input"
        description="Dictate prompts in any terminal or the new workspace dialog"
      >
        {offersBuiltin && (
          <SettingsRow label="Engine">
            {({ labelId }) => (
              <SegmentedControl<VoiceEngine>
                aria-labelledby={labelId}
                size="md"
                value={engine}
                onValueChange={(next) => updateVoice({ engine: next })}
                options={[
                  { value: 'hex', label: 'Hex' },
                  { value: 'builtin', label: 'Built-in' },
                ]}
              />
            )}
          </SettingsRow>
        )}
        {engine === 'hex' && hexInstalled === false && <HexInstallRow />}
        <SettingsRow label="Record shortcut">
          {engine === 'hex' ? (
            <span className="text-xs text-muted-foreground">Hex’s own shortcut</span>
          ) : (
            <div className="flex items-center gap-3">
              <VoiceShortcutKeys raw={voiceShortcutRaw} display={voiceShortcutDisplay} />
              <button
                type="button"
                onClick={() =>
                  window.dispatchEvent(new CustomEvent('open-settings', { detail: 'shortcuts' }))
                }
                className="text-xs font-medium text-muted-foreground underline decoration-muted-foreground/40 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground"
              >
                Change shortcut
              </button>
            </div>
          )}
        </SettingsRow>
        <SettingsRow
          label="Auto-record in workspace dialog"
          description="Records as it opens; typing cancels, Enter transcribes"
        >
          <Switch
            checked={config?.voice?.autoRecord === true}
            onCheckedChange={(checked) => updateVoice({ autoRecord: checked })}
          />
        </SettingsRow>
      </SettingsCard>

      {!offersBuiltin && !showPhoneModels && (
        <SettingsCard
          title="Phone dictation"
          description="Dictating from your phone uses a model on this computer"
        >
          <SettingsRow label="No model downloaded">
            <Button
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setShowPhoneModels(true)}
            >
              Choose a model
            </Button>
          </SettingsRow>
        </SettingsCard>
      )}

      {(offersBuiltin || showPhoneModels) && (
        <SettingsCard
          title="Transcription model"
          description={
            engine === 'hex'
              ? 'For dictating from your phone; runs on this computer'
              : hasReadyModel
                ? 'Runs on this computer; memory use is approximate'
                : 'Download a model to start dictating, on this computer'
          }
        >
          {models.length === 0 && (
            <p className="text-[13px] text-muted-foreground">Loading models…</p>
          )}
          <VoiceModelList
            models={models}
            downloadingModelId={downloadingModelId}
            downloadProgress={downloadProgress}
            onDownload={downloadModel}
            onCancelDownload={cancelDownload}
            onSelect={selectModel}
            onDelete={deleteModel}
          />
        </SettingsCard>
      )}
    </div>
  );
}

function HexInstallRow() {
  const command = hexInstallCommand(window.api.platform);
  return (
    <SettingsRow
      label="Hex isn’t installed"
      description={
        command ? (
          <code className="font-mono text-2xs break-all select-text">{command}</code>
        ) : (
          'Install it, then dictate with its shortcut'
        )
      }
    >
      <div className="flex items-center gap-1.5">
        {command && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => {
              window.api.copyToClipboard(command);
              useToastStore.getState().addToast('Install command copied', 'success');
            }}
          >
            Copy command
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => void window.api.openExternal(HEX_DOWNLOAD_URL)}
        >
          Download Hex
        </Button>
      </div>
    </SettingsRow>
  );
}

type VoiceModelStatus =
  | 'unknown'
  | 'not-downloaded'
  | 'downloading'
  | 'extracting'
  | 'ready'
  | 'error';

interface VoiceModelListItem {
  id: string;
  name: string;
  description: string;
  sizeMB: number;
  runtimeMemoryMB: string;
  status: VoiceModelStatus;
  isCurrent: boolean;
}

interface VoiceModelListProps {
  models: VoiceModelListItem[];
  downloadingModelId: string | null;
  downloadProgress: { percent: number } | null;
  onDownload: (id: string) => Promise<void>;
  onCancelDownload: () => Promise<void>;
  onSelect: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

function VoiceModelList(props: VoiceModelListProps) {
  // Derive the in-flight model from authoritative status as well as the local
  // downloadingModelId — the latter is null after a renderer reload mid-download.
  const inFlightModel = props.models.find(
    (m) => m.status === 'downloading' || m.status === 'extracting'
  );
  const inFlightId = props.downloadingModelId ?? inFlightModel?.id ?? null;
  return (
    <>
      {props.models.map((model) => (
        <VoiceModelRow
          key={model.id}
          model={model}
          isDownloading={inFlightId === model.id}
          anotherDownloading={inFlightId !== null && inFlightId !== model.id}
          downloadProgress={props.downloadProgress}
          onDownload={props.onDownload}
          onCancelDownload={props.onCancelDownload}
          onSelect={props.onSelect}
          onDelete={props.onDelete}
        />
      ))}
    </>
  );
}

interface VoiceModelRowProps {
  model: VoiceModelListItem;
  isDownloading: boolean;
  anotherDownloading: boolean;
  downloadProgress: { percent: number } | null;
  onDownload: (id: string) => Promise<void>;
  onCancelDownload: () => Promise<void>;
  onSelect: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

function VoiceModelRow({
  model,
  isDownloading,
  anotherDownloading,
  downloadProgress,
  onDownload,
  onCancelDownload,
  onSelect,
  onDelete,
}: VoiceModelRowProps) {
  const showProgress = isDownloading && downloadProgress;
  const inUse = model.isCurrent && model.status === 'ready';
  return (
    <div className="flex items-center gap-3 !py-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{model.name}</span>
          {inUse && <Badge tone="primary">In use</Badge>}
          {model.status === 'ready' && !inUse && <Badge tone="success">Downloaded</Badge>}
          {model.status === 'error' && <Badge tone="error">Error</Badge>}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{model.description}</p>
        <p className="text-xs text-muted-foreground-80">
          ~{model.sizeMB} MB download · {model.runtimeMemoryMB} memory while transcribing
        </p>{' '}
        {showProgress && (
          <div className="mt-1.5 flex items-center gap-2">
            <div className="h-1 w-32 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${downloadProgress.percent}%` }}
              />
            </div>
            <span className="text-2xs text-muted-foreground tabular-nums">
              {Math.round(downloadProgress.percent)}%
            </span>
          </div>
        )}
        {model.status === 'extracting' && (
          <div className="mt-1">
            <span className="text-2xs text-muted-foreground">
              <Spinner size="xs" className="mr-1 inline" />
              Extracting...
            </span>
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {model.status === 'not-downloaded' && !isDownloading && !anotherDownloading && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => void onDownload(model.id)}
          >
            Download
          </Button>
        )}
        {model.status === 'downloading' && isDownloading && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground"
            onClick={() => void onCancelDownload()}
          >
            Cancel
          </Button>
        )}
        {model.status === 'error' && !anotherDownloading && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => void onDownload(model.id)}
          >
            Retry
          </Button>
        )}
        {model.status === 'ready' && !model.isCurrent && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() => void onSelect(model.id)}
          >
            Use
          </Button>
        )}
        {model.status === 'ready' && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs text-muted-foreground hover:text-error"
            onClick={() => void onDelete(model.id)}
          >
            Delete
          </Button>
        )}
      </div>
    </div>
  );
}

const isMacPlatform = typeof window !== 'undefined' && window.api?.platform === 'darwin';

const DOUBLE_TAP_KEY_SYMBOL: Record<string, { mac: string; other: string }> = {
  Shift: { mac: '⇧', other: 'Shift' },
  Meta: { mac: '⌘', other: 'Meta' },
  Ctrl: { mac: '⌃', other: 'Ctrl' },
  Alt: { mac: '⌥', other: 'Alt' },
};

/** The keys that start a recording, as the Shortcuts page shows them. */
function VoiceShortcutKeys({ raw, display }: { raw: string | null; display: string }) {
  if (!raw) {
    return <Kbd className="border-dashed bg-transparent text-muted-foreground-60">Not set</Kbd>;
  }
  if (isDoubleTapShortcut(raw)) {
    const key = getDoubleTapKey(raw);
    const symbolEntry = key ? DOUBLE_TAP_KEY_SYMBOL[key] : undefined;
    const symbol = symbolEntry
      ? isMacPlatform
        ? symbolEntry.mac
        : symbolEntry.other
      : (key ?? '');
    return <Kbd title={`Double-press ${key ?? symbol}`}>{symbol} ×2</Kbd>;
  }
  return <Kbd>{display}</Kbd>;
}
