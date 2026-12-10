import { create } from 'zustand';

import type { AgentChatAvailability } from '../../shared/types/agent-chat';

interface AgentChatAvailabilityState {
  /** What main last found for each workspace, by its id. */
  byWorkspace: Record<string, AgentChatAvailability>;
  /** Looks again in the background; the menu shows what was found last until it answers. */
  refresh: (workspaceId: string) => void;
}

export const useAgentChatAvailabilityStore = create<AgentChatAvailabilityState>((set) => ({
  byWorkspace: {},

  refresh: (workspaceId) => {
    window.api.agentChatAvailability(workspaceId).then(
      (availability) =>
        set((store) => ({ byWorkspace: { ...store.byWorkspace, [workspaceId]: availability } })),
      () => {
        // Leaves what was found before, or every agent when nothing was.
      }
    );
  },
}));
