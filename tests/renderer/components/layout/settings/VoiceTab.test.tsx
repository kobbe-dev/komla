/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const voice = vi.hoisted(() => ({
  models: [] as Array<Record<string, unknown>>,
  cancelDownload: vi.fn(),
  hexInstalled: false,
  engine: undefined as 'builtin' | 'hex' | undefined,
  updateConfig: vi.fn(),
}));

vi.mock('../../../../../src/renderer/stores/voice.store', () => {
  const state = () => ({
    models: voice.models,
    downloadingModelId: null,
    downloadProgress: null,
    loadModels: vi.fn(),
    selectModel: vi.fn(),
    downloadModel: vi.fn(),
    deleteModel: vi.fn(),
    cancelDownload: voice.cancelDownload,
    hexStatus: { installed: voice.hexInstalled, running: false, capture: 'unknown' },
    builtinModelDownloaded: voice.models.some((m) => m.status !== 'not-downloaded'),
    loadHexStatus: () => Promise.resolve(),
  });
  return {
    useVoiceStore: (selector?: (s: ReturnType<typeof state>) => unknown) =>
      selector ? selector(state()) : state(),
  };
});

vi.mock('../../../../../src/renderer/stores/config.store', () => ({
  useConfigStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      config: voice.engine ? { voice: { engine: voice.engine } } : null,
      updateConfig: voice.updateConfig,
    }),
}));

vi.mock('../../../../../src/renderer/stores/shortcuts.store', () => ({
  useShortcutsStore: (
    selector: (state: { getShortcut: () => string; getDisplayShortcut: () => string }) => unknown
  ) => selector({ getShortcut: () => 'Cmd+Shift+V', getDisplayShortcut: () => '⌘⇧V' }),
  isDoubleTapShortcut: () => false,
  getDoubleTapKey: () => null,
}));

import { VoiceTab } from '../../../../../src/renderer/components/layout/settings/VoiceTab';

function model(id: string, status: string, isCurrent: boolean) {
  return {
    id,
    name: id,
    description: '',
    sizeMB: 100,
    runtimeMemoryMB: '~200 MB',
    status,
    isCurrent,
  };
}

describe('VoiceTab', () => {
  beforeEach(() => {
    voice.models = [];
    voice.hexInstalled = false;
    voice.engine = undefined;
    voice.updateConfig.mockClear();
  });

  it('asks for a download while only a model other than the current one is downloaded', () => {
    voice.models = [model('v3', 'not-downloaded', true), model('small', 'ready', false)];
    render(<VoiceTab />);

    expect(screen.getByText(/Download a model to start dictating/)).toBeInTheDocument();
  });

  it('shows the record shortcut in a row, with a way to change it', () => {
    voice.models = [model('v3', 'ready', true)];
    const opened = vi.fn();
    window.addEventListener('open-settings', opened);
    render(<VoiceTab />);

    expect(screen.getByText('Record shortcut')).toBeInTheDocument();
    expect(screen.getByText('⌘⇧V')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change shortcut' }));
    expect((opened.mock.lastCall?.[0] as CustomEvent).detail).toBe('shortcuts');
    window.removeEventListener('open-settings', opened);
  });

  it('says how to record once the current model is downloaded', () => {
    voice.models = [model('v3', 'ready', true)];
    render(<VoiceTab />);

    expect(screen.queryByText(/Download a model/)).not.toBeInTheDocument();
    expect(screen.getByText('In use')).toBeInTheDocument();
  });

  it('can cancel a download in progress', () => {
    voice.models = [model('v3', 'downloading', true)];
    render(<VoiceTab />);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(voice.cancelDownload).toHaveBeenCalled();
  });

  it('offers only Hex to those without a built-in model', () => {
    voice.models = [model('v3', 'not-downloaded', true)];
    Object.assign(window, { api: { ...window.api, platform: 'linux' } });
    render(<VoiceTab />);

    expect(screen.queryByRole('radio', { name: 'Built-in' })).not.toBeInTheDocument();
    expect(screen.queryByText('Transcription model')).not.toBeInTheDocument();
    expect(screen.getByText('Hex isn’t installed')).toBeInTheDocument();
    expect(screen.getByText('Hex’s own shortcut')).toBeInTheDocument();
  });

  it('still lets those without a model get one for phone dictation', () => {
    voice.models = [model('v3', 'not-downloaded', true)];
    Object.assign(window, { api: { ...window.api, platform: 'linux' } });
    render(<VoiceTab />);

    fireEvent.click(screen.getByRole('button', { name: 'Choose a model' }));
    expect(screen.getByText('Transcription model')).toBeInTheDocument();
    expect(
      screen.getByText('For dictating from your phone; runs on this computer')
    ).toBeInTheDocument();
  });

  it('uses Hex once it is installed, leaving the shortcut to Hex', () => {
    voice.models = [model('v3', 'ready', true)];
    voice.hexInstalled = true;
    render(<VoiceTab />);

    expect(screen.getByRole('radio', { name: 'Hex' })).toBeChecked();
    expect(screen.getByText('Hex’s own shortcut')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change shortcut' })).not.toBeInTheDocument();
    expect(screen.getByText(/For dictating from your phone/)).toBeInTheDocument();
  });

  it('points to Hex when it is chosen but not installed', () => {
    voice.models = [model('v3', 'ready', true)];
    voice.engine = 'hex';
    const openExternal = vi.fn();
    Object.assign(window, { api: { ...window.api, platform: 'darwin', openExternal } });
    render(<VoiceTab />);

    expect(screen.getByText('Hex isn’t installed')).toBeInTheDocument();
    expect(screen.getByText('brew install --cask anomalyco/tap/hex')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download Hex' }));
    expect(openExternal).toHaveBeenCalledWith('https://anoma.ly/hex');
  });

  it('saves the engine picked', () => {
    voice.models = [model('v3', 'ready', true)];
    voice.hexInstalled = true;
    render(<VoiceTab />);

    fireEvent.click(screen.getByRole('radio', { name: 'Built-in' }));

    expect(voice.updateConfig).toHaveBeenCalledWith({
      voice: expect.objectContaining({ engine: 'builtin' }),
    });
  });
});
