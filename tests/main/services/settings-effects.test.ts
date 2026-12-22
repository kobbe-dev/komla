import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMockBrowserWindow, mockElectron } from '../../mocks/electron';

import type { AppConfig } from '../../../src/main/services/config.service';

vi.mock('electron', () => mockElectron());

const effects = vi.hoisted(() => ({
  sendActivityEvent: vi.fn(),
  discard: vi.fn(),
  setZoomLevelAll: vi.fn(),
  syncRemoteKeepAwake: vi.fn(),
  setKeepAwakeMode: vi.fn(),
  reconcile: vi.fn(),
  setEnabled: vi.fn(),
  setInBackgroundOnly: vi.fn(),
  setDoneClearedAt: vi.fn(),
  publishRemoteWorkspaceChange: vi.fn(),
  passkeyWindowChanged: vi.fn(),
  launchRulesChanged: vi.fn(async () => {}),
  agentTokensChanged: vi.fn(),
}));
vi.mock('../../../src/main/services/telemetry.service', () => ({
  telemetryService: { sendActivityEvent: effects.sendActivityEvent },
}));
vi.mock('../../../src/main/services/metrics-collector.service', () => ({
  metricsCollectorService: { discard: effects.discard },
}));
vi.mock('../../../src/main/services/window.service', () => ({
  windowService: { setZoomLevelAll: effects.setZoomLevelAll },
}));
vi.mock('../../../src/main/services/remote-control-keep-awake.service', () => ({
  remoteControlKeepAwakeService: { sync: effects.syncRemoteKeepAwake },
}));
vi.mock('../../../src/main/services/keep-awake.service', () => ({
  keepAwakeService: { setMode: effects.setKeepAwakeMode },
}));
vi.mock('../../../src/main/services/remote-workspace-observation.service', () => ({
  remoteWorkspaceObservationService: { reconcile: effects.reconcile },
}));
vi.mock('../../../src/main/services/agents-menu-bar.service', () => ({
  agentsMenuBarService: effects,
}));
vi.mock('../../../src/main/services/remote-workspace-events', () => ({
  publishRemoteWorkspaceChange: effects.publishRemoteWorkspaceChange,
}));
vi.mock('../../../src/main/services/remote-control-host-access.service', () => ({
  remoteControlHostAccessService: effects,
}));
vi.mock('../../../src/main/services/ssh-host.service', () => ({
  sshHostService: { list: () => [] },
}));

type Effect = keyof typeof effects;

describe('settings effects', () => {
  let folder: string;
  let window: ReturnType<typeof createMockBrowserWindow>;
  let configService: typeof import('../../../src/main/services/config.service').configService;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    folder = mkdtempSync(join(tmpdir(), 'komla-settings-effects-'));
    vi.stubEnv('KOMLA_DATA_DIR', folder);
    const { BrowserWindow } = (await import('electron')) as unknown as {
      BrowserWindow: { getAllWindows: ReturnType<typeof vi.fn> };
    };
    window = createMockBrowserWindow();
    BrowserWindow.getAllWindows.mockReturnValue([
      createMockBrowserWindow({ isDestroyed: vi.fn(() => true) }),
      window,
    ]);
    ({ configService } = await import('../../../src/main/services/config.service'));
    const { startSettingsEffects } = await import('../../../src/main/services/settings-effects');
    startSettingsEffects();
  });

  afterEach(() => {
    // Writes a save still waiting, which would otherwise come after the folder is gone.
    configService.flush();
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('tells every open window, whoever saved the settings', () => {
    const config = configService.update({ theme: 'dark' });

    expect(window.webContents.send).toHaveBeenCalledExactlyOnceWith('config:changed', config);
  });

  it('leaves out the window that saved, which has the settings as its reply', async () => {
    const { BrowserWindow } = await import('electron');
    const saving = createMockBrowserWindow();
    vi.mocked(BrowserWindow.getAllWindows).mockReturnValue([saving, window] as never);

    configService.update({ hiddenProjectIds: ['project-a'] }, saving.webContents as never);

    expect(saving.webContents.send).not.toHaveBeenCalled();
    expect(window.webContents.send).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a save that changes nothing', () => {
    configService.update({ keepAwakeMode: configService.get().keepAwakeMode });

    expect(window.webContents.send).not.toHaveBeenCalled();
    expect(effects.setKeepAwakeMode).not.toHaveBeenCalled();
  });

  it('keeps a chosen voice model when a window then saves another voice setting', async () => {
    const { voiceTranscriptionService } =
      await import('../../../src/main/services/voice-transcription.service');
    let shown = configService.get();
    window.webContents.send.mockImplementation((_channel: string, config: AppConfig) => {
      shown = config;
    });
    const model = voiceTranscriptionService
      .getAvailableModels()
      .find(({ id }) => id !== shown.voice?.modelId)!;

    voiceTranscriptionService.selectModel(model.id);
    // Settings saves the voice settings it shows with the one that changed.
    configService.update({ voice: { ...shown.voice!, autoRecord: true } });

    expect(configService.get().voice).toMatchObject({ modelId: model.id, autoRecord: true });
  });

  it.each<[Partial<AppConfig>, Effect, unknown[]]>([
    [{ zoomLevel: 1 }, 'setZoomLevelAll', [1]],
    [{ keepAwakeMode: 'always' }, 'setKeepAwakeMode', ['always']],
    [{ directRemoteEnabled: true }, 'syncRemoteKeepAwake', [true, false]],
    [{ directRemoteKeepAwake: true }, 'syncRemoteKeepAwake', [false, true]],
    [{ agentsMenuBarInBackgroundOnly: true }, 'setInBackgroundOnly', [true]],
    [{ agentsDoneClearedAt: 1_000 }, 'setDoneClearedAt', [1_000]],
    [{ directRemotePasskeyWindowMinutes: 60 }, 'passkeyWindowChanged', []],
    [{ agentLaunchDefaultPresetId: 'claude' }, 'launchRulesChanged', []],
    [{ agentLaunchDefaultLaunchModeId: 'plan' }, 'launchRulesChanged', []],
    [{ agentLaunchDefaultSshHostId: 'host-2' }, 'agentTokensChanged', []],
  ])('%j runs only %s', (updates, effect, args) => {
    configService.update(updates);

    expect(effects[effect]).toHaveBeenCalledExactlyOnceWith(...args);
    for (const [name, other] of Object.entries(effects)) {
      if (name !== effect) expect(other, name).not.toHaveBeenCalled();
    }
  });

  it.each<[keyof AppConfig, Effect]>([
    ['showAgentsInMenuBar', 'setEnabled'],
    ['directRemoteLocalAccess', 'publishRemoteWorkspaceChange'],
  ])('applies %s as it is switched', (setting, effect) => {
    configService.update({ [setting]: !configService.get()[setting] });

    expect(effects[effect]).toHaveBeenCalledTimes(1);
  });

  it('reports finished setup once', () => {
    configService.update({ agentSetupComplete: true });
    configService.update({ agentSetupComplete: true, theme: 'dark' });

    expect(effects.sendActivityEvent).toHaveBeenCalledExactlyOnceWith({
      event: 'onboarding_completed',
      sshConfigured: false,
    });
  });

  it('discards collected metrics when analytics is turned off, not on', () => {
    configService.update({ usageTelemetryEnabled: true, usageTelemetryConsentAnswered: true });
    expect(effects.discard).not.toHaveBeenCalled();
    configService.update({ usageTelemetryEnabled: false });
    expect(effects.discard).toHaveBeenCalledTimes(1);
  });

  it('tells SSH hosts only about turned-off commands they answer for', () => {
    configService.update({ agentDisabledCapabilities: ['preview.open'] });
    expect(effects.reconcile).not.toHaveBeenCalled();
    configService.update({ agentDisabledCapabilities: ['workspace.tag'] });
    expect(effects.reconcile).toHaveBeenCalledTimes(1);
  });

  it('applies the rest of a change when one effect fails', () => {
    effects.setZoomLevelAll.mockImplementationOnce(() => {
      throw new Error('window gone');
    });

    const config = configService.update({ zoomLevel: 1, keepAwakeMode: 'always' });

    expect(config.zoomLevel).toBe(1);
    expect(effects.setKeepAwakeMode).toHaveBeenCalledWith('always');
  });
});
