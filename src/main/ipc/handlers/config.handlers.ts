import { BrowserWindow } from 'electron';

import { IPC } from '../../../shared/constants/ipc-channels';
import {
  CustomEndpointTestResult,
  LocalPortHolder,
  SshConfigHost,
  SshHost,
  SshHostSetupResult,
  SshHostStatus,
  SshIntegrationStatus,
  SshIntegrationUpdates,
  SshForwardedPort,
  SshPortForwardStatus,
  UtilityOpenRouterKeyStatus,
  type AppConfig,
} from '../../../shared/types';
import { sendIpcEvent } from '../../lib/ipc-events';
import { categoryService, Category } from '../../services/category.service';
import { configService } from '../../services/config.service';
import { remoteControlHostAccessService } from '../../services/remote-control-host-access.service';
import { listSshConfigHosts } from '../../services/ssh-config-hosts';
import { sshConnectionService } from '../../services/ssh-connection.service';
import { sshHostConnectionService } from '../../services/ssh-host-connection.service';
import { sshHostStatusService } from '../../services/ssh-host-status.service';
import { sshHostService } from '../../services/ssh-host.service';
import { sshPortForwardService } from '../../services/ssh-port-forward.service';
import { sshWorkspaceService } from '../../services/ssh-workspace.service';
import { utilityInferenceService } from '../../services/utility-inference.service';
import { utilitySecretService } from '../../services/utility-secret.service';
import { workspaceService } from '../../services/workspace.service';
import { handleIpc } from '../validation/ipc-validators';

function broadcastSshHostsChanged(): void {
  const hosts = sshHostService.list();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      sendIpcEvent(window.webContents, IPC.SSH_HOSTS_CHANGED, hosts);
    }
  }
}

function broadcastSshIntegrationUpdates(updates: Record<string, SshIntegrationUpdates>): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      sendIpcEvent(window.webContents, IPC.SSH_INTEGRATION_UPDATES_CHANGED, updates);
    }
  }
}

export function registerConfigHandlers(): void {
  sshWorkspaceService.onIntegrationUpdatesChanged(broadcastSshIntegrationUpdates);

  // Config handlers
  handleIpc(IPC.CONFIG_GET, async (): Promise<AppConfig> => {
    return configService.get();
  });

  handleIpc(IPC.CONFIG_UPDATE, async (event, [updates]): Promise<AppConfig> => {
    return configService.update(
      updates.usageTelemetryEnabled === undefined
        ? updates
        : { ...updates, usageTelemetryConsentAnswered: true },
      event.sender
    );
  });

  handleIpc(IPC.SSH_LIST_HOSTS, async (): Promise<SshHost[]> => {
    return sshHostService.list();
  });

  handleIpc(IPC.SSH_LIST_CONFIG_HOSTS, (): Promise<SshConfigHost[]> => listSshConfigHosts());

  handleIpc(IPC.SSH_HOST_STATUSES_GET, (): SshHostStatus[] => sshHostStatusService.list());
  handleIpc(IPC.SSH_HOST_CHECK, (_, [hostId]): Promise<SshHostStatus | undefined> =>
    sshConnectionService.checkHost(sshWorkspaceService.getHost(hostId))
  );
  handleIpc(IPC.SSH_HOST_SET_CONNECTED, (_, [hostId, connected]): Promise<void> =>
    sshHostConnectionService.setConnected(hostId, connected)
  );
  sshHostStatusService.onChange((statuses) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed())
        sendIpcEvent(window.webContents, IPC.SSH_HOST_STATUSES_CHANGED, statuses);
    }
  });

  handleIpc(IPC.SSH_SAVE_HOST, async (_, [host]): Promise<SshHost> => {
    workspaceService.assertSshHostConnectionUpdateAllowed(host);
    const saved = sshHostService.save(host);
    sshWorkspaceService.forgetHost(saved.id);
    void sshPortForwardService.reconcileHostPortForwards(saved);
    broadcastSshHostsChanged();
    // Marking a host isolated or not changes which modes agents may start there.
    void remoteControlHostAccessService.launchRulesChanged();
    // A host added on this device brings along the workspaces other devices started there.
    if (!saved.setupPending) void workspaceService.sshSync.syncSoon(saved.id, { now: true });
    return saved;
  });

  handleIpc(IPC.CONFIG_SAVE_OPENROUTER_API_KEY, async (_, [apiKey]): Promise<void> => {
    await utilitySecretService.setOpenRouterApiKey(apiKey);
  });

  handleIpc(IPC.CONFIG_CLEAR_OPENROUTER_API_KEY, async (): Promise<void> => {
    await utilitySecretService.clearOpenRouterApiKey();
  });

  handleIpc(IPC.CONFIG_GET_OPENROUTER_KEY_STATUS, async (): Promise<UtilityOpenRouterKeyStatus> => {
    const status = await utilitySecretService.getStatus();
    return {
      hasOpenRouterKey: status.hasKey,
      isUsingFallbackStorage: status.storage === 'file',
    };
  });

  handleIpc(IPC.CONFIG_TEST_CUSTOM_ENDPOINT, async (): Promise<CustomEndpointTestResult> => {
    return utilityInferenceService.testCustomEndpoint();
  });

  handleIpc(IPC.CONFIG_VERIFY_SSH_HOST, async (_, [host, options]): Promise<SshHostSetupResult> => {
    return options?.prepare
      ? sshWorkspaceService.verifyAndPrepareHost(host)
      : sshWorkspaceService.checkHostCapabilities(host);
  });

  handleIpc(
    IPC.SSH_DELETE_HOST,
    async (_, [hostId, options]): Promise<{ deletedWorkspaceIds: string[] }> => {
      const result = await workspaceService.deleteSshHost(hostId, options);
      await sshPortForwardService.stopHostPortForwards(hostId);
      broadcastSshHostsChanged();
      // Projects that chose the host follow Settings again, so the pinned host takes them.
      remoteControlHostAccessService.agentTokensChanged();
      return result;
    }
  );

  handleIpc(IPC.SSH_GET_INTEGRATION_STATUS, async (_, [hostId]): Promise<SshIntegrationStatus> => {
    return sshWorkspaceService.getIntegrationStatus(hostId);
  });

  handleIpc(
    IPC.SSH_GET_CACHED_INTEGRATION_UPDATES,
    async (): Promise<Record<string, SshIntegrationUpdates>> => {
      return sshWorkspaceService.getCachedIntegrationUpdates();
    }
  );

  handleIpc(IPC.SSH_GET_PORT_FORWARD_STATUS, async (_, [hostId]): Promise<SshPortForwardStatus> => {
    return sshPortForwardService.getHostPortForwardStatus(hostId);
  });

  handleIpc(IPC.SSH_LIST_FORWARDED_PORTS, (): SshForwardedPort[] =>
    sshPortForwardService.listForwardedPorts()
  );

  handleIpc(IPC.SSH_FIND_LOCAL_PORT_HOLDER, (_, [port]): Promise<LocalPortHolder | null> =>
    sshPortForwardService.findLocalPortHolder(port)
  );

  handleIpc(IPC.SSH_STOP_DESKTOP_FORWARD, async (_, [hostId, remotePort]): Promise<void> => {
    await sshPortForwardService.stopDesktopForward(hostId, remotePort);
  });

  handleIpc(IPC.SSH_ENABLE_INTEGRATION, async (_, [hostId, agent, type]): Promise<void> => {
    return sshWorkspaceService.enableIntegration(hostId, agent, type);
  });

  handleIpc(IPC.SSH_DISABLE_INTEGRATION, async (_, [hostId, agent, type]): Promise<void> => {
    return sshWorkspaceService.disableIntegration(hostId, agent, type);
  });

  handleIpc(IPC.SSH_SET_KOMLA_SKILL, async (_, [hostId, enabled]): Promise<void> => {
    return sshWorkspaceService.setKomlaSkill(hostId, enabled);
  });

  // Category handlers
  handleIpc(IPC.CATEGORY_LIST, async (): Promise<Category[]> => {
    return categoryService.list();
  });

  handleIpc(IPC.CATEGORY_CREATE, async (_, [name, parentId]): Promise<Category> => {
    return categoryService.create(name, parentId);
  });

  handleIpc(IPC.CATEGORY_UPDATE, async (_, [id, updates]): Promise<Category> => {
    return categoryService.update(id, updates);
  });

  handleIpc(IPC.CATEGORY_DELETE, async (_, [id]): Promise<void> => {
    return categoryService.delete(id);
  });

  handleIpc(IPC.CATEGORY_GET_SETTINGS_PATH, async (): Promise<string> => {
    return categoryService.getSettingsPath();
  });
}
