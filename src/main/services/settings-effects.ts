import { isDeepStrictEqual } from 'node:util';

import { BrowserWindow, type WebContents } from 'electron';

import { turnedOffQueuedCommands } from '../../shared/constants/agent-capabilities';
import { IPC } from '../../shared/constants/ipc-channels';
import { sendIpcEvent } from '../lib/ipc-events';
import { createLogger } from '../lib/logger';

import { agentsMenuBarService } from './agents-menu-bar.service';
import { configService } from './config.service';
import { keepAwakeService } from './keep-awake.service';
import { metricsCollectorService } from './metrics-collector.service';
import { remoteControlHostAccessService } from './remote-control-host-access.service';
import { remoteControlKeepAwakeService } from './remote-control-keep-awake.service';
import { publishRemoteWorkspaceChange } from './remote-workspace-events';
import { remoteWorkspaceObservationService } from './remote-workspace-observation.service';
import { sshHostService } from './ssh-host.service';
import { telemetryService } from './telemetry.service';
import { windowService } from './window.service';

import type { StoredConfig } from '../../shared/types';

const logger = createLogger('SettingsEffects');

interface SettingsEffect {
  /** The settings that run it when any of them changes. */
  on: ReadonlyArray<keyof StoredConfig>;
  run: (config: StoredConfig, previous: StoredConfig) => void;
}

const EFFECTS: readonly SettingsEffect[] = [
  {
    on: ['agentSetupComplete'],
    run: (config) => {
      if (!config.agentSetupComplete) return;
      telemetryService.sendActivityEvent({
        event: 'onboarding_completed',
        sshConfigured: sshHostService.list().length > 0,
      });
    },
  },
  {
    on: ['usageTelemetryEnabled'],
    run: (config) => {
      if (config.usageTelemetryEnabled === false) metricsCollectorService.discard();
    },
  },
  {
    on: ['zoomLevel'],
    run: (config) => windowService.setZoomLevelAll(config.zoomLevel ?? 0),
  },
  {
    on: ['directRemoteEnabled', 'directRemoteKeepAwake'],
    run: (config) =>
      remoteControlKeepAwakeService.sync(config.directRemoteEnabled, config.directRemoteKeepAwake),
  },
  {
    // SSH hosts' companions tell the CLI what is off while Komla is away (ADR 0006).
    on: ['agentDisabledCapabilities', 'agentEnabledCapabilities'],
    run: (config, previous) => {
      if (isDeepStrictEqual(turnedOffQueuedCommands(config), turnedOffQueuedCommands(previous))) {
        return;
      }
      void remoteWorkspaceObservationService.reconcile();
    },
  },
  {
    on: ['keepAwakeMode'],
    run: (config) => keepAwakeService.setMode(config.keepAwakeMode),
  },
  {
    on: ['agentsMenuBarInBackgroundOnly'],
    run: (config) => agentsMenuBarService.setInBackgroundOnly(config.agentsMenuBarInBackgroundOnly),
  },
  {
    on: ['showAgentsInMenuBar'],
    run: (config) => agentsMenuBarService.setEnabled(config.showAgentsInMenuBar),
  },
  {
    on: ['agentsDoneClearedAt'],
    run: (config) => agentsMenuBarService.setDoneClearedAt(config.agentsDoneClearedAt),
  },
  {
    // A connected device gets a new list and lets go of what it may no longer open.
    on: ['directRemoteLocalAccess'],
    run: () => publishRemoteWorkspaceChange(),
  },
  {
    on: ['directRemotePasskeyWindowMinutes'],
    run: () => remoteControlHostAccessService.passkeyWindowChanged(),
  },
  {
    // The pinned agent and mode may start anywhere, so hosts check against them too.
    on: ['agentLaunchDefaultPresetId', 'agentLaunchDefaultLaunchModeId'],
    run: () => void remoteControlHostAccessService.launchRulesChanged(),
  },
  {
    // Only the host agents start on checks Agent Tokens itself.
    on: ['agentLaunchDefaultSshHostId'],
    run: () => remoteControlHostAccessService.agentTokensChanged(),
  },
];

/**
 * Every Electron window, as the menu bar's popover isn't one of windowService's. The window that
 * saved gets the settings as its reply; sent to it here too, they could undo a newer change it
 * already shows and is still saving.
 */
function tellWindows(config: StoredConfig, savedBy?: WebContents): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && window.webContents !== savedBy) {
      sendIpcEvent(window.webContents, IPC.CONFIG_CHANGED, config);
    }
  }
}

/**
 * Keeps the open windows and the rest of Komla in step with the settings from here on, whoever
 * saves them, so a caller of `configService.update` has nothing else to do. Settings read at
 * launch are applied where each part of Komla starts.
 */
export function startSettingsEffects(): () => void {
  return configService.onChange((config, previous, savedBy) => {
    const changed = (key: keyof StoredConfig) => !isDeepStrictEqual(config[key], previous[key]);
    const runs = [
      () => tellWindows(config, savedBy),
      ...EFFECTS.filter(({ on }) => on.some(changed)).map(
        ({ run }) =>
          () =>
            run(config, previous)
      ),
    ];
    // The settings are saved by now, so one effect failing stops neither the others nor the caller.
    for (const run of runs) {
      try {
        run();
      } catch (error) {
        logger.error('Could not apply a settings change', error);
      }
    }
  });
}
