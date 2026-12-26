import { exec } from 'child_process';
import { join } from 'path';

import { AGENTS_WITH_AUTO_INTEGRATIONS } from '../../../shared/constants/agents';
import { IPC } from '../../../shared/constants/ipc-channels';
import { buildSkillFetchInstruction } from '../../../shared/constants/skill-fetch-instruction';
import { getNotifyHelper, isKomlaCliBlocked } from '../../lib/komla-cli';
import { MISSING_COMMAND_ERROR } from '../../lib/missing-command';
import { antigravitySettingsService } from '../../services/antigravity-settings.service';
import { claudeSettingsService } from '../../services/claude-settings.service';
import { codexSettingsService } from '../../services/codex-settings.service';
import { configService } from '../../services/config.service';
import { httpServerService } from '../../services/http-server.service';
import { komlaSkillService } from '../../services/komla-skill.service';
import { opencodeSettingsService } from '../../services/opencode-settings.service';
import { getKomlaBasePath } from '../../services/paths';
import { sshWorkspaceService } from '../../services/ssh-workspace.service';
import { handleIpc } from '../validation/ipc-validators';

import type { KomlaSkillStatus } from '../../../shared/types/komla-skill';
import type { McpStatus } from '../../../shared/types/mcp-status';
import type { NotificationIntegrationUpdate } from '../../../shared/types/notification-integration';

interface McpCliResult {
  success: boolean;
  output?: string;
  error?: string;
}

function runMcpCliWithFallback(
  rawCommand: string,
  fallback: () => { success: boolean; error?: string },
  fallbackOutput: string
): Promise<McpCliResult> {
  const command = claudeSettingsService.loginShellCommand(rawCommand);
  return new Promise((resolve) => {
    exec(command, { timeout: 15000 }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ success: true, output: stdout.trim() });
        return;
      }
      const errMsg = stderr.trim() || error.message;
      if (MISSING_COMMAND_ERROR.test(errMsg)) {
        const result = fallback();
        resolve({
          success: result.success,
          output: result.success ? fallbackOutput : undefined,
          error: result.error,
        });
      } else {
        resolve({ success: false, error: errMsg });
      }
    });
  });
}

function buildCodexMcpStatus(port: number) {
  return {
    isConfigured: codexSettingsService.getMcpStatus().isConfigured,
    cliCommand: codexSettingsService.getMcpCliCommand(port),
    removeCliCommand: codexSettingsService.getMcpRemoveCliCommand(),
    configToml: codexSettingsService.getMcpConfigToml(port),
    settingsPath: codexSettingsService.getSettingsPath(),
  };
}

function buildAntigravityMcpStatus(port: number) {
  return {
    isConfigured: antigravitySettingsService.getMcpStatus().isConfigured,
    cliCommand: antigravitySettingsService.getMcpCliCommand(port),
    removeCliCommand: antigravitySettingsService.getMcpRemoveCliCommand(),
    settingsPath: antigravitySettingsService.getMcpSettingsPath(),
  };
}

function buildOpencodeMcpStatus(port: number) {
  return {
    isConfigured: opencodeSettingsService.getMcpStatus().isConfigured,
    cliCommand: opencodeSettingsService.getMcpCliCommand(port),
    configJson: opencodeSettingsService.getMcpConfigJson(port),
    settingsPath: opencodeSettingsService.getSettingsPath(),
  };
}

export function registerAgentSettingsHandlers(): void {
  // Claude notification handlers
  handleIpc(IPC.NOTIFICATIONS_ENABLE, async () => {
    claudeSettingsService.enableNotificationHook(
      await claudeSettingsService.getClaudeVersion({ fresh: true })
    );
    configService.update({ notificationsEnabled: true });
  });

  handleIpc(IPC.NOTIFICATIONS_DISABLE, async () => {
    claudeSettingsService.disableNotificationHook();
    configService.update({ notificationsEnabled: false });
  });

  handleIpc(
    IPC.NOTIFICATIONS_GET_HOOK_DETAILS,
    async (): Promise<{
      command: string;
      configJson: string;
      settingsPath: string;
      port: number;
      isConfigured: boolean;
      update?: NotificationIntegrationUpdate;
    }> => {
      // Asking Claude for its version starts a login shell, so only an installed integration,
      // whose update depends on it, asks. Enabling asks afresh.
      const claudeVersion = claudeSettingsService.hasNotificationHooks()
        ? await claudeSettingsService.getClaudeVersion()
        : undefined;
      return {
        command: claudeSettingsService.getHookCommand(),
        configJson: claudeSettingsService.getNotificationConfigJson(claudeVersion),
        settingsPath: claudeSettingsService.getSettingsPath(),
        port: httpServerService.getPort(),
        isConfigured: claudeSettingsService.isNotificationHookEnabled(),
        update: claudeSettingsService.getNotificationUpdate(claudeVersion),
      };
    }
  );

  // Codex notification handlers
  handleIpc(IPC.CODEX_NOTIFICATIONS_ENABLE, async () => {
    codexSettingsService.enableNotificationHook();
    configService.update({ notificationsEnabled: true });
  });

  handleIpc(IPC.CODEX_NOTIFICATIONS_DISABLE, async () => {
    codexSettingsService.disableNotificationHook();
  });

  handleIpc(
    IPC.CODEX_NOTIFICATIONS_GET_HOOK_DETAILS,
    async (): Promise<{
      command: string;
      configJson: string;
      settingsPath: string;
      port: number;
      isConfigured: boolean;
      update?: NotificationIntegrationUpdate;
      hasConflict: boolean;
      canAutoConfigure: boolean;
      conflictMessage: string | null;
      isKomlaManaged?: boolean;
    }> => {
      const status = codexSettingsService.getNotificationStatus();
      return {
        command: codexSettingsService.getNotifyCommand(),
        configJson: codexSettingsService.getNotificationConfigJson(),
        settingsPath: codexSettingsService.getHooksPath(),
        port: httpServerService.getPort(),
        isConfigured: status.isConfigured,
        update: codexSettingsService.getNotificationUpdate(),
        hasConflict: status.hasConflict,
        canAutoConfigure: status.canAutoConfigure,
        conflictMessage: status.conflictMessage,
        isKomlaManaged: status.isKomlaManaged,
      };
    }
  );

  handleIpc(
    IPC.CODEX_NOTIFICATIONS_ENABLE_FORCE,
    async (): Promise<{
      success: boolean;
      backupPath?: string;
      error?: string;
    }> => {
      const result = codexSettingsService.enableNotificationHookForce();
      if (result.success) {
        configService.update({ notificationsEnabled: true });
      }
      return result;
    }
  );

  // Antigravity CLI notification handlers
  handleIpc(IPC.ANTIGRAVITY_NOTIFICATIONS_ENABLE, async () => {
    antigravitySettingsService.enableNotificationHook();
    configService.update({ notificationsEnabled: true });
  });

  handleIpc(IPC.ANTIGRAVITY_NOTIFICATIONS_DISABLE, async () => {
    antigravitySettingsService.disableNotificationHook();
  });

  handleIpc(
    IPC.ANTIGRAVITY_NOTIFICATIONS_GET_HOOK_DETAILS,
    async (): Promise<{
      command: string;
      configJson: string;
      settingsPath: string;
      port: number;
      isConfigured: boolean;
      update?: NotificationIntegrationUpdate;
    }> => {
      return {
        command: antigravitySettingsService.getHookCommand(),
        configJson: antigravitySettingsService.getNotificationConfigJson(),
        settingsPath: antigravitySettingsService.getSettingsPath(),
        port: httpServerService.getPort(),
        isConfigured: antigravitySettingsService.isNotificationHookEnabled(),
        update: antigravitySettingsService.getNotificationUpdate(),
      };
    }
  );

  // OpenCode notification handlers
  handleIpc(IPC.OPENCODE_NOTIFICATIONS_ENABLE, async () => {
    opencodeSettingsService.enableNotificationPlugin();
    configService.update({ notificationsEnabled: true });
  });

  handleIpc(IPC.OPENCODE_NOTIFICATIONS_DISABLE, async () => {
    opencodeSettingsService.disableNotificationPlugin();
  });

  handleIpc(
    IPC.OPENCODE_NOTIFICATIONS_GET_HOOK_DETAILS,
    async (): Promise<{
      pluginContent: string;
      pluginPath: string;
      port: number;
      isConfigured: boolean;
      update?: NotificationIntegrationUpdate;
    }> => {
      return {
        pluginContent: opencodeSettingsService.getPluginContent(),
        pluginPath: opencodeSettingsService.getPluginPath(),
        port: httpServerService.getPort(),
        isConfigured: opencodeSettingsService.isNotificationPluginEnabled(),
        update: opencodeSettingsService.getNotificationUpdate(),
      };
    }
  );

  // Komla skill handlers
  handleIpc(IPC.KOMLA_SKILL_GET_STATUS, async (): Promise<KomlaSkillStatus> =>
    komlaSkillService.getStatus()
  );

  handleIpc(IPC.KOMLA_SKILL_ENABLE, async () => komlaSkillService.enable());

  handleIpc(IPC.KOMLA_SKILL_DISABLE, async () => komlaSkillService.disable());

  // MCP handlers
  handleIpc(IPC.MCP_GET_STATUS, async (_event, [agent, sshHostId]): Promise<McpStatus> => {
    if (sshHostId) sshWorkspaceService.getHost(sshHostId);
    const port = httpServerService.getPort();

    // SSH agents run their own CLI, which Windows doesn't police.
    const cliBlocked = !sshHostId && isKomlaCliBlocked();
    const { nodeCommand, script } = getNotifyHelper();
    const notifyCommand = cliBlocked
      ? `${JSON.stringify(nodeCommand.replace(/\\/g, '/'))} ${JSON.stringify(script.replace(/\\/g, '/'))} --source my-agent --event Stop`
      : 'komla notify --source my-agent --event Stop';
    const mcpCliCommand = 'komla mcp';
    const mcpConfigJson = JSON.stringify(
      {
        mcpServers: {
          komla: {
            command: 'komla',
            args: ['mcp'],
          },
        },
      },
      null,
      2
    );
    // `komla skill` prints this installed guide, which also covers hooks for a blocked CLI.
    const blockedCliFallback = cliBlocked
      ? ` If Windows refuses to run it, read \`${join(getKomlaBasePath(), 'skills', 'komla-self-integration-instructions.md').replace(/\\/g, '/')}\` instead.`
      : '';
    const integrationPrompt = `# Integrate this agent with Komla

${buildSkillFetchInstruction('self-integration')}${blockedCliFallback}

It walks through wiring up Komla's notification hook and the Komla skill, and stopping this agent asking to trust each new workspace — investigate first, then apply the changes after I approve.`;

    const genericFields = {
      generic: {
        cliCommand: mcpCliCommand,
        configJson: mcpConfigJson,
        notifyCommand,
        integrationPrompt,
      },
    };

    // Remote runtimes and generic agents only need the environment-specific payload.
    if (sshHostId || (agent && !AGENTS_WITH_AUTO_INTEGRATIONS.includes(agent))) {
      return {
        isConfigured: false,
        cliCommand: '',
        configJson: '',
        ...genericFields,
      };
    }

    // Base fields without reading Claude's config (used by per-agent paths)
    const baseFields = {
      isConfigured: false,
      cliCommand: '',
      configJson: '',
    };

    // If a specific agent was requested, only check that one
    if (agent === 'Claude Code') {
      const claudeStatus = await claudeSettingsService.getMcpStatus(port);
      return { ...claudeStatus, ...genericFields };
    }

    if (agent === 'Codex') {
      return { ...baseFields, codex: buildCodexMcpStatus(port), ...genericFields };
    }

    if (agent === 'Antigravity CLI') {
      return { ...baseFields, antigravity: buildAntigravityMcpStatus(port), ...genericFields };
    }

    if (agent === 'OpenCode') {
      return { ...baseFields, opencode: buildOpencodeMcpStatus(port), ...genericFields };
    }

    // No agent specified — return everything (used by settings page)
    const claudeStatus = await claudeSettingsService.getMcpStatus(port);
    return {
      ...claudeStatus,
      codex: buildCodexMcpStatus(port),
      antigravity: buildAntigravityMcpStatus(port),
      opencode: buildOpencodeMcpStatus(port),
      ...genericFields,
    };
  });

  handleIpc(IPC.MCP_RUN_CLI, async (): Promise<McpCliResult> => {
    const port = httpServerService.getPort();
    return runMcpCliWithFallback(
      claudeSettingsService.getMcpCliCommand(port),
      () => claudeSettingsService.enableMcpServer(port),
      'Configured via ~/.claude.json (claude CLI not in PATH)'
    );
  });

  handleIpc(IPC.MCP_RUN_REMOVE_CLI, async (): Promise<McpCliResult> =>
    runMcpCliWithFallback(
      claudeSettingsService.getMcpRemoveCliCommand(),
      () => claudeSettingsService.disableMcpServer(),
      'Removed from ~/.claude.json (claude CLI not in PATH)'
    )
  );

  handleIpc(IPC.MCP_RUN_CODEX_CLI, async (): Promise<McpCliResult> => {
    const port = httpServerService.getPort();
    return runMcpCliWithFallback(
      codexSettingsService.getMcpCliCommand(port),
      () => codexSettingsService.enableMcpServer(port),
      'Configured via ~/.codex/config.toml (codex CLI runtime not in PATH)'
    );
  });

  handleIpc(IPC.MCP_RUN_CODEX_REMOVE_CLI, async (): Promise<McpCliResult> =>
    runMcpCliWithFallback(
      codexSettingsService.getMcpRemoveCliCommand(),
      () => codexSettingsService.disableMcpServer(),
      'Removed from ~/.codex/config.toml (codex CLI not in PATH)'
    )
  );

  handleIpc(IPC.MCP_RUN_ANTIGRAVITY_CLI, async (): Promise<McpCliResult> => {
    const port = httpServerService.getPort();
    return runMcpCliWithFallback(
      antigravitySettingsService.getMcpCliCommand(port),
      () => antigravitySettingsService.enableMcpServer(port),
      'Configured via ~/.gemini/config/mcp_config.json (agy not in PATH)'
    );
  });

  handleIpc(IPC.MCP_RUN_ANTIGRAVITY_REMOVE_CLI, async (): Promise<McpCliResult> =>
    runMcpCliWithFallback(
      antigravitySettingsService.getMcpRemoveCliCommand(),
      () => antigravitySettingsService.disableMcpServer(),
      'Removed from ~/.gemini/config/mcp_config.json (agy not in PATH)'
    )
  );
}
