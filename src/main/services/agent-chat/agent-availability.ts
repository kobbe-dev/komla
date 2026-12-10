import { createLogger } from '../../lib/logger';
import { buildTerminalEnv } from '../../lib/shell';
import { sshWorkspaceService } from '../ssh-workspace.service';
import { workspaceService } from '../workspace.service';

import { installedLocalAgents, localChatsUnsupported } from './agent-launch';
import { installedRemoteAgents } from './remote-agent-launch';

import type { AgentChatAgentId, AgentChatAvailability } from '../../../shared/types/agent-chat';

const logger = createLogger('AgentChatAvailability');

/** How long a lookup answers for its place, so menus opened together share one. */
const FRESH_MS = 15_000;

/** Lookups by where chats run, 'local' or an SSH host's id. */
const lookups = new Map<string, { at: number; installed: Promise<AgentChatAgentId[] | null> }>();

function cached(
  key: string,
  look: () => Promise<AgentChatAgentId[] | null>
): Promise<AgentChatAgentId[] | null> {
  const existing = lookups.get(key);
  if (existing && Date.now() - existing.at < FRESH_MS) return existing.installed;
  const installed = look().catch((error: unknown) => {
    logger.debug('Agent chat lookup failed', { key, error: String(error) });
    return null;
  });
  lookups.set(key, { at: Date.now(), installed });
  return installed;
}

/**
 * Which agents the workspace's chats can run, found where they run: on this computer, or on its
 * SSH host. Finding none counts as not knowing, so a lookup that went wrong doesn't hide them all.
 */
export async function agentChatAvailability(workspaceId: string): Promise<AgentChatAvailability> {
  const workspace = workspaceService.get(workspaceId);
  if (!workspace) return { installed: null };
  const backend = workspace.backend?.kind === 'ssh' ? workspace.backend : undefined;
  let installed: AgentChatAgentId[] | null;
  if (backend) {
    // The host is looked up inside, so one that's gone counts as not knowing.
    installed = await cached(`ssh:${backend.hostId}`, async () =>
      installedRemoteAgents(sshWorkspaceService.getHost(backend.hostId))
    );
  } else {
    const unsupported = localChatsUnsupported();
    if (unsupported) return { installed: [], unsupported };
    installed = await cached('local', () => installedLocalAgents(buildTerminalEnv()));
  }
  return { installed: installed?.length ? installed : null };
}

/** Forgets earlier lookups, for tests. */
export function resetAgentChatAvailability(): void {
  lookups.clear();
}
